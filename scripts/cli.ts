/**
 * Call the hotel system by hand (for example while dealing with the notice).
 *
 *   npm run cli -- status | rooms | bookings | events [after]
 *   npm run cli -- assign <booking_id> <room>
 *   npm run cli -- clean <room>
 *   npm run cli -- repair <room>
 *   npm run cli -- reply <message_id> "<text>" topics=room_problem,safety escalate=true
 *
 * The dashboard (http://localhost:4000) has the same actions with buttons.
 */
import { HotelApi } from '../src/api/client.js';
import { loadConfig } from '../src/config.js';
import { HotelClock } from '../src/domain/time.js';
import { TOPICS } from '../src/domain/types.js';
import { Logger } from '../src/util/logger.js';

const cfg = loadConfig();
const api = new HotelApi({ baseUrl: cfg.apiBase, apiKey: cfg.apiKey, maxPerSecond: 2, timeoutMs: 10000, clock: new HotelClock(), log: new Logger() });
const [cmd, ...args] = process.argv.slice(2);
const asId = (v: string) => (/^\d+$/.test(v) ? Number(v) : v);

const usage = () => {
  console.log('Usage: npm run cli -- status|rooms|bookings|events [after] | assign <booking> <room> | clean <room> | repair <room> | reply <message> "<text>" topics=a,b escalate=true|false');
  process.exit(1);
};

let res;
switch (cmd) {
  case 'status':
  case 'rooms':
  case 'bookings':
    res = await api.get(`/${cmd}`, 0);
    break;
  case 'events':
    res = await api.get(`/events?after=${encodeURIComponent(args[0] ?? '0')}`, 0);
    break;
  case 'assign':
    if (args.length < 2) usage();
    res = await api.post('/assign', { booking_id: asId(args[0]), room: asId(args[1]) });
    break;
  case 'clean':
  case 'repair':
    if (!args[0]) usage();
    res = await api.post(`/${cmd}`, { room: asId(args[0]) });
    break;
  case 'reply': {
    if (args.length < 2) usage();
    const opts = Object.fromEntries(args.slice(2).map((a) => a.split('=') as [string, string]));
    const topics = (opts.topics ?? 'question').split(',').filter((t) => (TOPICS as readonly string[]).includes(t));
    res = await api.post('/reply', { message_id: asId(args[0]), text: args[1], topics, escalate: opts.escalate === 'true' });
    break;
  }
  default:
    usage();
}
console.log(JSON.stringify(res, null, 2));
