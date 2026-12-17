import {
  hardViolations,
  type Need,
  needOf,
  needsFloor1,
  NO_PRESSURE,
  type Pressure,
  type RelaxLevel,
  roomCost,
} from '../domain/suitability.js';
import { DAY_END, formatClock } from '../domain/time.js';
import { type Booking, RANK_TYPE, type Room, type RoomType, TYPE_RANK } from '../domain/types.js';
import type { Engine } from './engine.js';
import { who } from './events.js';

export interface Candidate {
  room: Room;
  cost: number;
  relax: RelaxLevel;
}

/**
 * Room allocation.
 * 1. Guests standing at the desk get the best free, clean, suitable room immediately.
 * 2. Guests who must move (room closed by a notice, booking changed, guest asked) are moved.
 * 3. Guests arriving soon get a ready room in advance, so check-in is instant even if the
 *    hotel system is slow at that moment. Pre-assignments can be changed freely until the guest
 *    arrives (that is not a move).
 * Bigger rooms and floor-1 rooms are kept for the guests who will need them later in the day.
 */
export class Allocator {
  private recheck = new Map<string, string>();
  private warned = new Map<string, number>();

  constructor(private readonly engine: Engine) {}

  requestRecheck(b: Booking, reason: string): void {
    this.recheck.set(b.id, reason);
  }

  needTime(b: Booking, now: number): number {
    return b.expectedArrivalOverride ?? b.arrivalTime ?? now;
  }

  /** Free, clean, unblocked, not held for someone else. */
  available(room: Room, forBooking: Booking | null, now: number): boolean {
    const s = this.engine.state;
    if (!room.clean || room.cleanerInside || s.pendingCleaning.has(room.id)) return false;
    if (room.occupiedBy) {
      const occ = s.bookingByOccupant(room.occupiedBy);
      if (!forBooking || occ !== forBooking) return false;
    }
    if (s.isBlocked(room.id, now) || s.reserved.has(room.id)) return false;
    if (s.heldBy(room.id, forBooking ?? undefined)) return false;
    if (forBooking && s.onCooldown(`room:${forBooking.id}:${room.id}`)) return false;
    if (forBooking?.rejectedRooms?.includes(room.id)) return false;
    if (this.engine.cfg.qa.gateRooms && !this.engine.qa.roomReleased(room.id)) return false;
    return true;
  }

  sameFloorFloors(need: Need, self: Booking): number[] {
    if (!need.sameFloorAs?.length) return [];
    const s = this.engine.state;
    const floors = new Set<number>();
    for (const name of need.sameFloorAs) {
      const q = name.toLowerCase().trim();
      for (const b of s.bookings.values()) {
        if (b === self) continue;
        if (b.id.toLowerCase() !== q && !b.guest.toLowerCase().includes(q)) continue;
        const r = s.roomOfGuest(b) ?? (b.room ? s.rooms.get(b.room) : undefined);
        if (r) floors.add(r.floor);
      }
    }
    return [...floors];
  }

  candidates(b: Booking, now: number, opts: { exclude?: string; pressure?: Pressure } = {}): Candidate[] {
    const need = needOf(b);
    const pressure = opts.pressure ?? this.pressure(now);
    const same = this.sameFloorFloors(need, b);
    const rooms = [...this.engine.state.rooms.values()].filter((r) => r.id !== opts.exclude && this.available(r, b, now));
    for (const relax of [0, 1, 2] as RelaxLevel[]) {
      const ok = rooms.filter((r) => hardViolations(r, need, relax).length === 0);
      if (ok.length) {
        return ok.map((room) => ({ room, relax, cost: roomCost(room, need, pressure, same) })).sort((a, b) => a.cost - b.cost);
      }
    }
    return [];
  }

