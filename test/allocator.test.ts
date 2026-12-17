import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeRoom } from '../src/api/normalize.js';
import { loadConfig } from '../src/config.js';
import { Engine } from '../src/engine/engine.js';
import type { Notice } from '../src/engine/state.js';
import { Logger } from '../src/util/logger.js';

const temp: string[] = [];
afterEach(() => temp.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function hotel(rooms: { room: number; occupied_by?: string }[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alloc-'));
  temp.push(dir);
  const engine = new Engine({ ...loadConfig({ dirs: { data: dir, logs: dir, reports: dir } }), aiProviders: [] }, { log: new Logger({ quiet: true }) });
  for (const r of rooms) engine.state.rooms.set(String(r.room), normalizeRoom({ occupied_by: null, clean: true, ...r })!);
  const post = vi.spyOn(engine.api, 'post').mockResolvedValue({ ok: true, status: 200, data: {}, error: null, ms: 1 });
  vi.spyOn(engine.api, 'get').mockResolvedValue({ ok: false, status: 404, data: null, error: 'no', ms: 1 });
  const assigned = () => post.mock.calls.filter(([p]) => p === '/assign').map(([, b]) => `${(b as any).booking_id}>${(b as any).room}`);
  return { engine, assigned };
}
const notice = (text: string): Notice => ({ id: 'E32', text, receivedAt: 841, deadline: 1021, status: 'active', plan: null, planSource: 'ai', steps: [], summary: '', history: [], completedAt: null });

describe('practice day 17 Dec, 9:14 PM', () => {
  const stay = (engine: Engine) => Object.assign(engine.state.ensureBooking('B6388', 'B6388'), { guest: 'Rosa Vargas', status: 'staying', room: '101', detailsKnown: true });

  it('moves a guest out of a closed room once, not twice', async () => {
    const { engine, assigned } = hotel([{ room: 101, occupied_by: 'B6388' }, { room: 102 }, { room: 202 }]);
    stay(engine);
    const n = notice('Rooms 101 and 304 must be empty and clean at 17:01 and stay that way for one hour.');
    engine.state.notices.push(n);
    engine.notices.apply(n, { summary: '', actions: [{ type: 'move_guest', booking_id: 'B6388', to_room: '102' }, { type: 'close_rooms', rooms: ['101'], move_guests_out: true, until: '18:01' }] } as any, 845);
    await engine.allocator.tick(845);
    await engine.allocator.tick(846);
    expect(assigned()).toEqual(['B6388>202']);
    expect(engine.state.moveRequests.every((m) => m.done)).toBe(true);
  });

  it('still moves the guest to a room that the notice names', async () => {
    const { engine, assigned } = hotel([{ room: 101, occupied_by: 'B6388' }, { room: 102 }, { room: 202 }]);
    stay(engine);
    const n = notice('Please move Rosa Vargas to room 102.');
    engine.notices.apply(n, { summary: '', actions: [{ type: 'move_guest', booking_id: 'B6388', to_room: '102' }] } as any, 845);
    await engine.allocator.tick(845);
    expect(assigned()).toEqual(['B6388>102']);
  });

  it('never offers a smaller room after the hotel refused a double for an unknown booking', async () => {
    const { engine, assigned } = hotel([{ room: 202 }, { room: 302 }, { room: 203 }]);
    Object.assign(engine.state.ensureBooking('B6472', 'B6472'), { status: 'staying', arrivedAt: 1153, minRank: 3, rejectedRooms: ['304'] });
    await engine.allocator.tick(1160);
    expect(assigned()).toEqual([]);
    engine.state.rooms.set('405', normalizeRoom({ room: 405, occupied_by: null, clean: true })!);
    await engine.allocator.tick(1162);
    expect(assigned()).toEqual(['B6472>405']);
  });

  it('does not guess a room ahead of arrival while the booked type is unknown', async () => {
    const { engine, assigned } = hotel([{ room: 201 }]);
    Object.assign(engine.state.ensureBooking('B6463', 'B6463'), { arrivalTime: 880 });
    await engine.allocator.tick(840);
    expect(assigned()).toEqual([]);
  });
});
