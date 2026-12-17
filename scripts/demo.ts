/**
 * Runs a full simulated hotel day on your own computer: the local simulator plays the hotel
 * system, the real autopilot runs against it, and the simulator prints a score at the end.
 *
 *   npm run demo                      practice speed (16 hotel hours in 12 minutes), dashboard on
 *   npm run demo -- --fast            16 hotel hours in under 3 minutes
 *   npm run demo -- --seed 7 --notice flood --no-ai --no-dashboard
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { startDashboard } from '../src/dashboard/server.js';
import { Engine } from '../src/engine/engine.js';
import { parseSimArgs, startSimServer } from '../src/sim/server.js';

const args = parseSimArgs(process.argv.slice(2));
const seed = args.seed ?? Math.floor(Math.random() * 10000);
const speed = args.speed ?? 80 / 60;

const sim = await startSimServer({
  port: args.port ?? 4010,
  key: 'sim_key',
  seed,
  speed,
  flaky: args.flaky ?? 0.03,
  slow: args.slow ?? 0.02,
  noticeKind: args.noticeKind,
  timeFormat: args.timeFormat,
});

const base = loadConfig();
const dirs = {
  data: path.join(base.dirs.data, 'sim'),
  logs: path.join(base.dirs.logs, 'sim'),
  reports: path.join(base.dirs.reports, 'sim'),
};
fs.rmSync(path.join(dirs.data, 'runtime-state.json'), { force: true });
const fast = speed > 3;
const cfg = {
  ...base,
  apiBase: sim.url,
  apiKey: 'sim_key',
  dryRun: false,
  dirs,
  pollEventsMs: fast ? 500 : base.pollEventsMs,
  pollRoomsMs: fast ? 1500 : base.pollRoomsMs,
  pollBookingsMs: fast ? 8000 : base.pollBookingsMs,
  plannerMs: fast ? 400 : base.plannerMs,
  ai: args.ai === false ? { ...base.ai, provider: 'none' as const, apiKey: null, label: 'Rules only (--no-ai)', model: '', visionModel: '' } : base.ai,
  aiProviders: args.ai === false ? [] : base.aiProviders,
  dashboard: { ...base.dashboard, enabled: args.dashboard !== false && base.dashboard.enabled },
};

const engine = new Engine(cfg, { exitAfterDay: true });
engine.log.info(`Simulated hotel at ${sim.url} - seed ${seed}, ${speed.toFixed(2)} hotel min per second, notice: ${sim.world.scenario.notice.kind}`);
engine.log.info(`AI: ${engine.ai.description}`);
if (cfg.dashboard.enabled) {
  try {
    engine.log.info(`Dashboard: ${await startDashboard(engine)}`);
  } catch (e) {
    engine.log.warn(`Dashboard did not start: ${(e as Error).message}`);
  }
}

await engine.run();
await sim.done;
const score = sim.world.score;
if (score) {
  const out = path.join(dirs.reports, `sim-score-seed${seed}.json`);
  fs.mkdirSync(dirs.reports, { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ seed, notice: sim.world.scenario.notice, score }, null, 2));
}
await sim.close();
if (!cfg.dashboard.enabled) process.exit(0);
engine.log.info('Simulation finished. The dashboard stays open - press Ctrl+C to quit.');