  /** How short each room type (and floor 1) will be for the rest of the day. */
  pressure(now: number): Pressure {
    const s = this.engine.state;
    const demand: Record<RoomType, number> = { single: 0, double: 0, family: 0 };
    let floor1Demand = 0;
    for (const b of s.bookings.values()) {
      const future = b.status === 'expected' && b.arrivedAt === null && b.lostAt === null && !b.room;
      if (!future && !s.isWaiting(b)) continue;
      const n = needOf(b);
      demand[RANK_TYPE[n.minRank]]++;
      if (needsFloor1(n)) floor1Demand++;
    }
    const supply: Record<RoomType, number> = { single: 0, double: 0, family: 0 };
    let floor1Supply = 0;
    for (const r of s.rooms.values()) {
      if (s.isBlocked(r.id, now) || s.reserved.has(r.id) || s.heldBy(r.id)) continue;
      if (r.occupiedBy) {
        const occ = s.bookingByOccupant(r.occupiedBy);
        const leavesToday = occ && occ.checkoutDue !== null && occ.checkoutDue < DAY_END - 60;
        if (!leavesToday) continue;
      }
      supply[r.type]++;
      if (r.floor === 1) floor1Supply++;
    }
    const clamp = (x: number) => Math.max(0, Math.min(2, x));
    return {
      type: {
        single: clamp(demand.single / Math.max(1, supply.single)),
        double: clamp(demand.double / Math.max(1, supply.double)),
        family: clamp(demand.family / Math.max(1, supply.family)),
      },
      floor1: clamp(floor1Demand / Math.max(1, floor1Supply)),
    };
  }

  /**
   * Lookahead: plays out who else still needs a room today and returns how badly they would be
   * served if `taken` were used now (0 = everyone still gets a room that fits them).
   */
  shortfall(taken: Room | null, self: Booking, now: number): number {
    const s = this.engine.state;
    const pool: Room[] = [];
    for (const r of s.rooms.values()) {
      if (taken && r.id === taken.id) continue;
      const blk = s.blocks.get(r.id);
      if (blk && blk.until === null && s.isBlocked(r.id, now)) continue;
      if (s.reserved.has(r.id) || s.heldBy(r.id, self)) continue;
      if (r.occupiedBy) {
        const occ = s.bookingByOccupant(r.occupiedBy);
        if (!(occ && occ !== self && occ.checkoutDue !== null && occ.checkoutDue < DAY_END - 30)) continue;
      }
      pool.push(r);
    }
    const future = [...s.bookings.values()]
      .filter((b) => b !== self && b.status === 'expected' && b.arrivedAt === null && b.lostAt === null && !b.room)
      .map((b) => needOf(b));
    const fits = (r: Room, n: Need, relax: RelaxLevel) => hardViolations(r, n, relax).length === 0;
    future.sort((x, y) => pool.filter((r) => fits(r, x, 0)).length - pool.filter((r) => fits(r, y, 0)).length);
    let penalty = 0;
    for (const n of future) {
      let placed = false;
      for (const relax of [0, 1, 2] as RelaxLevel[]) {
        let best = -1;
        let bestCost = Infinity;
        pool.forEach((r, i) => {
          if (!fits(r, n, relax)) return;
          const c = roomCost(r, n);
          if (c < bestCost) {
            bestCost = c;
            best = i;
          }
        });
        if (best >= 0) {
          pool.splice(best, 1);
          penalty += [0, 1, 3][relax];
          placed = true;
          break;
        }
      }
      if (!placed) penalty += 6;
    }
    return penalty;
  }

  /** Picks among the best candidates the one that leaves later guests best off. */
  choose(b: Booking, cands: Candidate[], now: number): (Candidate & { harm: number }) | null {
    if (!cands.length) return null;
    const level = cands[0].relax;
    const top = cands.filter((c) => c.relax === level).slice(0, 8);
    if (top.length === 1) return { ...top[0], harm: Math.max(0, this.shortfall(top[0].room, b, now) - this.shortfall(null, b, now)) };
    const base = this.shortfall(null, b, now);
    let best: (Candidate & { harm: number; score: number }) | null = null;
    for (const c of top) {
      const harm = Math.max(0, this.shortfall(c.room, b, now) - base);
      const score = c.cost + 25 * harm;
      if (!best || score < best.score) best = { ...c, harm, score };
    }
    return best;
  }

