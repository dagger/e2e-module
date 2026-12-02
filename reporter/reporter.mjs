/**
 * e2e reporter that sends test telemetry to Dagger as OpenTelemetry spans and
 * logs, in the structure Dagger's Playwright and Vitest reporters use.
 *
 * e2e runs tests in worker processes and streams every run event to the
 * reporters in the runner process (its public `Reporter` API), so nothing
 * here patches e2e. Workers construct reporters too and never call them, so
 * constructing one has no side effects: the SDK starts on `run-started`.
 *
 * Spans form a tree of target (only when the run has several), file,
 * describe blocks, tests, and the steps of each test (`app.open`,
 * `locator.tap`, `expect`, agent steps, ...). A test has one span carrying
 * its final outcome, so Dagger counts it once: its first attempt's steps are
 * on it, and each retry is a `retry #N` child span with its own. A test's
 * stdout, stderr and errors become logs on its span.
 *
 * Test and suite spans open live, as e2e reports tests starting; steps are
 * recorded from the test's result when it finishes, with their own
 * timestamps. Spans are parented to the TRACEPARENT Dagger sets on the exec,
 * and the SDK only exports when Dagger's OTEL_* variables are present.
 */

import { OtelSDK } from '@dagger.io/telemetry';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';

const ATTR_UI_BOUNDARY = 'dagger.io/ui.boundary';
const STDIO_STREAM_ATTR = 'stdio.stream';
const STDIO_STREAM_STDOUT = 1;
const STDIO_STREAM_STDERR = 2;

// OpenTelemetry test semantic conventions. They are still incubating, so the
// names are copied here rather than imported from the incubating entry point.
const ATTR_TEST_CASE_NAME = 'test.case.name';
const ATTR_TEST_CASE_RESULT_STATUS = 'test.case.result.status';
const ATTR_TEST_SUITE_NAME = 'test.suite.name';
const ATTR_TEST_SUITE_RUN_STATUS = 'test.suite.run.status';

const ATTR_STATUS = 'e2e.test.status';
const ATTR_RETRY = 'e2e.test.retry';
const ATTR_STEP_KIND = 'e2e.step.kind';
const ATTR_STEP_API = 'e2e.step.api';

/** e2e's result statuses as test-case result statuses. */
function caseStatus(status) {
  if (status === 'skipped') return 'skipped';
  if (status === 'passed' || status === 'flaky') return 'pass';
  return 'fail';
}

function date(iso, fallback = new Date()) {
  const parsed = iso ? new Date(iso) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : fallback;
}

function endOf(startedAt, durationMs) {
  const start = date(startedAt);
  return new Date(start.getTime() + Math.max(0, durationMs ?? 0));
}

/**
 * The describe titles and test title of a test id, for an e2e without the
 * `collected` event, which names them. Ids are `<file>::<title>::...` with
 * each title percent-encoded, so a `::` inside a title never splits it. Falls
 * back to the title e2e shows, which joins them.
 */
function titlesOf(testId, file, title) {
  const prefix = `${file}::`;
  if (!testId.startsWith(prefix)) return [title];
  try {
    return testId.slice(prefix.length).split('::').map(decodeURIComponent);
  } catch {
    return [title];
  }
}

/** e2e labels a step with what it acted on: "app.open /". A test.step's label is its name. */
function stepName({ kind, api, label }) {
  return !label || label === api ? api : kind === 'step' ? label : `${api} ${label}`;
}

function errorText(error) {
  const text = error?.stack ?? error?.message ?? 'unknown error';
  return `${String(text).trimEnd()}\n`;
}

function recordError(span, error) {
  if (!error) return;
  span.recordException({
    name: error.code ?? error.name ?? 'Error',
    message: error.message ?? 'unknown error',
    stack: error.stack,
  });
}

class DaggerReporter {
  name = 'dagger';

  sdk = undefined;
  tracer = trace.getTracer('dagger.io/e2e');
  logger = logs.getLogger('dagger.io/e2e');
  multiTarget = false;

  /** Suite spans by path key: target, file, then describe titles. */
  suites = new Map();
  /** Tests not yet finished per target and file, as e2e planned them. */
  pending = new Map();
  /** Title paths by target and test id. */
  titlePaths = new Map();
  /** Finished serial groups by id: their members' results carry no attempts. */
  serialGroups = new Map();
  /** Whether tests run as several agents or repeats, which their spans then name. */
  multiAgent = false;
  /** Open test spans by run key: target, test id, agent, repeat. */
  tests = new Map();

  onEvent(event) {
    try {
      this.handle(event);
    } catch {
      // A reporter must never affect the run.
    }
  }

  async onRunFinished() {
    // An interrupt or a failure limit can end a run with tests still open.
    for (const test of this.tests.values()) {
      test.span.setAttribute(ATTR_TEST_CASE_RESULT_STATUS, 'fail');
      test.span.setStatus({ code: SpanStatusCode.ERROR, message: 'test did not finish' });
      test.span.end();
      for (const suite of test.suites) suite.failed = true;
    }
    this.tests.clear();
    for (const suite of this.suites.values()) this.endSuite(suite, suite.fileKey !== undefined);
    await this.sdk?.shutdown();
  }

