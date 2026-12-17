/**
 * Read-only check of the hotel system: calls each GET endpoint once, prints what came back and
 * how the autopilot reads it. Run it once at the start of a practice day to confirm the formats.
 *
 *   npm run probe
 */
import fs from 'node:fs';
import path from 'node:path';
import { HotelApi } from '../src/api/client.js';
import { asArray, normalizeEvent, normalizeRoom, parseStatus } from '../src/api/normalize.js';
import { extractBookingFields } from '../src/api/normalize.js';
import { loadConfig } from '../src/config.js';
import { HotelClock } from '../src/domain/time.js';
import { Logger } from '../src/util/logger.js';

const cfg = loadConfig();
if (!cfg.apiKey) {
  console.error('Missing HOTEL_API_KEY in .env');
  process.exit(1);
}
const clock = new HotelClock();
const api = new HotelApi({ baseUrl: cfg.apiBase, apiKey: cfg.apiKey, maxPerSecond: 2, timeoutMs: 10000, clock, log: new Logger() });
const raw: Record<string, unknown> = {};
const show = (label: string, value: unknown) => console.log(`\n=== ${label}\n${JSON.stringify(value, null, 2).slice(0, 1500)}`);

for (const p of ['/status', '/rooms', '/bookings', '/events?after=0']) {
  const r = await api.get(p, 0);
  raw[p] = { status: r.status, ok: r.ok, error: r.error, data: r.data };
  if (!r.ok) {
    console.log(`\n${p} → HTTP ${r.status}: ${r.error}`);
    continue;
  }
  show(`${p} (raw, first part)`, r.data);
  if (p === '/status') show('/status as read', parseStatus(r.data));
  if (p === '/rooms') show('/rooms as read (first 3)', asArray(r.data, 'rooms').slice(0, 3).map(normalizeRoom));
  if (p === '/bookings') show('/bookings as read (first 3)', asArray(r.data, 'bookings').slice(0, 3).map((b) => extractBookingFields(b)));
  if (p.startsWith('/events')) show('/events as read (first 5)', asArray(r.data, 'events').slice(0, 5).map(normalizeEvent));
}
console.log(`\nHotel time: ${clock.known ? clock.now().toFixed(0) + ' min' : 'not reported'}`);
fs.mkdirSync(cfg.dirs.data, { recursive: true });
const file = path.join(cfg.dirs.data, `probe-${Date.now()}.json`);
fs.writeFileSync(file, JSON.stringify(raw, null, 2));
console.log(`Saved the full answers to ${file}`);
