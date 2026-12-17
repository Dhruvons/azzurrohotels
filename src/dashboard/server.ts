import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalRoom } from '../api/normalize.js';
import { formatClock, parseClock } from '../domain/time.js';
import { type Topic, TOPICS } from '../domain/types.js';
import type { Engine } from '../engine/engine.js';
import { who } from '../engine/events.js';
import { DOOR_REASONS } from '../engine/locks.js';
import type { Notice } from '../engine/state.js';
import { WhatsAppAdapter } from '../qa/whatsapp.js';
import { buildReport, reportMarkdown } from '../report/report.js';
import { snapshot } from './snapshot.js';

// The React dashboard (web/), built by `npm run ui:build`.
const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app');
const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
const MAX_BODY = 10 * 1024 * 1024;

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown, type = 'application/json'): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : (body as string | Buffer));
}

function openBrowser(url: string): void {
  try {
    const p =
      process.platform === 'win32'
        ? spawn('cmd', ['/c', 'start', '""', url], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true });
    p.on('error', () => {});
    p.unref();
  } catch {
    /* no browser available - fine */
  }
}

/**
 * Local operations dashboard: live view of the hotel, manual controls for the duty manager
 * (the program can be overridden at any time), the photo-review queue and the staff chat.
 */
export async function startDashboard(engine: Engine): Promise<string> {
  const cfg = engine.cfg.dashboard;
  const clients = new Set<http.ServerResponse>();
  const whatsapp = new WhatsAppAdapter(engine);
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  const push = () => {
    if (pushTimer || !clients.size) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const data = `data: ${JSON.stringify(snapshot(engine))}\n\n`;
      for (const c of clients) c.write(data);
    }, 600);
  };
  engine.onChange(push);
  setInterval(push, 2000).unref();

  const authorised = (req: http.IncomingMessage, url: URL) =>
    !cfg.token || req.headers['x-dashboard-token'] === cfg.token || url.searchParams.get('token') === cfg.token;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/webhooks/whatsapp') {
        if (req.method === 'GET') {
          const r = whatsapp.verify(url.searchParams);
          return send(res, r.status, r.body, 'text/plain');
        }
        const raw = await readBody(req);
        const r = whatsapp.receive(raw, req.headers['x-hub-signature-256'] as string | undefined);
        return send(res, r.status, r.body);
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/staff' || url.pathname === '/staff/')) {
        // One page for both: the app shows the staff phone chat when the address is /staff.
        const file = path.join(APP, 'index.html');
        if (!fs.existsSync(file)) {
          return send(res, 200, '<p style="font-family:sans-serif;padding:24px">The dashboard has not been built yet. Run <b>npm run ui:build</b>, then reload this page. The autopilot is running anyway.</p>', 'text/html; charset=utf-8');
        }
        return send(res, 200, fs.readFileSync(file), 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
        const name = path.basename(url.pathname);
        const file = path.join(APP, 'assets', name);
        if (!/^[\w.-]+$/.test(name) || !fs.existsSync(file)) return send(res, 404, { error: 'not found' });
        res.writeHead(200, { 'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' });
        return res.end(fs.readFileSync(file));
      }
      if (req.method === 'GET' && url.pathname.startsWith('/photos/')) {
        if (!authorised(req, url)) return send(res, 401, { error: 'token required' });
        const name = path.basename(url.pathname);
        if (!/^[A-Za-z0-9-]+\.(jpg|png|webp)$/.test(name)) return send(res, 400, { error: 'bad file name' });
        const file = path.join(engine.qa.photoDir, name);
        if (!fs.existsSync(file)) return send(res, 404, { error: 'not found' });
        const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
        return send(res, 200, fs.readFileSync(file), type);
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      if (!authorised(req, url)) return send(res, 401, { error: 'token required' });

      if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, snapshot(engine));
      if (req.method === 'GET' && url.pathname === '/api/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify(snapshot(engine))}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/report') {
        return send(res, 200, reportMarkdown(buildReport(engine)), 'text/markdown; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/api/suggest') {
        const b = engine.state.bookings.get(url.searchParams.get('booking') ?? '');
        return send(res, 200, b ? engine.allocator.suggestions(b, engine.now()) : []);
      }
      if (req.method === 'GET' && url.pathname === '/api/staff/chat') {
        const since = Number(url.searchParams.get('since') ?? 0);
        const open = engine.qa.inspections.filter((i) => i.status === 'awaiting_photo' || i.status === 'rejected').map((i) => ({ room: i.room, kind: i.kind, status: i.status }));
        return send(res, 200, { messages: engine.qa.chat.filter((m) => m.real > since), open, hotelTime: formatClock(engine.now()), ai: engine.ai.available });
      }
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        if (url.pathname === '/api/staff/photo') {
          const m = String(body.dataUrl ?? '').match(/^data:([^;]+);base64,(.+)$/);
          if (!m) return send(res, 400, { error: 'send the photo as a data URL' });
          const out = await engine.qa.submitPhoto({
            room: body.room ?? null,
            caption: String(body.caption ?? ''),
            mediaType: m[1],
            base64: m[2],
            staff: String(body.staff ?? 'Staff'),
            channel: 'web',
            kind: body.kind === 'repair' ? 'repair' : body.kind === 'cleaning' ? 'cleaning' : undefined,
          });
          push();
          return send(res, 200, { reply: out.reply, inspection: out.inspection?.id ?? null, status: out.inspection?.status ?? null });
        }
        if (url.pathname === '/api/staff/message') {
          const text = String(body.text ?? '').trim();
          const room = text.match(/\b([1-4]0[1-5])\b/)?.[1];
          engine.qa.chat.push({ id: `t${Date.now()}`, at: engine.now(), real: Date.now(), from: 'staff', author: String(body.staff ?? 'Staff'), text });
          const reply = room
            ? `Thanks. Please attach a photo of room ${room} so it can be checked.`
            : 'Send a photo with the room number in the caption, for example "204".';
          engine.qa.chat.push({ id: `t${Date.now()}b`, at: engine.now(), real: Date.now() + 1, from: 'bot', author: 'Autopilot', text: reply });
          push();
          return send(res, 200, { reply });
        }
        if (url.pathname === '/api/action') {
          const result = await runAction(engine, body);
          push();
          return send(res, result.ok ? 200 : 400, result);
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: (e as Error).message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => resolve());
  });
  const url = `http://${cfg.host === '0.0.0.0' ? 'localhost' : cfg.host}:${cfg.port}${cfg.token ? `/?token=${encodeURIComponent(cfg.token)}` : ''}`;
  if (cfg.open) openBrowser(url);
  return url;
}

