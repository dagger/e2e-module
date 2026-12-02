import { existsSync, writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'e2e';

// e2e 0.24 has no test.step.
const step = test.step ?? ((_name: string, body: () => Promise<unknown>) => body());

describe('outer', () => {
  describe('inner :: group', () => {
    test('passes', async () => {
      console.log('from the test');
      await step('a step', async () => {
        await step('a nested step', async () => {});
      });
    });
  });

  test('is flaky', async () => {
    const first = !existsSync('/tmp/flaky');
    writeFileSync('/tmp/flaky', '');
    await step('tries', async () => expect(first).toBe(false));
  });

  test('fails', async () => {
    throw new Error('deliberate');
  });

  test.skip('is skipped', async () => {});
});

describe('serial', { serial: true, retries: 0 }, () => {
  test('first', async () => {
    await step('in a serial member', async () => {});
  });

  test('second', async () => {
    throw new Error('serial failure');
  });

  test('third', async () => {});
});

describe('hooked', () => {
  beforeAll(async () => {
    throw new Error('hook failure');
  });

  test('never runs', async () => {});
});
