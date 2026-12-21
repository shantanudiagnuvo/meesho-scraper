import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

// Regression: the full cheerio build loads its own copy of undici, which takes
// over Node's built-in fetch and rejects requests that set content-length.
// That is how the Browserbase SDK sends them, so every API call failed with
// "Connection error." The project must import 'cheerio/slim' instead.
test('loading the project does not break fetch requests that set content-length', async () => {
  await import('../src/commands.js');
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => res.end('ok'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/`, {
      method: 'POST',
      body: '{"a":1}',
      headers: { 'content-type': 'application/json', 'content-length': '7' },
    });
    assert.equal(await res.text(), 'ok');
  } finally {
    server.close();
  }
});