/** Manual controls. Every action is logged with the word "operator" so the audit trail is clear. */
export async function runAction(engine: Engine, body: Record<string, any>): Promise<{ ok: boolean; message: string; door?: { code: string; version: number } }> {
  const s = engine.state;
  const now = engine.now();
  const roomOf = (v: unknown) => {
    const id = canonicalRoom(v);
    return id ? s.rooms.get(id) : undefined;
  };
  switch (String(body.type)) {
    case 'assign': {
      const b = s.bookings.get(String(body.booking_id));
      const r = roomOf(body.room);
      if (!b || !r) return { ok: false, message: 'Unknown booking or room' };
      const ok = await engine.assign(b, r, `operator: ${body.reason || 'manual choice'}`, 'manual');
      return { ok, message: ok ? `Room ${r.id} given to ${who(b)}` : 'The hotel system refused - see the activity log' };
    }
    case 'clean': {
      const r = roomOf(body.room);
      if (!r) return { ok: false, message: 'Unknown room' };
      if (r.occupiedBy) return { ok: false, message: `A guest is staying in ${r.id} - cleaners must not go in` };
      const ok = await engine.clean(r, 'operator request');
      return { ok, message: ok ? `Cleaner sent to ${r.id}` : 'No cleaner free or the system refused' };
    }
    case 'repair': {
      const r = roomOf(body.room);
      if (!r) return { ok: false, message: 'Unknown room' };
      engine.maintenance.enqueue(r.id, `operator: ${body.reason || 'manual request'}`, now, !!body.urgent, 'operator');
      return { ok: true, message: `Repair queued for ${r.id}` };
    }
    case 'new_door_code': {
      const r = roomOf(body.room);
      if (!r) return { ok: false, message: 'Unknown room' };
      const reason = Object.hasOwn(DOOR_REASONS, String(body.reason)) ? DOOR_REASONS[String(body.reason)] : null;
      if (!reason) return { ok: false, message: 'Choose why the door needs a new code' };
      const d = engine.locks.reset(r.id, reason);
      return { ok: true, message: `Room ${r.id}: old key stopped, new door code created`, door: { code: d.code, version: d.version } };
    }
    case 'show_door_code': {
      const d = s.doorCodes.get(roomOf(body.room)?.id ?? '');
      if (!d) return { ok: false, message: 'This room has no door code yet' };
      return { ok: true, message: `Showing the door code of room ${d.room}`, door: { code: d.code, version: d.version } };
    }
    case 'reply': {
      const m = s.messages.get(String(body.message_id));
      if (!m) return { ok: false, message: 'Unknown message' };
      if (m.status === 'replied') return { ok: false, message: 'Already answered (each message can be answered once)' };
      const topics = (Array.isArray(body.topics) ? body.topics : []).filter((t: string) => (TOPICS as readonly string[]).includes(t)) as Topic[];
      const ok = await engine.messages.manualReply(m, String(body.text ?? ''), topics.length ? topics : ['question'], !!body.escalate);
      return { ok, message: ok ? 'Reply sent' : 'Reply failed' };
    }
    case 'block': {
      const rooms = (Array.isArray(body.rooms) ? body.rooms : String(body.rooms ?? '').split(/[\s,]+/)).map((x: unknown) => canonicalRoom(x)).filter(Boolean) as string[];
      if (!rooms.length) return { ok: false, message: 'No rooms given' };
      for (const r of rooms) {
        s.blocks.set(r, {
          room: r,
          reason: `operator: ${body.reason || 'closed'}`,
          noticeId: body.notice_id ?? null,
          evacuate: !!body.evacuate,
          allowCleaning: body.allowCleaning !== false,
          until: parseClock(body.until ?? null),
          since: now,
        });
      }
      engine.act('manual', `Operator closed ${rooms.join(', ')}${body.evacuate ? ' and asked to move guests out' : ''}`);
      return { ok: true, message: `Closed ${rooms.join(', ')}` };
    }
    case 'unblock': {
      const rooms = (Array.isArray(body.rooms) ? body.rooms : String(body.rooms ?? '').split(/[\s,]+/)).map((x: unknown) => canonicalRoom(x)).filter(Boolean) as string[];
      for (const r of rooms) {
        s.blocks.delete(r);
        s.reserved.delete(r);
      }
      engine.act('manual', `Operator reopened ${rooms.join(', ')}`);
      return { ok: true, message: `Reopened ${rooms.join(', ')}` };
    }
    case 'reserve': {
      const rooms = String(body.rooms ?? '').split(/[\s,]+/).map((x) => canonicalRoom(x)).filter(Boolean) as string[];
      for (const r of rooms) s.reserved.set(r, { reason: `operator: ${body.reason || 'kept free'}`, noticeId: null, deadline: parseClock(body.until ?? null) });
      engine.act('manual', `Operator is keeping ${rooms.join(', ')} free`);
      return { ok: true, message: `Keeping ${rooms.join(', ')} free` };
    }
    case 'cleaners': {
      const n = Math.max(0, Math.min(10, Math.round(Number(body.count))));
      if (!Number.isFinite(n)) return { ok: false, message: 'count must be a number' };
      s.cleanersTotal = n;
      engine.act('manual', `Operator set cleaners to ${n}`);
      return { ok: true, message: `Cleaners: ${n}` };
    }
    case 'repair_staff': {
      const n = Math.max(0, Math.min(5, Math.round(Number(body.count))));
      s.repairStaff = n;
      s.repairStaffUntil = parseClock(body.until ?? null);
      engine.act('manual', `Operator set repair staff to ${n}${s.repairStaffUntil !== null ? ` until ${formatClock(s.repairStaffUntil)}` : ''}`);
      return { ok: true, message: `Repair staff: ${n}` };
    }
    case 'pause': {
      s.paused = !!body.paused;
      engine.act('manual', s.paused ? 'Operator PAUSED the autopilot (messages are still answered)' : 'Operator resumed the autopilot');
      return { ok: true, message: s.paused ? 'Paused' : 'Running' };
    }
    case 'notice_step_done': {
      const ok = engine.notices.completeStep(String(body.notice_id), String(body.step_id));
      return { ok, message: ok ? 'Step marked done' : 'Unknown step' };
    }
    case 'notice_replan': {
      const n = s.notices.find((x) => x.id === String(body.notice_id));
      if (!n) return { ok: false, message: 'Unknown notice' };
      await engine.notices.interpret(n, String(body.instruction ?? '').trim() || undefined);
      return { ok: true, message: 'Re-planned' };
    }
    case 'notice_add': {
      const text = String(body.text ?? '').trim();
      if (!text) return { ok: false, message: 'Notice text is empty' };
      const n: Notice = {
        id: `manual-${Date.now()}`,
        text,
        receivedAt: now,
        deadline: null,
        status: 'interpreting',
        plan: null,
        planSource: null,
        steps: [],
        summary: '',
        history: ['added by operator'],
        completedAt: null,
      };
      s.notices.push(n);
      engine.act('notice', `NOTICE (entered by operator): ${text}`);
      await engine.notices.interpret(n);
      return { ok: true, message: 'Notice added and planned' };
    }
    case 'qa_review': {
      const ins = engine.qa.review(String(body.id), !!body.approve, String(body.reviewer ?? 'Supervisor'), String(body.note ?? ''));
      return { ok: !!ins, message: ins ? `Inspection ${ins.id} ${ins.status}` : 'Unknown inspection' };
    }
    default:
      return { ok: false, message: `Unknown action ${body.type}` };
  }
}
