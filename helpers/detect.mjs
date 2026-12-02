/**
 * Boils down what a project's own config and `e2e doctor` say to what the
 * module needs to build its container.
 *
 *   node detect.mjs <inspect.json> <doctor.json> <doctor exit>
 *
 * inspect.json is what config.mjs wrote when e2e loaded the config, and
 * doctor.json the doctor-1 report. Prints the detection as JSON, or the reason
 * the config does not load, on stderr, with exit 1.
 */

import { readFileSync } from 'node:fs';

const read = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const [inspectPath, doctorPath, exit] = process.argv.slice(2);
const inspect = read(inspectPath);
const doctor = read(doctorPath);
const checks = doctor?.checks ?? [];

const failed = checks.filter(
  (check) => (check.id === 'node' || check.id === 'config') && check.status === 'fail',
);
if (!inspect || failed.length > 0) {
  const reasons = failed.map((check) => check.message);
  console.error(
    reasons.length > 0 ? reasons.join('\n') : `e2e doctor did not load the config (exit ${exit})`,
  );
  process.exit(1);
}

// doctor has one browser check per web target that launches its own browser,
// opening with the browser's name. A target on a browser provider has none.
const browserChecks = checks.filter((check) => check.id === 'browser');
const browsers = browserChecks.map(
  (check) => /^(chromium|firefox|webkit)\b/.exec(check.message)?.[1] ?? 'chromium',
);

console.log(JSON.stringify({ ...inspect, browsers: [...new Set(browsers)].sort() }));
