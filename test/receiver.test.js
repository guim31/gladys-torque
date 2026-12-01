// -----------------------------------------------------------------------------
// The receiver with real sockets on the loopback interface: Torque uploads in
// their exact format, wrong tokens, malformed requests, bursts, and the
// private link (src/link.js) that carries the uploads to the main container.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { ReceiverLink } from '../src/link.js';
import { RateLimiter, Receiver, sameToken, tokenOf } from '../src/receiver.js';
import { UPLOADS } from './helpers/world.js';

process.env.LOG_LEVEL ??= 'silent';

const TOKEN = 'a-long-secret';

async function setup(t, options = {}) {
  const receiver = new Receiver({ httpPort: 0, linkPort: 0, host: '127.0.0.1', ...options });
  await receiver.start();
  const link = new ReceiverLink({ host: '127.0.0.1', port: receiver.linkPort, minDelayMs: 20 });
  const uploads = [];
  link.on('upload', (item) => uploads.push(item));
  t.after(async () => {
    link.stop();
    await receiver.stop();
  });
  const base = `http://127.0.0.1:${receiver.httpPort}`;
  const get = async (path, init) => {
    const res = await fetch(`${base}${path}`, init);
    return { status: res.status, body: await res.text() };
  };
  const connect = async (token = TOKEN) => {
    link.configure({ token });
    const up = once(link, 'up');
    link.start();
    await up;
    // The configuration line reaches the receiver right after the connection.
    for (let i = 0; i < 50 && receiver.token === null; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const waitUploads = async (count) => {
    for (let i = 0; i < 100 && uploads.length < count; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  return { receiver, link, uploads, get, connect, waitUploads };
}

test('token: from the path or the token parameter, compared in constant time', () => {
  assert.equal(tokenOf(new URL('http://x/abc?id=1')), 'abc');
  assert.equal(tokenOf(new URL('http://x/torque/abc?id=1')), 'abc');
  assert.equal(tokenOf(new URL('http://x/?token=abc&id=1')), 'abc');
  assert.equal(tokenOf(new URL('http://x/%E0%A4%A')), '');
  assert.equal(sameToken('abc', 'abc'), true);
  assert.equal(sameToken('abd', 'abc'), false);
  assert.equal(sameToken('', ''), false, 'an empty token never matches');
});

test('a Torque upload with the right token gets OK! and reaches the main container', async (t) => {
  const { uploads, get, connect, waitUploads } = await setup(t);
  await connect();
  const answer = await get(`/${TOKEN}?${UPLOADS.away}`);
  assert.deepEqual(answer, { status: 200, body: 'OK!' });
  const viaQuery = await get(`/torque?${UPLOADS.labels}&token=${TOKEN}`);
  assert.deepEqual(viaQuery, { status: 200, body: 'OK!' });
  await waitUploads(2);
  assert.equal(uploads.length, 2);
  assert.equal(uploads[0].query.kff1006, '43.6045');
  assert.equal(uploads[0].query.eml, 'driver@example.com');
  assert.equal(uploads[1].query.defaultUnit5, '\\xC2\\xB0C');
  assert.equal(uploads[1].query.token, undefined, 'the token never leaves the receiver');
});

test('wrong token, no configuration, no id, other methods: refused', async (t) => {
  const { receiver, uploads, get, connect } = await setup(t);
  receiver.refusals = new RateLimiter({ perKey: 100, burst: 100, total: 100 });
  assert.equal((await get(`/${TOKEN}?${UPLOADS.away}`)).status, 503, 'main not connected yet');
  await connect();
  assert.equal((await get(`/wrong-token?${UPLOADS.away}`)).status, 401);
  assert.equal((await get(`/?${UPLOADS.away}`)).status, 401);
  assert.equal((await get(`/?${UPLOADS.away}&token=`)).status, 401);
  assert.equal((await get(`/${TOKEN}`)).status, 400, 'a browser checking the URL');
  assert.equal((await get(`/${TOKEN}?${UPLOADS.away}`, { method: 'POST', body: 'x' })).status, 405);
  assert.equal((await get(`/${TOKEN}?id=${'x'.repeat(33 * 1024)}`)).status, 414);
  assert.equal(receiver.stats.unauthorized, 3);
  assert.equal(uploads.length, 0);
});

test('an empty token in the configuration refuses everything', async (t) => {
  const { get, connect } = await setup(t);
  await connect('');
  assert.equal((await get(`/?${UPLOADS.away}`)).status, 401);
  assert.equal((await get(`/?${UPLOADS.away}&token=`)).status, 401);
});

test('a burst is limited per sender (429), then allowed again', async (t) => {
  let now = 0;
  const limiter = new RateLimiter({ perKey: 5, burst: 20, total: 50, now: () => now });
  const { get, connect } = await setup(t, { limiter });
  await connect();
  const statuses = [];
  for (let i = 0; i < 25; i += 1) {
    statuses.push((await get(`/${TOKEN}?${UPLOADS.away}`)).status);
  }
  assert.equal(statuses.filter((s) => s === 200).length, 20);
  assert.equal(statuses.filter((s) => s === 429).length, 5);
  now += 1000;
  assert.equal((await get(`/${TOKEN}?${UPLOADS.away}`)).status, 200);
});

test('uploads received while the link is down wait in a bounded buffer', async (t) => {
  const { receiver, uploads, get, connect, link, waitUploads } = await setup(t, { bufferSize: 3 });
  receiver.token = TOKEN; // configured by an earlier link
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await get(`/${TOKEN}?${UPLOADS.away}&time=${i}`)).status, 200);
  }
  assert.equal(receiver.stats.dropped, 2);
  await connect();
  await waitUploads(3);
  assert.deepEqual(
    uploads.map((u) => u.query.time),
    ['2', '3', '4'],
  );
  assert.ok(link.connected);
});

test('wrong tokens have their own budget: they never lock Torque out', async (t) => {
  const { get, connect } = await setup(t);
  await connect();
  const refused = [];
  for (let i = 0; i < 60; i += 1) {
    refused.push((await get(`/wrong?${UPLOADS.away}`)).status);
  }
  assert.equal(refused.filter((s) => s === 401).length, 5);
  assert.equal(refused.filter((s) => s === 429).length, 55);
  assert.equal((await get(`/${TOKEN}?${UPLOADS.away}`)).status, 200);
});