  /** Guests currently in a room that they must leave. */
  requiredMoves(now: number): { booking: Booking; reason: string; from: Room; deadline: number | null }[] {
    const s = this.engine.state;
    const out: { booking: Booking; reason: string; from: Room; deadline: number | null }[] = [];
    for (const r of s.rooms.values()) {
      if (!r.occupiedBy) continue;
      const b = s.bookingByOccupant(r.occupiedBy);
      if (!b || b.status === 'departed' || b.status === 'cancelled' || !s.isStayingGuest(b)) continue;
      const blk = s.blocks.get(r.id);
      if (blk && blk.evacuate && s.isBlocked(r.id, now)) {
        const notice = s.notices.find((n) => n.id === blk.noticeId);
        out.push({ booking: b, from: r, reason: `room ${r.id} closed: ${blk.reason}`, deadline: notice?.deadline ?? null });
        continue;
      }
      const why = this.recheck.get(b.id);
      if (why) {
        const relax: RelaxLevel = why.startsWith('guest asked') ? 0 : 1;
        if (hardViolations(r, needOf(b), relax).length) out.push({ booking: b, from: r, reason: why, deadline: null });
        else this.recheck.delete(b.id);
      }
    }
    return out;
  }

  private tightness(b: Booking): number {
    const need = needOf(b);
    let n = 0;
    for (const r of this.engine.state.rooms.values()) if (hardViolations(r, need, 0).length === 0) n++;
    return n;
  }

  describe(b: Booking, c: Candidate): string {
    const need = needOf(b);
    const parts = [`${c.room.type}, floor ${c.room.floor}`];
    if (need.minRank > need.bookedRank) parts.push(`upsized to ${RANK_TYPE[need.minRank]} for the party`);
    if (c.room.type !== RANK_TYPE[need.minRank]) parts.push(`free upgrade from ${RANK_TYPE[need.minRank]}`);
    if (need.flagStepFree) parts.push('step-free ✓');
    const summary = [b.commentReq?.affectsRoom ? b.commentReq.summary : '', b.messageReq?.affectsRoom ? b.messageReq.summary : '']
      .filter(Boolean)
      .join('; ');
    if (summary) parts.push(`guest wish: ${summary}${c.relax ? ' (could not meet all of it - no such room free)' : ' ✓'}`);
    return parts.join(', ');
  }

  async tick(now: number): Promise<void> {
    const s = this.engine.state;
    const pressure = this.pressure(now);

    const waiting = [...s.bookings.values()].filter((b) => s.isWaiting(b)).sort((a, b) => (a.arrivedAt ?? 0) - (b.arrivedAt ?? 0));
    for (const b of waiting) await this.placeWaiting(b, now, pressure);

    for (const m of this.requiredMoves(now)) await this.move(m.booking, m.from, m.reason, now);

    for (const req of s.moveRequests) {
      if (req.done) continue;
      const b = s.bookings.get(req.bookingId);
      const from = b ? s.roomOfGuest(b) : undefined;
      if (!b || !from) {
        if (b && b.status !== 'staying') req.done = true;
        continue;
      }
      // Already out of the room the notice was about (the closing moved them): a second move has no reason.
      if ((req.toRoom && req.toRoom === from.id) || (!req.toRoom && req.fromRoom && req.fromRoom !== from.id)) {
        req.done = true;
        continue;
      }
      const target = req.toRoom ? s.rooms.get(req.toRoom) : undefined;
      if (target && this.available(target, b, now)) {
        if (await this.engine.assign(b, target, req.reason, 'move')) req.done = true;
      } else if (await this.move(b, from, req.reason, now)) req.done = true;
    }

    const horizon = now + this.engine.cfg.preassignHorizonMin;
    const upcoming = [...s.bookings.values()].filter(
      (b) => b.status === 'expected' && b.arrivedAt === null && b.lostAt === null && this.needTime(b, now) <= horizon,
    );
    const tight = new Map(upcoming.map((b) => [b.id, this.tightness(b)]));
    upcoming.sort((a, b) => tight.get(a.id)! - tight.get(b.id)! || this.needTime(a, now) - this.needTime(b, now));
    for (const b of upcoming) await this.preassign(b, now, pressure);
  }

