import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { throttle } from '../app/utils/throttle.ts';

const setup = (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const calls = [];
  return { calls, throttled: throttle((value) => calls.push(value), 10000) };
};

test('runs at once, and then once per interval with the latest value', (t) => {
  const { calls, throttled } = setup(t);
  for (let second = 0; second < 30; second++) {
    throttled.run(second);
    t.mock.timers.tick(1000);
  }
  assert.deepEqual(calls, [0, 9, 19, 29]);
});

test('never leaves the last one out', (t) => {
  const { calls, throttled } = setup(t);
  throttled.run('first');
  throttled.run('last');
  t.mock.timers.tick(10000);
  assert.deepEqual(calls, ['first', 'last']);
  t.mock.timers.tick(60000);
  assert.equal(calls.length, 2);
});

test('runs at once again after a quiet while', (t) => {
  const { calls, throttled } = setup(t);
  throttled.run(1);
  t.mock.timers.tick(10000);
  throttled.run(2);
  assert.deepEqual(calls, [1, 2]);
});

test('does nothing once cancelled', (t) => {
  const { calls, throttled } = setup(t);
  throttled.run(1);
  throttled.run(2);
  throttled.cancel();
  t.mock.timers.tick(20000);
  assert.deepEqual(calls, [1]);
});

test('the page for too many visits has the same texts in both languages', () => {
  const [en, es] = ['en', 'es'].map(
    (locale) => JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8')).Page429
  );
  assert.deepEqual(Object.keys(en), Object.keys(es));
  // Whoever reads it only opened a link: it is not their doing
  assert.doesNotMatch(en.description, /you've made/i);
  assert.doesNotMatch(es.description, /has realizado/i);
});