  handle(event) {
    switch (event.type) {
      case 'run-started':
        this.sdk ??= new OtelSDK();
        this.sdk.start();
        this.multiTarget = (event.targets?.length ?? 0) > 1;
        this.multiAgent = event.agents !== undefined;
        break;
      // Older e2e emits only `plan`; newer ones follow it with `collected`.
      case 'plan':
      case 'collected':
        this.pending.clear();
        for (const { file, target, tests } of event.files) {
          this.pending.set(JSON.stringify([target, file]), tests);
        }
        for (const { testId, target, titlePath } of event.tests ?? []) {
          this.titlePaths.set(JSON.stringify([target, testId]), titlePath);
        }
        break;
      case 'serial-group':
        this.serialGroups.set(event.group.id, event.group);
        break;
      case 'test-started':
        this.startTest(event, date(event.at));
        break;
      case 'output':
        if (event.pair) {
          const test = this.tests.get(this.runKey(event.target, event.pair));
          if (test) this.emitLog(test.ctx, event.stream, event.text);
        }
        break;
      case 'test-finished':
        this.finishTest(event.result, date(event.at));
        break;
    }
  }

  runKey(target, { testId, agent, repeat }) {
    return JSON.stringify([target, testId, agent, repeat]);
  }

  startTest({ testId, title, file, target, agent, repeat }, at) {
    const key = this.runKey(target, { testId, agent, repeat });
    if (this.tests.has(key)) return this.tests.get(key);

    const titles =
      this.titlePaths.get(JSON.stringify([target, testId])) ?? titlesOf(testId, file, title);
    const suites = this.suiteChain(target, file, titles.slice(0, -1), at);
    const parent = suites.at(-1).ctx;
    const variant = `${this.multiAgent ? ` [${agent}]` : ''}${repeat > 0 ? ` (repeat ${repeat})` : ''}`;
    const name = `${titles.at(-1)}${variant}`;
    const span = this.tracer.startSpan(
      name,
      {
        attributes: {
          [ATTR_UI_BOUNDARY]: true,
          [ATTR_TEST_CASE_NAME]: [...suites.at(-1).names, name].join('::'),
          [ATTR_TEST_SUITE_NAME]: suites.at(-1).names.join('::'),
        },
        startTime: at,
      },
      parent,
    );
    const test = {
      span,
      ctx: trace.setSpan(parent, span),
      suites,
      fileKey: JSON.stringify([target, file]),
    };
    this.tests.set(key, test);
    return test;
  }

  /** The suite spans enclosing a test, outermost first, opened as needed. */
  suiteChain(target, file, describes, at) {
    const levels = [...(this.multiTarget ? [target] : []), file, ...describes];
    const chain = [];
    let parent = context.active();
    levels.forEach((title, depth) => {
      const names = levels.slice(0, depth + 1);
      const key = JSON.stringify([target, ...names]);
      let suite = this.suites.get(key);
      if (!suite) {
        // No run status until the suite ends: Dagger keeps the highest-priority
        // status a span ever had, and in_progress outranks success.
        const span = this.tracer.startSpan(
          title,
          {
            attributes: { [ATTR_UI_BOUNDARY]: true, [ATTR_TEST_SUITE_NAME]: names.join('::') },
            startTime: at,
          },
          parent,
        );
        // A target's suite spans its files, so it ends with the run.
        const spansFiles = this.multiTarget && depth === 0;
        suite = {
          span,
          ctx: trace.setSpan(parent, span),
          names,
          fileKey: spansFiles ? undefined : JSON.stringify([target, file]),
          end: at.getTime(),
          failed: false,
          ran: false,
          open: true,
        };
        this.suites.set(key, suite);
      }
      chain.push(suite);
      parent = suite.ctx;
    });
    return chain;
  }