  private async placeWaiting(b: Booking, now: number, pressure: Pressure): Promise<void> {
    const s = this.engine.state;
    if (s.inflight.has(`assign:${b.id}`)) return;
    const waited = now - (b.arrivedAt ?? now);
    if (b.room) {
      const r = s.rooms.get(b.room);
      if (r && this.available(r, b, now) && hardViolations(r, needOf(b), 2).length === 0) {
        // The room is ready, so the hotel system should check them in by itself. If the room list
        // still shows it empty well after arrival, the hotel did not accept the room for this
        // booking (usually it is too small): confirm once, then give up on that room.
        const since = Math.max(b.arrivedAt ?? now, b.fieldUpdatedAt.room ?? 0);
        const syncedAfter = s.roomsSyncedHotel !== null && s.roomsSyncedHotel > since + 2;
        const nudged = s.nudged.get(b.id) === r.id;
        if (waited >= 4 && syncedAfter && (nudged || b.detailsKnown === false)) {
          (b.rejectedRooms ??= []).push(r.id);
          if (b.detailsKnown === false) b.minRank = Math.max(b.minRank ?? 1, TYPE_RANK[r.type] + 1);
          b.room = null;
          s.nudged.delete(b.id);
          this.engine.act('warn', `The hotel did not check ${who(b)} into room ${r.id} - it probably does not fit the booking. Trying another room.`);
        } else if (waited >= 4 && syncedAfter && !s.onCooldown(`nudge:${b.id}`)) {
          s.setCooldown(`nudge:${b.id}`, 4000);
          s.nudged.set(b.id, r.id);
          await this.engine.assign(b, r, 'room was ready; confirming check-in', 'arrival');
        }
        return;
      }
    }
    if (b.detailsKnown === false) {
      // We do not know what they booked (the hotel lost the event). Ask again, and meanwhile give
      // the largest free room, step-free if possible, so the hotel can check them in whatever it was.
      await this.engine.lookupBooking(b);
      if (b.detailsKnown === false) {
        const minRank = Math.min(3, b.minRank ?? 1);
        const free = [...s.rooms.values()].filter((r) => TYPE_RANK[r.type] >= minRank && this.available(r, b, now));
        free.sort((x, y) => TYPE_RANK[y.type] - TYPE_RANK[x.type] || Number(y.floor === 1) - Number(x.floor === 1) || x.number - y.number);
        if (free[0]) {
          await this.engine.assign(b, free[0], `booking details missing in the hotel system - largest free room (${free[0].type}) so any booking fits`, 'arrival');
          return;
        }
      }
    }
    if (this.engine.comments.pending(b) && waited < 4) return;
    const cands = this.candidates(b, now, { pressure });
    if (cands.length && cands[0].relax > 0) {
      // Only a room that misses one of the guest's wishes is free. If a room that fits fully is
      // being cleaned and will be ready well before they would give up, wait for it.
      const soon = this.readySoon(b, now);
      if (soon !== null && waited + soon <= 22) {
        this.warnNoRoom(b, now, `${who(b)}: a room that fits all their needs is ready in about ${Math.ceil(soon)} min - holding for it`);
        return;
      }
    }
    const pickNow = this.choose(b, cands, now);
    if (pickNow) {
      await this.engine.assign(b, pickNow.room, this.describe(b, pickNow), 'arrival');
      return;
    }
    if (await this.steal(b, now)) return;
    this.warnNoRoom(b, now, `${who(b)} is waiting and no clean suitable room is free - cleaning one now`);
  }

  private async preassign(b: Booking, now: number, pressure: Pressure): Promise<void> {
    const s = this.engine.state;
    if (s.inflight.has(`assign:${b.id}`)) return;
    // Without the booked type any choice is a guess; on arrival they get a room that fits any booking.
    if (b.detailsKnown === false) return;
    const need = needOf(b);
    if (b.room) {
      const r = s.rooms.get(b.room);
      if (r && this.available(r, b, now)) {
        const level = ([0, 1, 2] as RelaxLevel[]).find((l) => hardViolations(r, need, l).length === 0);
        if (level === 0) return;
        if (level !== undefined) {
          const better = this.candidates(b, now, { pressure }).find((c) => c.relax < level);
          if (!better) return;
        }
      }
    }
    if (this.engine.comments.pending(b) && this.needTime(b, now) - now > 10) return;
    const pick = this.choose(b, this.candidates(b, now, { pressure }), now);
    if (!pick) return;
    if (b.room === pick.room.id) return;
    // A compromise (a missed wish, or a room a later guest needs more) is only locked in when the
    // guest is close; until then rooms keep freeing up and housekeeping works on a better one.
    if ((pick.relax > 0 || pick.harm > 0) && !b.room && this.needTime(b, now) - now > 40) return;
    await this.engine.assign(b, pick.room, this.describe(b, pick), 'preassign');
  }

