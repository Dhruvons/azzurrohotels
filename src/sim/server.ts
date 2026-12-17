import http from 'node:http';
import { pathToFileURL } from 'node:url';
import type { NoticeKind } from './scenario.js';
import { printScore, SimWorld } from './world.js';

export interface SimServerOptions {
  port: number;
  key: string;
  seed: number;
  /** Hotel minutes per real second. Practice day ≈ 1.33, final run ≈ 0.53. */
  speed: number;
  flaky: number;
  slow: number;
  noticeKind?: NoticeKind;
  quiet?: boolean;
  timeFormat?: 'hhmm' | 'iso';
}

export interface SimServer {
  world: SimWorld;
  url: string;
  close: () => Promise<void>;
  done: Promise<void>;
}

const BASE = '/api/hotel/v1';

export async function startSimServer(o: SimServerOptions): Promise<SimServer> {
  const world = new SimWorld({ seed: o.seed, flaky: o.flaky, slow: o.slow, noticeKind: o.noticeKind, timeFormat: o.timeFormat });
  const startReal = Date.now();
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((r) => (resolveDone = r));
  let printed = false;
  const advance = () => {
    world.advanceTo(6 * 60 + ((Date.now() - startReal) / 1000) * o.speed);
    if (world.finished && !printed) {
      printed = true;
      if (!o.quiet && world.score) console.log(printScore(world.score, o.seed));
      resolveDone();
    }
  };
  const timer = setInterval(advance, 100);

  const server = http.createServer((req, res) => {
    advance();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/sim/score') return send(200, world.score ?? world.computeScore());
    if (url.pathname === '/sim/scenario') return send(200, { notice: world.scenario.notice, seed: world.scenario.seed });
    if (!url.pathname.startsWith(BASE)) return send(404, { error: 'Not found' });
    if (req.headers.authorization !== `Bearer ${o.key}`) return send(401, { error: 'Missing or wrong key' });
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let body: unknown = null;
      if (chunks.length) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return send(400, { error: 'Body must be JSON' });
        }
      }
      const r = world.handle(req.method ?? 'GET', url.pathname.slice(BASE.length) || '/', url.searchParams, body);
      if (r.delayMs) setTimeout(() => send(r.status, r.body), r.delayMs);
      else send(r.status, r.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(o.port, '127.0.0.1', () => resolve()));
  const url = `http://127.0.0.1:${o.port}${BASE}`;
  return {
    world,
    url,
    done,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(timer);
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export function parseSimArgs(argv: string[]): Partial<SimServerOptions> & { dashboard?: boolean; ai?: boolean } {
  const out: Partial<SimServerOptions> & { dashboard?: boolean; ai?: boolean } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--seed') out.seed = Number(v);
    if (a === '--speed') out.speed = Number(v);
    if (a === '--port') out.port = Number(v);
    if (a === '--flaky') out.flaky = Number(v);
    if (a === '--slow') out.slow = Number(v);
    if (a === '--notice') out.noticeKind = v as NoticeKind;
    if (a === '--iso') out.timeFormat = 'iso';
    if (a === '--practice') out.speed = 80 / 60;
    if (a === '--final') out.speed = 32 / 60;
    if (a === '--fast') out.speed = 6;
    if (a === '--no-dashboard') out.dashboard = false;
    if (a === '--no-ai') out.ai = false;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const a = parseSimArgs(process.argv.slice(2));
  const sim = await startSimServer({
    port: a.port ?? 4010,
    key: process.env.SIM_KEY ?? 'sim_key',
    seed: a.seed ?? 1,
    speed: a.speed ?? 80 / 60,
    flaky: a.flaky ?? 0.03,
    slow: a.slow ?? 0.02,
    noticeKind: a.noticeKind,
    timeFormat: a.timeFormat,
  });
  console.log(`Simulated hotel running at ${sim.url} (key: ${process.env.SIM_KEY ?? 'sim_key'}, seed ${a.seed ?? 1}).`);
  console.log(`Point the autopilot at it with HOTEL_API_BASE=${sim.url} HOTEL_API_KEY=sim_key`);
  await sim.done;
  await new Promise((r) => setTimeout(r, 3000));
  await sim.close();
}