  finishTest(result, at) {
    // Tests a file filter or --grep left out are reported too, as skipped;
    // like the plan, telemetry counts only the tests the run selected.
    if (result.selected === false) return;
    const target = result.target.name;
    const identity = { testId: result.test.id, agent: result.agent, repeat: result.repeat };
    // A test skipped before it started (filtered, a failed setup) has no span yet.
    const test =
      this.tests.get(this.runKey(target, identity)) ??
      this.startTest({ ...identity, title: result.test.title, file: result.test.file, target }, at);
    this.tests.delete(this.runKey(target, identity));

    const status = caseStatus(result.status);
    const attempts = this.attemptsOf(result);
    for (const [index, attempt] of attempts.entries()) this.recordAttempt(test, attempt, index);

    const last = attempts.at(-1);
    const end = last ? endOf(last.startedAt, last.durationMs) : at;
    test.span.setAttribute(ATTR_STATUS, result.status);
    test.span.setAttribute(ATTR_TEST_CASE_RESULT_STATUS, status);
    if (status === 'fail') {
      test.span.setStatus({ code: SpanStatusCode.ERROR, message: `test ${result.status}` });
    } else if (status === 'pass') {
      test.span.setStatus({ code: SpanStatusCode.OK });
    }
    test.span.end(end);

    // A suite hook has no span of its own, and its error comes after the
    // tests it left out: their suites carry its failure.
    const hookFailed = result.skip?.cause === 'hook-failed';
    if (hookFailed) this.emitLog(test.ctx, 'stderr', `${result.skip.reason}\n`);
    for (const suite of test.suites) {
      suite.end = Math.max(suite.end, end.getTime());
      suite.failed ||= status === 'fail' || hookFailed;
      suite.ran ||= status !== 'skipped';
    }
    const left = (this.pending.get(test.fileKey) ?? 1) - 1;
    this.pending.set(test.fileKey, left);
    if (left <= 0) {
      // Describe blocks end with their file: e2e plans tests per file only.
      for (const suite of this.suites.values()) {
        if (suite.fileKey === test.fileKey) this.endSuite(suite, false);
      }
    }
  }

  /** A result's attempts; a serial member's are its part of its group's. */
  attemptsOf(result) {
    const group =
      result.serialGroupId === undefined ? undefined : this.serialGroups.get(result.serialGroupId);
    if (!group) return result.attempts ?? [];
    return group.attempts
      .filter((attempt) => !attempt.cutRetry)
      .flatMap((attempt) => attempt.members.filter((member) => member.testId === result.test.id))
      .filter((member) => member.status !== 'skipped' || member.steps.length > 0);
  }

  /** One attempt's steps and errors: on the test span for the first, on a `retry #N` span after. */
  recordAttempt(test, attempt, index) {
    let span = test.span;
    let ctx = test.ctx;
    if (index > 0) {
      span = this.tracer.startSpan(
        `retry #${index}`,
        { attributes: { [ATTR_RETRY]: index }, startTime: date(attempt.startedAt) },
        test.ctx,
      );
      ctx = trace.setSpan(test.ctx, span);
    }

    // Steps come in the order they began, so a step's parent precedes it.
    const steps = new Map();
    for (const step of attempt.steps ?? []) {
      const parent = steps.get(step.parent) ?? ctx;
      const stepSpan = this.tracer.startSpan(
        stepName(step),
        {
          attributes: { [ATTR_STEP_KIND]: step.kind, [ATTR_STEP_API]: step.api },
          startTime: date(step.startedAt),
        },
        parent,
      );
      steps.set(step.index, trace.setSpan(parent, stepSpan));
      if (step.status !== 'passed') {
        stepSpan.setStatus({ code: SpanStatusCode.ERROR, message: `step ${step.status}` });
      }
      stepSpan.end(endOf(step.startedAt, step.durationMs));
    }

    for (const error of [attempt.error, ...(attempt.secondaryErrors ?? [])].filter(Boolean)) {
      recordError(span, error);
      this.emitLog(ctx, 'stderr', errorText(error));
    }

    if (index > 0) {
      if (attempt.status === 'passed') {
        span.setStatus({ code: SpanStatusCode.OK });
      } else if (attempt.status !== 'skipped') {
        span.setStatus({ code: SpanStatusCode.ERROR, message: `attempt ${attempt.status}` });
      }
      span.end(endOf(attempt.startedAt, attempt.durationMs));
    }
  }

  endSuite(suite, aborted) {
    if (!suite.open) return;
    suite.open = false;
    let status;
    if (suite.failed) {
      status = 'failure';
      suite.span.setStatus({ code: SpanStatusCode.ERROR });
    } else if (aborted) {
      status = 'aborted';
      suite.span.setStatus({ code: SpanStatusCode.ERROR, message: 'run ended early' });
    } else if (!suite.ran) {
      status = 'skipped';
    } else {
      status = 'success';
      suite.span.setStatus({ code: SpanStatusCode.OK });
    }
    suite.span.setAttribute(ATTR_TEST_SUITE_RUN_STATUS, status);
    suite.span.end(aborted ? new Date() : new Date(suite.end));
  }

  emitLog(ctx, stream, body) {
    try {
      this.logger.emit({
        timestamp: Date.now(),
        observedTimestamp: Date.now(),
        severityNumber: stream === 'stderr' ? SeverityNumber.ERROR : SeverityNumber.INFO,
        severityText: stream === 'stderr' ? 'ERROR' : 'INFO',
        body,
        attributes: {
          [STDIO_STREAM_ATTR]: stream === 'stderr' ? STDIO_STREAM_STDERR : STDIO_STREAM_STDOUT,
        },
        context: ctx,
      });
    } catch {
      // Do not let telemetry affect the test run.
    }
  }
}

/** A new Dagger telemetry reporter, for an e2e config's `reporters`. */
export function daggerReporter() {
  return new DaggerReporter();
}
