/**
 * Reads the e2e runs of one project and writes one bounded result per
 * selected test file: an empty file when it passed, else the failure its
 * check raises.
 *
 *   node indexer.mjs <selection.json> <output dir>
 *
 * selection.json holds the selected files, project-relative, in the order
 * their checks rank them, and the directories of the runs that ran them, one
 * per shard: {"project": "web", "files": ["tests/a.e2e.ts"], "runs": ["/in/1"]}.
 * A run's directory holds e2e's exit status (exit), its output (log) and its
 * output directory (output/report.json). The result for files[i] is written to
 * <output dir>/<i>, so file names never become paths, and the failure of the
 * runs themselves, for a caller with no file to blame, to <output dir>/all.
 *
 * Uses only the standard library, so it needs no install.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

// Last bytes kept of a run's output, per error message, and per result.
const TAIL_LIMIT = 32 << 10;
const MESSAGE_LIMIT = 4 << 10;
const RESULT_LIMIT = 96 << 10;

const FAILED = new Set(['failed', 'timed-out', 'interrupted']);

// Skips that mean a test could not be verified, unlike one the project or the
// caller left out (explicit, fixme, todo, filtered, platform-unavailable).
const UNVERIFIED = new Set([
  'setup-failed',
  'serial-predecessor-failed',
  'hook-failed',
  'infrastructure-unavailable',
  'failure-limit',
  'time-limit',
]);

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const clean = (text) => String(text).replace(ansi, '');

function capped(text, limit) {
  return Buffer.byteLength(text, 'utf8') <= limit
    ? text
    : `${Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8')}\n[truncated]`;
}

// The last TAIL_LIMIT bytes of a file, read without loading the rest.
function tail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return '';
  }
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, TAIL_LIMIT);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const text = clean(buffer.toString('utf8')).trim();
    return size > TAIL_LIMIT ? `[earlier output omitted]\n${text}` : text;
  } finally {
    fs.closeSync(fd);
  }
}

// steps are those of the attempt that failed: a matcher's error may leave its
// line to the step.
function errorMessage(error, steps = []) {
  if (!error) return '';
  const source = error.source ?? steps.findLast((step) => step.status !== 'passed')?.source;
  const where = source ? `${source.file}:${source.line}\n` : '';
  const code = error.code ? `${error.code}: ` : '';
  return where + capped(clean(`${code}${error.message ?? 'unknown error'}`), MESSAGE_LIMIT);
}

function readRun(dir) {
  let exit = null;
  try {
    const code = Number.parseInt(fs.readFileSync(path.join(dir, 'exit'), 'utf8').trim(), 10);
    exit = Number.isNaN(code) ? null : code;
  } catch {
    // No exit status: the script never got that far.
  }
  let run = null;
  try {
    run = JSON.parse(fs.readFileSync(path.join(dir, 'output', 'report.json'), 'utf8')).run;
  } catch {
    // e2e writes no report when it stops before its tests start.
  }
  return { exit, run, log: tail(path.join(dir, 'log')) };
}

// A serial group's members have no attempts of their own: theirs are in the
// group's record, whose last attempt that was not cut short is the verdict.
function memberAttempt(run, result) {
  const group = (run.serialGroups ?? []).find((g) => g.id === result.serialGroupId);
  const attempt = group?.attempts.filter((a) => !a.cutRetry).at(-1) ?? group?.attempts.at(-1);
  const member = attempt?.members.find((m) => m.testId === result.testId);
  return member?.error ? member : { error: attempt?.error };
}

const titleOf = (run, result) =>
  result.titlePath.join(' › ') + (run.targets.length > 1 ? ` [${result.targetId}]` : '');

function describeFailure(run, result) {
  const attempt = result.attempts.at(-1) ?? memberAttempt(run, result);
  const message = errorMessage(attempt.error, attempt.steps);
  return `✘ ${titleOf(run, result)} (${result.status})${message ? `\n${message}` : ''}`;
}

const [selectionPath, outDir] = process.argv.slice(2);
if (!selectionPath || !outDir) {
  console.error('usage: indexer.mjs <selection.json> <output dir>');
  process.exit(1);
}
const selection = JSON.parse(fs.readFileSync(selectionPath, 'utf8'));
const verdicts = new Map(
  selection.files.map((file) => [
    file,
    { failures: [], unverified: [], ran: false, leftOut: false },
  ]),
);
const runFailures = [];

for (const dir of selection.runs) {
  const { exit, run, log } = readRun(dir);
  const exitText = exit === null ? 'no exit status' : `exit ${exit}`;
  const withLog = (header) => (log ? `${header}\n${log}` : header);

  if (!run) {
    runFailures.push(withLog(`e2e run failed (${exitText}) before running any test`));
    continue;
  }

  // Failures this run accounts for, in a selected file or on their own.
  let attributed = 0;
  const outside = [];
  const setups = [];
  const dependents = new Set();

  for (const result of run.results) {
    const verdict = verdicts.get(result.file);
    const failed = FAILED.has(result.status);
    if (!verdict) {
      if (!failed) continue;
      attributed++;
      // A setup test of an unselected file runs for the files that depend on
      // it, which are then skipped as setup-failed: they report it.
      (result.kind === 'setup' ? setups : outside).push(
        `${result.file}: ${describeFailure(run, result)}`,
      );
      continue;
    }
    if (result.selected === false) {
      // Another shard's test shows up in that shard's run.
      verdict.leftOut ||= result.skip?.otherShard !== true;
      continue;
    }
    verdict.ran = true;
    const cause = result.skip?.cause;
    if (failed) {
      attributed++;
      verdict.failures.push(describeFailure(run, result));
    } else if (result.status === 'skipped' && UNVERIFIED.has(cause)) {
      attributed++;
      verdict.unverified.push(`∅ ${titleOf(run, result)} (${cause}): ${clean(result.skip.reason)}`);
      if (cause === 'setup-failed') dependents.add(verdict);
    }
  }
  for (const verdict of dependents) verdict.unverified.push(...setups);

  const general = [];
  for (const error of run.errors ?? []) {
    // A limit that stopped the run shows on the tests it stopped.
    if (error.code === 'RUN_TIMEOUT') continue;
    const file = error.scope?.file ?? error.source?.file;
    const verdict = file === undefined ? undefined : verdicts.get(file);
    attributed++;
    if (verdict) {
      verdict.failures.push(errorMessage(error));
    } else if (file !== undefined && run.results.some((r) => r.file === file)) {
      outside.push(`${file}: ${errorMessage(error)}`);
    } else {
      general.push(errorMessage(error));
    }
  }

  if (general.length > 0) {
    runFailures.push(
      withLog(`e2e failed outside any test file (${exitText}):\n${general.join('\n')}`),
    );
  } else if (outside.length > 0) {
    runFailures.push(
      `failures outside the selected test files (${exitText}):\n${outside.join('\n')}`,
    );
  } else if (exit !== 0 && attributed === 0) {
    runFailures.push(withLog(`e2e run failed (${exitText}) with no failing test`));
  }
}

const runFailure = runFailures.join('\n');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'all'), capped(runFailure, RESULT_LIMIT));
selection.files.forEach((file, i) => {
  const v = verdicts.get(file);
  let result = '';
  if (v.failures.length > 0) {
    result = `${v.failures.length === 1 ? '1 failure' : `${v.failures.length} failures`}:\n${v.failures.join('\n')}`;
  } else if (runFailure !== '') {
    result = runFailure;
  } else if (v.unverified.length > 0) {
    result = `not verified:\n${v.unverified.join('\n')}`;
  } else if (!v.ran && !v.leftOut) {
    // A file whose every test the caller's own flags left out passes.
    result = 'did not run: e2e reported no test from this file';
  }
  fs.writeFileSync(path.join(outDir, String(i)), capped(result, RESULT_LIMIT));
});
