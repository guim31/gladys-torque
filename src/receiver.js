// -----------------------------------------------------------------------------
// The receiver, run in the `receiver` sub-container (src/receiver-main.js):
// the only container of the integration with a published port (Gladys picks
// the host port). It answers the uploads of Torque Pro and forwards them to
// the main container over a private link:
//
//   HTTP_PORT (8642, published)  GET /<token>?eml=…&id=…&k…  -> `OK!`
//   LINK_PORT (8643, private)    main container <-> receiver, one JSON per line:
//     main -> receiver  { type: 'config', token }
//     receiver -> main  { type: 'upload', query, at } | { type: 'stats', … }
//
// The token travels in the path (`/<token>` or `/torque/<token>`) or in a
// `token` query parameter; an upload without the right one gets a 401 and is
// never forwarded. Before the main container has sent the configuration every
// upload gets a 503 (nothing to check the token against).
//
// Limits: GET only, URL ≤ 32 KB (a label request of Torque lists four fields
// per PID), 600 query fields, 64 connections (8 per IP, idle keep-alive 5 s).
// The token is checked first: refused requests have their own small budget
// (1/s per IP, burst 5, 10/s in all), so they cannot exhaust the budget of the
// real uploads (5/s per IP, burst 20, 50/s in all). 500 uploads are buffered
// while the main container is away.
//
// The private link port is reachable only on the private network of the
// integration (its own containers); one link at a time, the newest wins (a
// restarted main container must not wait for the old socket to time out).
// -----------------------------------------------------------------------------

import http from 'node:http';
import net from 'node:net';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';

const logger = createLogger({ name: 'torque-receiver' });

export const HTTP_PORT = 8642;
export const LINK_PORT = 8643;

const MAX_URL = 32 * 1024;
const MAX_FIELDS = 600;
const MAX_CONNECTIONS = 64;
const MAX_CONNECTIONS_PER_IP = 8;
const LINK_HIGH_WATER = 1024 * 1024;
const STATS_MS = 10_000;
const MAX_LINE = 64 * 1024;

const digest = (text) => createHash('sha256').update(String(text)).digest();

/** Constant-time comparison of two tokens. */
export function sameToken(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || expected === '') {
    return false;
  }
  return timingSafeEqual(digest(given), digest(expected));
}

/** The token of a request: last path segment, or the `token` parameter. */
export function tokenOf(url) {
  const fromQuery = url.searchParams.get('token');
  if (fromQuery) {
    return fromQuery;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  try {
    return segments.length ? decodeURIComponent(segments[segments.length - 1]) : '';
  } catch {
    return '';
  }
}

/** Token bucket per key, plus one for all. */
export class RateLimiter {
  constructor({ perKey = 5, burst = 20, total = 50, now = () => Date.now() } = {}) {
    this.perKey = perKey;
    this.burst = burst;
    this.total = total;
    this.now = now;
    this.buckets = new Map();
    this.all = { tokens: total, at: now() };
  }

  take(bucket, rate, capacity) {
    const now = this.now();
    bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.at) / 1000) * rate);
    bucket.at = now;
    if (bucket.tokens < 1) {
      return false;
    }
    bucket.tokens -= 1;
    return true;
  }

  allow(key) {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size >= 1000) {
        // Evict the oldest sender, not everyone's limits.
        this.buckets.delete(this.buckets.keys().next().value);
      }
      bucket = { tokens: this.burst, at: this.now() };
      this.buckets.set(key, bucket);
    }
    return (
      this.take(bucket, this.perKey, this.burst) && this.take(this.all, this.total, this.total)
    );
  }
}

export class Receiver {
  constructor({
    httpPort = HTTP_PORT,
    linkPort = LINK_PORT,
    host = '0.0.0.0',
    bufferSize = 500,
    limiter,
    now = () => Date.now(),
  } = {}) {
    this.options = { httpPort, linkPort, host };
    this.bufferSize = bufferSize;
    this.now = now;
    this.limiter = limiter ?? new RateLimiter({ now });
    this.refusals = new RateLimiter({ perKey: 1, burst: 5, total: 10, now });
    this.connectionsByIp = new Map();
    this.token = null;
    this.buffer = [];
    this.link = null;
    this.resetStats();
  }

  resetStats() {
    this.stats = { unauthorized: 0, limited: 0, malformed: 0, dropped: 0 };
  }

