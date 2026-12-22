import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSession, sessionParams } from '../src/browser.js';
import { assertCredentials } from '../src/config.js';
import { redactSecrets } from '../src/log.js';

const cfg = { apiKey: 'bb_test_secret', projectId: 'proj', proxyCountry: 'IN' };
const INDIA = [{ type: 'browserbase', geolocation: { country: 'IN' } }];
const ok = { id: 's1', connectUrl: 'wss://connect.example/?apiKey=bb_test_secret' };
const httpError = (status, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });

/** Runs createSession on a fake client. Each outcome is an Error to throw or a session to return. */
async function attempt(outcomes) {
  const calls = [];
  const logs = [];
  const record = (line) => { logs[logs.length] = line; };
  const create = async (params, options) => {
    calls.push({ params, options });
    const next = outcomes[calls.length - 1];
    if (next instanceof Error) throw next;
    return next;
  };
  const result = { calls, logs };
  try {
    result.session = await createSession({ sessions: { create } }, cfg, {
      log: { debug: record, info: record, warn: record, error: record },
      wait: async () => {},
    });
  } catch (err) {
    result.error = err;
  }
  result.proxied = calls.map((c) => Boolean(c.params.proxies));
  return result;
}

test('session: API key and project ID are both required', () => {
  assert.throws(() => assertCredentials({ ...cfg, projectId: '' }, ''), /BROWSERBASE_PROJECT_ID/);
  assert.throws(() => assertCredentials({ ...cfg, apiKey: '' }, ''), /BROWSERBASE_API_KEY/);
  assert.doesNotThrow(() => assertCredentials(cfg, ''));
  assert.doesNotThrow(() => assertCredentials({ localBrowser: true }, ''));
});

test('session: DEBUG values that print secrets are refused', () => {
  for (const debug of ['true', '*', 'pw:api', 'foo,pw:protocol']) {
    assert.throws(() => assertCredentials(cfg, debug), /DEBUG/);
  }
  assert.doesNotThrow(() => assertCredentials(cfg, 'foo'));
});

test('session: default payload has project, India proxy and captcha solving', () => {
  assert.deepEqual(sessionParams(cfg), {
    projectId: 'proj',
    browserSettings: { solveCaptchas: true, blockAds: true },
    proxies: INDIA,
  });
});

test('session: opt-in settings are sent, including false values', () => {
  const viewport = { width: 1280, height: 720 };
  assert.deepEqual(sessionParams({ ...cfg, stealth: true, headless: false, viewport, keepAlive: false }), {
    projectId: 'proj',
    browserSettings: { solveCaptchas: true, blockAds: true, stealth: true, headless: false, viewport },
    keepAlive: false,
    proxies: INDIA,
  });
});

test('session: retries with the proxy and logs which attempt worked', async () => {
  const r = await attempt([httpError(500), ok]);
  assert.equal(r.session.id, 's1');
  assert.deepEqual(r.proxied, [true, true]);
  assert.equal(r.calls[0].options.maxRetries, 0);
  assert.match(r.logs.at(-1), /session created \(attempt 2\/3, IN proxy\)/);
});

test('session: one attempt without proxies after three proxied failures', async () => {
  const r = await attempt([httpError(500), httpError(429), new Error('Connection error.'), ok]);
  assert.deepEqual(r.proxied, [true, true, true, false]);
  assert.match(r.logs.at(-1), /session created \(fallback attempt, NO proxy\)/);
});

test('session: gives up after the attempt without proxies', async () => {
  const r = await attempt([500, 500, 500, 503].map((s) => httpError(s)));
  assert.equal(r.calls.length, 4);
  assert.equal(r.error.status, 503);
});

test('session: a refusal goes to the fallback; a bad key or project stops at once', async () => {
  assert.deepEqual((await attempt([httpError(402), ok])).proxied, [true, false]);
  assert.deepEqual((await attempt([httpError(401)])).proxied, [true]);
  assert.deepEqual((await attempt([httpError(404)])).proxied, [true]);
});

test('session: API key and connect URL never reach the log', async () => {
  const leak = `failed for bb_test_secret at ${ok.connectUrl}`;
  const r = await attempt([httpError(500, leak), ok]);
  assert.doesNotMatch(r.logs.join('\n'), /bb_test_secret|wss:/);
  assert.equal(redactSecrets(leak, 'bb_test_secret'), 'failed for [API key hidden] at [connect URL hidden]');
});
