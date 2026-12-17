import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HotelApi } from '../src/api/client.js';
import { HotelClock } from '../src/domain/time.js';
import { silentLogger } from '../src/util/logger.js';

let server: http.Server;
let base = '';
const hits: number[] = [];
let failNext = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(Date.now());
    if (req.url?.startsWith('/flaky') && failNext > 0) {
      failNext--;
      res.writeHead(503, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'try again' }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ hotel_time: '08:00', ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('HotelApi', () => {
  it('never sends more than the allowed requests in any second', async () => {
    hits.length = 0;
    const api = new HotelApi({ baseUrl: base, apiKey: 'k', maxPerSecond: 4, timeoutMs: 2000, clock: new HotelClock(), log: silentLogger, minGapMs: 50 });
    await Promise.all(Array.from({ length: 10 }, () => api.get('/status')));
    for (let i = 0; i < hits.length; i++) {
      const inWindow = hits.filter((t) => t >= hits[i] && t < hits[i] + 1000).length;
      expect(inWindow).toBeLessThanOrEqual(4);
    }
  });

  it('retries when the old system hiccups and reads hotel_time', async () => {
    failNext = 2;
    const clock = new HotelClock();
    const api = new HotelApi({ baseUrl: base, apiKey: 'k', maxPerSecond: 5, timeoutMs: 2000, clock, log: silentLogger, minGapMs: 10 });
    const r = await api.get('/flaky');
    expect(r.ok).toBe(true);
    expect(api.stats.retries).toBe(2);
    expect(clock.now()).toBe(480);
  });
});
