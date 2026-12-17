/**
 * Checks your keys before a practice day or the final run, and says in plain words what works.
 *
 *   npm run check
 */
import { HotelApi } from '../src/api/client.js';
import { parseStatus } from '../src/api/normalize.js';
import { LlmClient } from '../src/ai/llm.js';
import { loadConfig, secretsOf } from '../src/config.js';
import { formatClock, HotelClock } from '../src/domain/time.js';
import { Logger, registerSecrets, redact } from '../src/util/logger.js';

const cfg = loadConfig();
registerSecrets(secretsOf(cfg));
const say = (ok: boolean, text: string) => console.log(`${ok ? '✓' : '✗'} ${redact(text)}`);
let problems = 0;

console.log('\nHotel system');
if (!cfg.apiKey) {
  say(false, 'HOTEL_API_KEY is empty in .env - copy the key from the task page.');
  problems++;
} else {
  const clock = new HotelClock();
  const api = new HotelApi({ baseUrl: cfg.apiBase, apiKey: cfg.apiKey, maxPerSecond: 2, timeoutMs: 15000, clock, log: new Logger({ quiet: true }) });
  const r = await api.request('GET', '/status', undefined, { priority: 0, attempts: 2 });
  if (r.ok) {
    const st = parseStatus(r.data);
    say(true, `The hotel key works. ${st.finished ? 'No day is running right now - start a practice day on the task page.' : `A day is running (hotel time ${clock.known ? formatClock(clock.now()) : 'unknown'}).`}`);
  } else {
    say(false, `The hotel key could not be checked: ${r.error}.`);
    problems++;
  }
}

console.log('\nAI providers');
if (!cfg.aiProviders.length) {
  say(false, 'No AI key in .env. The autopilot still works with its built-in rules, but add GROQ_API_KEY or GEMINI_API_KEY for better results.');
} else {
  const ai = new LlmClient(cfg.ai, cfg.aiProviders);
  for (const r of await ai.check()) {
    say(r.ok, r.message);
    if (!r.ok) problems++;
  }
  console.log(`\nJobs: guest messages and comments go to ${cfg.aiProviders.some((p) => p.label === 'Groq') ? 'Groq first' : cfg.aiProviders[0].label}; the notice and photo checks go to ${cfg.aiProviders.some((p) => p.label === 'Gemini') ? 'Gemini first' : cfg.aiProviders[0].label}. If one fails, the other takes over, and the rules are the last fallback.`);
}
console.log(problems ? `\n${problems} problem(s) found - see the lines marked ✗ above.\n` : '\nEverything works.\n');
process.exit(problems ? 1 : 0);