  async start() {
    const { httpPort, linkPort, host } = this.options;
    this.http = http.createServer(
      { maxHeaderSize: MAX_URL + 4096, requestTimeout: 15_000, headersTimeout: 10_000 },
      (req, res) => this.handle(req, res),
    );
    this.http.maxConnections = MAX_CONNECTIONS;
    this.http.keepAliveTimeout = 5_000;
    this.http.on('connection', (socket) => {
      const ip = socket.remoteAddress ?? '';
      const count = (this.connectionsByIp.get(ip) ?? 0) + 1;
      if (count > MAX_CONNECTIONS_PER_IP) {
        socket.destroy();
        return;
      }
      this.connectionsByIp.set(ip, count);
      socket.once('close', () => {
        const left = (this.connectionsByIp.get(ip) ?? 1) - 1;
        if (left > 0) this.connectionsByIp.set(ip, left);
        else this.connectionsByIp.delete(ip);
      });
    });
    this.http.on('clientError', (err, socket) => {
      if (socket.writable) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      } else {
        socket.destroy();
      }
    });
    await listen(this.http, httpPort, host);
    this.linkServer = net.createServer((socket) => this.acceptLink(socket));
    await listen(this.linkServer, linkPort, host);
    for (const server of [this.http, this.linkServer]) {
      server.on('error', (err) => logger.error(`Server error: ${err.message}`));
    }
    this.statsTimer = setInterval(() => this.sendStats(), STATS_MS);
    this.statsTimer.unref();
    logger.info(`Listening for Torque uploads on HTTP port ${this.httpPort}`);
  }

  get httpPort() {
    return this.http.address().port;
  }

  get linkPort() {
    return this.linkServer.address().port;
  }

  async stop() {
    clearInterval(this.statsTimer);
    this.link?.destroy();
    this.http?.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => (this.http ? this.http.close(() => resolve()) : resolve())),
      new Promise((resolve) =>
        this.linkServer ? this.linkServer.close(() => resolve()) : resolve(),
      ),
    ]);
  }

  reply(res, status, body) {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  handle(req, res) {
    const ip = req.socket.remoteAddress ?? '';
    // A refusal is limited on its own budget, never on the one of the uploads.
    const refuse = (status, body, stat) => {
      // Counted as what they are: a 429 here is noise, not a busy Torque.
      this.stats[stat ?? 'malformed'] += 1;
      if (!this.refusals.allow(ip)) {
        this.reply(res, 429, 'Too many requests');
        return;
      }
      this.reply(res, status, body);
    };
    if (req.method !== 'GET') {
      refuse(405, 'Method not allowed');
      return;
    }
    if ((req.url ?? '').length > MAX_URL) {
      refuse(414, 'URI too long', 'malformed');
      return;
    }
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://receiver');
    } catch {
      refuse(400, 'Bad request', 'malformed');
      return;
    }
    if (this.token === null) {
      refuse(503, 'Not ready');
      return;
    }
    if (!sameToken(tokenOf(url), this.token)) {
      refuse(401, 'Unauthorized', 'unauthorized');
      return;
    }
    if (!this.limiter.allow(ip)) {
      this.stats.limited += 1;
      this.reply(res, 429, 'Too many requests');
      return;
    }
    const query = {};
    let count = 0;
    for (const [key, value] of url.searchParams) {
      if (key === 'token') continue;
      count += 1;
      if (count > MAX_FIELDS) break;
      query[key] = value;
    }
    if (typeof query.id !== 'string' || query.id === '') {
      // A browser opening the URL to check it: say so instead of `OK!`.
      this.stats.malformed += 1;
      this.reply(res, 400, 'Not a Torque upload (no id)');
      return;
    }
    this.forward({ type: 'upload', query, at: this.now() });
    this.reply(res, 200, 'OK!');
  }

  forward(item) {
    if (this.link && !this.link.destroyed && this.link.writableLength < LINK_HIGH_WATER) {
      this.link.write(`${JSON.stringify(item)}\n`);
      return;
    }
    this.buffer.push(item);
    if (this.buffer.length > this.bufferSize) {
      this.buffer.shift();
      this.stats.dropped += 1;
    }
  }

  acceptLink(socket) {
    // One main container: a new link replaces the previous one.
    this.link?.destroy();
    this.link = socket;
    socket.setEncoding('utf8');
    socket.setKeepAlive(true, 30_000);
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk;
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        this.command(line);
      }
      if (pending.length > MAX_LINE) {
        pending = '';
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.link === socket) {
        this.link = null;
      }
    });
    const buffered = this.buffer;
    this.buffer = [];
    for (const item of buffered) {
      this.forward(item);
    }
  }

  command(line) {
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      return;
    }
    if (item?.type === 'config') {
      this.token = typeof item.token === 'string' ? item.token : '';
    }
  }

  sendStats() {
    const { unauthorized, limited, malformed, dropped } = this.stats;
    if (!this.link || !(unauthorized || limited || malformed || dropped)) {
      return;
    }
    this.link.write(`${JSON.stringify({ type: 'stats', ...this.stats })}\n`);
    this.resetStats();
  }
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}
