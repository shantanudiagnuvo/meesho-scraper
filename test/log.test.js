import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger } from '../src/log.js';

function capture(level) {
  const lines = [];
  const log = createLogger('page', { level, write: (l) => { lines[lines.length] = l; }, apiKey: 'bb_test_secret' });
  return { lines, log };
}

test('log: lines carry time, level and scope', () => {
  const { lines, log } = capture('info');
  log.info('opening');
  assert.match(lines[0], /^\d\d:\d\d:\d\d INFO  \[page\] opening$/);
});

test('log: LOG_LEVEL hides less important lines', () => {
  const { lines, log } = capture('warn');
  log.debug('a');
  log.info('b');
  log.warn('c');
  log.error('d');
  assert.equal(lines.length, 2);
});

test('log: secrets are hidden in every line', () => {
  const { lines, log } = capture('debug');
  log.error('key bb_test_secret at wss://connect.example/?apiKey=bb_test_secret');
  assert.match(lines[0], /key \[API key hidden\] at \[connect URL hidden\]$/);
});
