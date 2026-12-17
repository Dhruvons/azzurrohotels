import { loadConfig, secretsOf } from './config.js';
import { startDashboard } from './dashboard/server.js';
import { Engine } from './engine/engine.js';
import { writeReport } from './report/report.js';
import { registerSecrets } from './util/logger.js';

const cfg = loadConfig();
if (!cfg.apiKey) {
  console.error('\nMissing HOTEL_API_KEY. Copy .env.example to .env and put your key in it.\n');
  process.exit(1);
}

registerSecrets(secretsOf(cfg));
const engine = new Engine(cfg);
const log = engine.log;
log.info('Azzurro hotel autopilot');
log.info(`  Hotel API : ${cfg.apiBase}${cfg.dryRun ? '  (DRY RUN - no changes are sent)' : ''}`);
log.info(`  AI        : ${engine.ai.description}`);
log.info(`  Autopilot : ${cfg.autopilot ? 'on' : 'OFF (watch only)'}  ·  pre-assign ${cfg.preassignHorizonMin} hotel min ahead`);
if (log.file) log.info(`  Audit log : ${log.file}`);

if (cfg.dashboard.enabled) {
  try {
    const url = await startDashboard(engine);
    log.info(`  Dashboard : ${url}`);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    log.warn(
      err.code === 'EADDRINUSE'
        ? `The dashboard could not start: port ${cfg.dashboard.port} is already in use (is the autopilot already open in another window?). Close it, or set DASHBOARD_PORT in .env to another number. The autopilot keeps running without the dashboard.`
        : `The dashboard could not start (${err.message}). The autopilot keeps running without it.`,
    );
  }
}

// Check the AI keys in the background (the hotel does not wait for it).
if (engine.ai.providers.length) {
  log.info('Checking the AI keys with one tiny request each…');
  void engine.ai
    .check()
    .then((results) => {
      for (const r of results) (r.ok ? log.info : log.warn).call(log, `${r.ok ? '✓' : '✗'} ${r.message}`);
      if (!engine.ai.available) log.warn('No AI key works, so the autopilot uses its built-in rules. It still runs the whole hotel.');
    })
    .catch((e: Error) => log.warn(`Could not check the AI keys: ${e.message}`));
} else {
  log.warn('No AI key in .env - the autopilot uses its built-in rules. Add GROQ_API_KEY or GEMINI_API_KEY for better guest replies and notice handling.');
}

let stopping = false;
const shutdown = () => {
  if (stopping) process.exit(0);
  stopping = true;
  log.info('Stopping…');
  engine.stop();
  if (engine.phase === 'running') {
    try {
      const { file } = writeReport(engine);
      log.info(`Partial day report: ${file}`);
    } catch {
      /* ignore */
    }
  }
  engine.store.flush();
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => log.error(`Unexpected problem: ${(e as Error)?.message ?? String(e)}. The autopilot keeps running; details are in the log file.`, { stack: (e as Error)?.stack }));

await engine.run();
log.info('Autopilot stopped.');
