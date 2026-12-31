import assert from 'node:assert/strict';
import { readPlan, planMonitor } from '../plan-usage.mjs';

const resolve = async () => ({ accountId: 'example', accessToken: 'fixture' });
const reply = (a, b) => async (url, options) => {
  assert.equal(new URL(url).origin, 'https://chatgpt.com');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['ChatGPT-Account-Id'], 'example');
  return { ok: true, json: async () => ({ rate_limit: { primary_window: a, secondary_window: b }, other: 'private' }) };
};
const five = { limit_window_seconds: 18000, used_percent: 0, reset_at: 200 };
const week = { limit_window_seconds: 604800, used_percent: 100 };
assert.deepEqual(await readPlan(resolve, reply(week, five), () => 1000),
  { five: { used: 0, reset: 200 }, week: { used: 100, reset: null } });
assert.deepEqual(await readPlan(resolve, reply(five, { ...week, used_percent: 101 })), {});
assert.deepEqual(await readPlan(resolve, reply({ ...week, limit_window_seconds: 3600 })), {});
assert.deepEqual(await readPlan(resolve, async () => ({ ok: false })), {});
assert.deepEqual(await readPlan(async () => ({}), assert.fail), {});
let calls = 0;
const monitor = planMonitor(async () => { throw Error('offline'); }, () => calls++);
const pending = monitor.refresh();
monitor.clear();
await pending;
assert.equal(calls, 0);
await monitor.refresh();
await monitor.refresh();
assert.equal(calls, 1);
assert.deepEqual(monitor.snapshot(), {});