  /** Minutes until a room that fully fits this guest comes out of cleaning, if one is being cleaned. */
  readySoon(b: Booking, now: number): number | null {
    const s = this.engine.state;
    const need = needOf(b);
    let best: number | null = null;
    for (const r of s.rooms.values()) {
      if (!(r.cleanerInside || s.pendingCleaning.has(r.id)) || r.occupiedBy) continue;
      if (s.isBlocked(r.id, now) || s.reserved.has(r.id) || s.heldBy(r.id, b)) continue;
      if (hardViolations(r, need, 0).length) continue;
      const rec = [...s.cleanings].reverse().find((c) => c.room === r.id && c.finishedAt === null);
      const left = Math.max(0, (rec ? rec.startedAt : now) + 30 - now);
      if (best === null || left < best) best = left;
    }
    return best;
  }

  private async move(b: Booking, from: Room, reason: string, now: number): Promise<boolean> {
    const s = this.engine.state;
    if (s.inflight.has(`assign:${b.id}`)) return false;
    const pick = this.choose(b, this.candidates(b, now, { exclude: from.id }), now);
    if (!pick) {
      this.warnNoRoom(b, now, `${who(b)} must leave ${from.id} (${reason}) but no suitable clean room is free yet`);
      return false;
    }
    const ok = await this.engine.assign(b, pick.room, `${reason} → ${pick.room.type}, floor ${pick.room.floor}`, 'move');
    if (ok) this.recheck.delete(b.id);
    return ok;
  }

  /** Free a ready room for someone who needs it now by moving a later arrival's pre-assignment. */
  private async steal(b: Booking, now: number): Promise<boolean> {
    const s = this.engine.state;
    const need = needOf(b);
    const holders = [...s.bookings.values()]
      .filter((h) => h !== b && h.status === 'expected' && h.arrivedAt === null && h.room)
      .sort((x, y) => this.needTime(y, now) - this.needTime(x, now));
    for (const relax of [0, 1, 2] as RelaxLevel[]) {
      for (const h of holders) {
        const r = s.rooms.get(h.room!);
        if (!r || !r.clean || r.cleanerInside || r.occupiedBy || s.isBlocked(r.id, now) || s.reserved.has(r.id)) continue;
        if (hardViolations(r, need, relax).length) continue;
        const holderLevel = ([0, 1, 2] as RelaxLevel[]).find((l) => hardViolations(r, needOf(h), l).length === 0) ?? 2;
        const alt = this.candidates(h, now, { exclude: r.id });
        // Never make the later guest worse off than they are now.
        if (!alt.length || alt[0].relax > holderLevel) continue;
        if (!(await this.engine.assign(h, alt[0].room, `moved booking to free room ${r.id} for a guest at the desk`, 'preassign'))) continue;
        return this.engine.assign(b, r, `${r.type}, floor ${r.floor} (freed from a later arrival)`, 'arrival');
      }
    }
    return false;
  }

  private warnNoRoom(b: Booking, now: number, text: string): void {
    const last = this.warned.get(b.id);
    if (last !== undefined && now - last < 10) return;
    this.warned.set(b.id, now);
    this.engine.act('warn', text);
    this.engine.state.alert(now, text, 'warn');
  }

  /** Used by the dashboard for manual moves: suitable rooms for a booking, best first. */
  suggestions(b: Booking, now: number): { room: string; relax: number; cost: number }[] {
    const from = this.engine.state.roomOfGuest(b);
    return this.candidates(b, now, { exclude: from?.id, pressure: NO_PRESSURE })
      .slice(0, 6)
      .map((c) => ({ room: c.room.id, relax: c.relax, cost: Math.round(c.cost * 10) / 10 }));
  }

  arrivalLabel(b: Booking, now: number): string {
    return formatClock(this.needTime(b, now));
  }
}
