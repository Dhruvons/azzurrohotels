import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeRoom } from '../src/api/normalize.js';
import { loadConfig } from '../src/config.js';
import { runAction } from '../src/dashboard/server.js';
import { snapshot } from '../src/dashboard/snapshot.js';
import { Engine } from '../src/engine/engine.js';
import { newDoorCode } from '../src/engine/locks.js';
import { Logger } from '../src/util/logger.js';

const temp: string[] = [];
afterEach(() => temp.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function hotel(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locks-'))) {
  temp.push(dir);
  const cfg = loadConfig({ dirs: { data: dir, logs: dir, reports: dir } });
  const engine = new Engine({ ...cfg, aiProviders: [] }, { log: new Logger({ quiet: true }) });
  engine.state.rooms.set('204', normalizeRoom({ room: 204, occupied_by: 'B1', clean: true })!);
  engine.state.rooms.set('301', normalizeRoom({ room: 301, occupied_by: null, clean: true })!);
  const b = engine.state.ensureBooking('B1', 'B1');
  Object.assign(b, { guest: 'Anna Rossi', status: 'staying' });
  return { engine, dir };
}
const create = (engine: Engine, room: string, reason = 'lost') => runAction(engine, { type: 'new_door_code', room, reason });

describe('door codes', () => {
  it('are 4 digits, not easy to guess and never one already in use', () => {
    const used = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const c = newDoorCode('204', used);
      expect(c).toMatch(/^\d{4}$/);
      expect(used.has(c)).toBe(false);
      expect(['0000', '1111', '1234', '4321', '0204', '2041']).not.toContain(c);
      used.add(c);
    }
  });

  it('replace the old code when reception resets the lock', async () => {
    const { engine } = hotel();
    const first = await create(engine, '204');
    const second = await create(engine, '204', 'not_opening');
    expect(second.door!.code).not.toBe(first.door!.code);
    expect(second.door!.version).toBeGreaterThan(first.door!.version);
    expect((await runAction(engine, { type: 'show_door_code', room: '204' })).door!.code).toBe(second.door!.code);
  });

  it('stay out of the live data, the activity log and the pop-up message', async () => {
    const { engine } = hotel();
    const r = await create(engine, '204');
    expect(snapshot(engine).rooms.find((x) => x.id === '204')!.door).toEqual({ createdAt: '06:00', reason: 'guest lost the key', version: r.door!.version });
    const log = engine.state.activity.map((a) => a.text).join('\n');
    expect(log).toContain('Door lock of room 204 reset (guest lost the key)');
    expect(log + r.message).not.toContain(r.door!.code);
  });

  it('end when the guest leaves, and pass to the first guest of an empty room', async () => {
    const { engine } = hotel();
    await create(engine, '204');
    await create(engine, '301', 'safety');
    engine.state.rooms.get('204')!.occupiedBy = null;
    engine.state.rooms.get('301')!.occupiedBy = 'Anna Rossi';
    engine.locks.sync();
    expect(engine.state.doorCodes.has('204')).toBe(false);
    expect(engine.state.doorCodes.get('301')!.bookingId).toBe('B1');
    engine.state.rooms.get('301')!.occupiedBy = null;
    engine.locks.sync();
    expect(engine.state.doorCodes.size).toBe(0);
  });

  it('survive a restart in the middle of the day', async () => {
    const { engine, dir } = hotel();
    engine.store.bind('day-1');
    const r = await create(engine, '204');
    engine.store.flush();
    expect(hotel(dir).engine.store.bind('day-1').doorCodes[0]).toMatchObject({ room: '204', code: r.door!.code });
    expect(hotel(dir).engine.store.bind('day-2').doorCodes).toEqual([]);
  });

  it('refuse an unknown room or a missing reason', async () => {
    const { engine } = hotel();
    expect((await create(engine, '999')).ok).toBe(false);
    expect((await create(engine, '204', 'constructor')).ok).toBe(false);
    expect((await runAction(engine, { type: 'show_door_code', room: '204' })).ok).toBe(false);
  });
});
