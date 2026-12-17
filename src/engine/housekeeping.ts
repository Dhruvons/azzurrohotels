import { hardViolations, needOf, type RelaxLevel, roomCost } from '../domain/suitability.js';
import { formatClock } from '../domain/time.js';
import type { Booking, Room } from '../domain/types.js';
import type { Engine } from './engine.js';
import { who } from './events.js';

const CLEAN_MINUTES = 30;
const CLEAN_WITHIN = 240;

export interface CleaningPlanItem {
  room: string;
  latestStart: number;
  reason: string;
}

/**
 * Housekeeping scheduler (2 cleaners, 30 min per room, every dirty room within 4 hours).
 * Each dirty room gets a "latest start" time: the earlier of its 4-hour limit and the moment a
 * guest will need it. Free cleaners always take the room with the earliest latest start.
 * A cleaner is never sent into a room where a guest is staying.
 */
export class Housekeeping {
  constructor(private readonly engine: Engine) {}

  busyCount(): number {
    const s = this.engine.state;
    let n = 0;
    for (const r of s.rooms.values()) if (r.cleanerInside) n++;
    for (const id of s.pendingCleaning.keys()) {
      const r = s.rooms.get(id);
      if (!r || !r.cleanerInside) n++;
    }
    return n;
  }

  private mayEnter(r: Room, now: number): boolean {
    const s = this.engine.state;
    const blk = s.blocks.get(r.id);
    return !(blk && !blk.allowCleaning && s.isBlocked(r.id, now));
  }

  async tick(now: number): Promise<void> {
    const s = this.engine.state;
    let free = s.cleanersTotal - this.busyCount();
    if (free <= 0) return;
    for (const item of this.plan(now)) {
      if (free <= 0) break;
      const room = s.rooms.get(item.room);
      if (!room || room.occupiedBy) continue;
      if (await this.engine.clean(room, item.reason)) free--;
    }
  }

  plan(now: number): CleaningPlanItem[] {
    const s = this.engine.state;
    const dirty = [...s.rooms.values()].filter(
      (r) =>
        !r.occupiedBy &&
        !r.cleanerInside &&
        !s.pendingCleaning.has(r.id) &&
        (!r.clean || s.forceClean.has(r.id)) &&
        this.mayEnter(r, now) &&
        !s.onCooldown(`clean:${r.id}`),
    );
    if (!dirty.length) return [];
    const needed = this.shortage(now, dirty);
    return dirty
      .map((r) => {
        const since = s.dirtySince.get(r.id) ?? now;
        let latest = since + CLEAN_WITHIN - CLEAN_MINUTES;
        let reason = `dirty since ${formatClock(since)}, must be clean by ${formatClock(since + CLEAN_WITHIN)}`;
        const fc = s.forceClean.get(r.id);
        if (fc) {
          const d = (fc.deadline ?? now + 60) - CLEAN_MINUTES;
          if (d < latest || r.clean) {
            latest = d;
            reason = fc.reason;
          }
        }
        const res = s.reserved.get(r.id);
        if (res && !r.clean) {
          const d = (res.deadline ?? now + 60) - CLEAN_MINUTES;
          if (d < latest) {
            latest = d;
            reason = `kept free for: ${res.reason}`;
          }
        }
        const need = needed.get(r.id);
        if (need && need.at - CLEAN_MINUTES < latest) {
          latest = need.at - CLEAN_MINUTES;
          reason = need.why;
        }
        return { room: r.id, latestStart: latest, reason };
      })
      .sort((a, b) => a.latestStart - b.latestStart || Number(b.room) - Number(a.room));
  }

  /**
   * Plays the rest of the day forward: guests who need a room are matched to rooms that are
   * already ready; whoever is left over claims a dirty room, which then becomes urgent.
   */
  private shortage(now: number, dirty: Room[]): Map<string, { at: number; why: string }> {
    const s = this.engine.state;
    const alloc = this.engine.allocator;
    const pool = [...s.rooms.values()].filter((r) => alloc.available(r, null, now));
    const demand: { b: Booking; at: number; why: string; exclude?: string }[] = [];
    for (const b of s.bookings.values()) {
      if (s.isWaiting(b)) {
        demand.push({ b, at: now, why: `${who(b)} is waiting at the desk` });
      } else if (b.status === 'expected' && b.arrivedAt === null && b.lostAt === null) {
        const held = b.room ? s.rooms.get(b.room) : undefined;
        if (held && alloc.available(held, b, now)) continue;
        const at = alloc.needTime(b, now);
        demand.push({ b, at, why: `needed for ${who(b)} arriving ${formatClock(at)}` });
      }
    }
    for (const m of alloc.requiredMoves(now)) {
      demand.push({ b: m.booking, at: m.deadline ?? now, why: `needed to move ${who(m.booking)} out of ${m.from.id}`, exclude: m.from.id });
    }
    demand.sort((a, b) => a.at - b.at);

    const claimed = new Map<string, { at: number; why: string }>();
    const left = [...dirty].filter((r) => !s.isBlocked(r.id, now) && !s.reserved.has(r.id));
    const pickBest = (rooms: Room[], b: Booking, relax: RelaxLevel, exclude?: string): number => {
      const need = needOf(b);
      let best = -1;
      let bestCost = Infinity;
      rooms.forEach((r, i) => {
        if (r.id === exclude || hardViolations(r, need, relax).length) return;
        const c = roomCost(r, need);
        if (c < bestCost) {
          bestCost = c;
          best = i;
        }
      });
      return best;
    };
    // For each guest: a ready room that fits fully, else a dirty room that fits fully (which then
    // becomes urgent), and only then a compromise.
    for (const d of demand) {
      for (const relax of [0, 1, 2] as RelaxLevel[]) {
        const i = pickBest(pool, d.b, relax, d.exclude);
        if (i >= 0) {
          pool.splice(i, 1);
          break;
        }
        const j = pickBest(left, d.b, relax, d.exclude);
        if (j >= 0) {
          const r = left.splice(j, 1)[0];
          claimed.set(r.id, { at: d.at, why: d.why });
          break;
        }
      }
    }
    return claimed;
  }
}
