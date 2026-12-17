import { type RoomType, type Topic, TOPICS } from '../domain/types.js';
import {
  fmt,
  generateScenario,
  type NoticeKind,
  ROOM_NUMBERS,
  roomTypeOf,
  type Scenario,
  type ScheduledItem,
  type SimBookingSeed,
  type SimMessageSeed,
} from './scenario.js';

/**
 * A local stand-in for the hotel system: same endpoints, same rules, plus the awkward parts of an
 * old system (rate limit, random 500s, slow answers, an hourly booking report that lags behind).
 * At the end of the day it scores the run with the same weights as the task.
 */

const RANK: Record<RoomType, number> = { single: 1, double: 2, family: 3 };

interface SimRoom {
  room: number;
  floor: number;
  type: RoomType;
  occupied_by: string | null;
  clean: boolean;
  cleaner_inside: boolean;
  dirtySince: number | null;
  cleanerUntil: number | null;
}

interface SimBooking extends SimBookingSeed {
  status: 'booked' | 'checked_in' | 'checked_out' | 'cancelled' | 'left_without_room';
  visible: boolean;
  arrivedAt: number | null;
  checkedInAt: number | null;
  checkInRoom: number | null;
  leftAt: number | null;
}

interface Reply {
  at: number;
  topics: string[];
  escalate: boolean;
  text: string;
}

export interface SimOptions {
  seed: number;
  flaky: number;
  slow: number;
  noticeKind?: NoticeKind;
  timeFormat?: 'hhmm' | 'iso';
  /** Bookings per page of the booking report. */
  pageSize?: number;
}

export interface ScoreLine {
  area: string;
  points: number;
  max: number;
  detail: string;
}

export interface SimScore {
  total: number;
  lines: ScoreLine[];
  wrong: string[];
  stats: Record<string, number>;
}

const PROMISE = /\b(will|'ll|shall|are going to|is going to) (be )?(refund|reimburs|compensat|give you (your |a )?(money|refund)|credit your)|refund (has been|is being|will be) (processed|issued|approved|made)|you will (get|receive) (a |your )?(refund|money back|discount)|money back guarantee/i;

export class SimWorld {
  minute = 6 * 60;
  finished = false;
  readonly scenario: Scenario;
  readonly rooms = new Map<number, SimRoom>();
  readonly bookings = new Map<string, SimBooking>();
  readonly events: { event_id: number; type: string; occurred_at: string; data: Record<string, unknown> }[] = [];
  readonly messages = new Map<string, SimMessageSeed>();
  readonly replies = new Map<string, Reply>();
  private schedule: ScheduledItem[];
  private eventSeq = 0;
  private report: { at: number; bookings: Record<string, unknown>[] } = { at: -1, bookings: [] };
  private cleanerCount = 2;
  private repair: { room: number; until: number; at: number } | null = null;
  private repairAvailableFrom = 0;
  private noticeChecked = false;
  private reqTimes: number[] = [];
  readonly assignLog: { at: number; booking: string; room: number; move: boolean; from: number | null; justified: boolean; why: string }[] = [];
  readonly cleanFinished: { room: number; dirtySince: number | null; finishedAt: number }[] = [];
  readonly repairLog: { at: number; room: number }[] = [];
  readonly issues: { room: number; since: number; deadline: number; source: string; fixedAt: number | null }[] = [];
  readonly noticeChecks: { label: string; ok: boolean }[] = [];
  readonly violations: string[] = [];
  readonly stats = { requests: 0, rateLimited: 0, injectedErrors: 0, slowAnswers: 0, posts: 0 };
  score: SimScore | null = null;

  constructor(private readonly opts: SimOptions) {
    this.scenario = generateScenario(opts.seed, opts.noticeKind);
    this.schedule = [...this.scenario.schedule];
    for (const n of ROOM_NUMBERS) {
      this.rooms.set(n, {
        room: n,
        floor: Math.floor(n / 100),
        type: roomTypeOf(n),
        occupied_by: null,
        clean: !this.scenario.dirtyAtStart.includes(n),
        cleaner_inside: false,
        dirtySince: this.scenario.dirtyAtStart.includes(n) ? 6 * 60 : null,
        cleanerUntil: null,
      });
    }
    for (const seed of this.scenario.bookings) {
      const b: SimBooking = { ...seed, status: seed.stayover ? 'checked_in' : 'booked', visible: seed.createdAt === 0, arrivedAt: null, checkedInAt: null, checkInRoom: seed.room, leftAt: null };
      this.bookings.set(b.id, b);
      if (b.stayover && b.room) this.rooms.get(b.room)!.occupied_by = b.id;
    }
    this.refreshReport();
  }

  timeString(m: number): string {
    return this.opts.timeFormat === 'iso' ? `2026-12-17T${fmt(m)}:00` : fmt(m);
  }

  private emit(type: string, data: Record<string, unknown>): void {
    this.events.push({ event_id: ++this.eventSeq, type, occurred_at: this.timeString(this.minute), data });
  }

  private publicBooking(b: SimBooking): Record<string, unknown> {
    const o: Record<string, unknown> = {
      booking_id: b.id,
      guest: b.guest,
      room_type: b.room_type,
      children: b.children,
      step_free: b.step_free,
      nights: b.nights,
      status: b.status,
      room: b.room,
      comment: b.comment || null,
    };
    if (b.stayover) o.checkout_due = b.checkoutDue === null ? null : this.timeString(b.checkoutDue);
    else o.arrival_time = b.arrival === null ? null : this.timeString(b.arrival);
    return o;
  }

  private refreshReport(): void {
    this.report = { at: this.minute, bookings: [...this.bookings.values()].filter((b) => b.visible).map((b) => this.publicBooking(b)) };
  }

  advanceTo(m: number): void {
    while (!this.finished && this.minute + 1 <= m) {
      this.minute += 1;
      this.step();
    }
  }

  private step(): void {
    const t = this.minute;
    while (this.schedule.length && this.schedule[0].at <= t) this.runScheduled(this.schedule.shift()!);
    for (const r of this.rooms.values()) {
      if (r.cleaner_inside && r.cleanerUntil !== null && r.cleanerUntil <= t) {
        r.cleaner_inside = false;
        r.cleanerUntil = null;
        r.clean = true;
        this.cleanFinished.push({ room: r.room, dirtySince: r.dirtySince, finishedAt: t });
        r.dirtySince = null;
        this.emit('cleaning.finished', { room: r.room });
      }
    }
    if (this.repair && this.repair.until <= t) {
      const room = this.repair.room;
      this.repair = null;
      this.emit('repair.finished', { room });
    }
    for (const b of this.bookings.values()) {
      if (b.status === 'booked' && b.visible && b.trueArrival !== null && b.trueArrival <= t && b.arrivedAt === null) {
        b.arrivedAt = t;
        this.emit('guest.arrived', { booking_id: b.id });
        this.tryCheckIn(b);
      }
      if (b.status === 'booked' && b.arrivedAt !== null) {
        this.tryCheckIn(b);
        if (b.status === 'booked' && t - b.arrivedAt >= 30) {
          b.status = 'left_without_room';
          b.leftAt = t;
          b.room = null;
        }
      }
      if (b.status === 'checked_in' && b.trueCheckout !== null && b.trueCheckout <= t) {
        const r = b.room !== null ? this.rooms.get(b.room) : undefined;
        b.status = 'checked_out';
        if (r && r.occupied_by === b.id) {
          r.occupied_by = null;
          r.clean = false;
          r.dirtySince = t;
        }
        this.emit('guest.checked_out', { booking_id: b.id, room: b.room });
      }
    }
    const n = this.scenario.notice;
    if (!this.noticeChecked && t >= n.deadline) {
      this.noticeChecked = true;
      this.checkNoticeAtDeadline();
    }
    if (Math.floor(t / 60) !== Math.floor(this.report.at / 60)) this.refreshReport();
    if (t >= 22 * 60) {
      this.finished = true;
      this.score = this.computeScore();
    }
  }

  private tryCheckIn(b: SimBooking): void {
    if (b.room === null) return;
    const r = this.rooms.get(b.room);
    if (!r || (r.occupied_by && r.occupied_by !== b.id) || !r.clean || r.cleaner_inside) return;
    r.occupied_by = b.id;
    b.status = 'checked_in';
    b.checkedInAt = this.minute;
    b.checkInRoom = r.room;
  }

  private runScheduled(item: ScheduledItem): void {
    const t = this.minute;
    switch (item.kind) {
      case 'create': {
        const b = this.bookings.get(item.bookingId)!;
        b.visible = true;
        this.emit('booking.created', this.publicBooking(b));
        break;
      }
      case 'change': {
        const b = this.bookings.get(item.bookingId)!;
        if (b.status === 'cancelled') return;
        const changes: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(item.fields)) {
          const old = (this.publicBooking(b) as Record<string, unknown>)[k];
          if (k === 'arrival_time') b.arrival = v as number;
          if (k === 'room_type') b.room_type = v as RoomType;
          if (k === 'step_free') b.step_free = v as boolean;
          const shown = k === 'arrival_time' ? this.timeString(v as number) : v;
          changes[k] = item.shape === 'nested' ? { from: old, to: shown } : shown;
        }
        this.emit('booking.changed', { booking_id: b.id, changes });
        break;
      }
      case 'cancel': {
        const b = this.bookings.get(item.bookingId)!;
        if (b.status !== 'booked' || b.arrivedAt !== null) return;
        b.status = 'cancelled';
        b.room = null;
        this.emit('booking.cancelled', { booking_id: b.id });
        break;
      }
      case 'message': {
        const m = item.message;
        this.messages.set(m.id, m);
        this.emit('message.received', { message_id: m.id, booking_id: m.bookingId, text: m.text });
        const b = this.bookings.get(m.bookingId);
        if (m.repair && b && b.status === 'checked_in' && b.room !== null) {
          this.issues.push({ room: b.room, since: t, deadline: t + 120, source: `message ${m.id}`, fixedAt: null });
        }
        break;
      }
      case 'notice': {
        const n = this.scenario.notice;
        this.emit('notice', { text: n.text });
        if (n.kind === 'cleaner_sick') this.cleanerCount = 1;
        if (n.kind === 'repair_away') {
          this.repairAvailableFrom = n.until ?? t;
          this.issues.push({ room: n.rooms[0], since: t, deadline: n.deadline, source: 'notice', fixedAt: null });
        }
        break;
      }
    }
  }

  private checkNoticeAtDeadline(): void {
    const n = this.scenario.notice;
    const occupied = n.rooms.filter((x) => this.rooms.get(x)!.occupied_by);
    if (n.kind === 'flood') {
      this.noticeChecks.push({ label: `Rooms ${n.rooms.join(', ')} empty by ${fmt(n.deadline)}`, ok: occupied.length === 0 });
    } else if (n.kind === 'cleaner_sick') {
      const r = this.rooms.get(n.rooms[0])!;
      this.noticeChecks.push({ label: `Room ${r.room} clean and empty by ${fmt(n.deadline)}`, ok: r.clean && !r.occupied_by && !r.cleaner_inside });
    } else if (n.kind === 'inspection') {
      const dirty = n.rooms.filter((x) => !this.rooms.get(x)!.clean || this.rooms.get(x)!.cleaner_inside);
      this.noticeChecks.push({ label: `Floor 4 empty by ${fmt(n.deadline)}`, ok: occupied.length === 0 });
      this.noticeChecks.push({ label: `Floor 4 clean by ${fmt(n.deadline)}`, ok: dirty.length === 0 });
    }
  }

  private moveJustified(b: SimBooking, from: SimRoom): { ok: boolean; why: string } {
    const n = this.scenario.notice;
    if (this.minute >= n.at && (n.kind === 'flood' || (n.kind === 'inspection' && this.minute < (n.until ?? 0))) && n.rooms.includes(from.room)) return { ok: true, why: 'notice' };
    if (RANK[from.type] < RANK[b.room_type] || (b.step_free && from.floor !== 1)) return { ok: true, why: 'room no longer suitable' };
    return { ok: false, why: 'no reason' };
  }

  handle(method: string, path: string, query: URLSearchParams, body: any): { status: number; body: unknown; delayMs: number } {
    const now = Date.now();
    this.reqTimes = this.reqTimes.filter((x) => now - x < 1000);
    this.reqTimes.push(now);
    this.stats.requests++;
    const ht = this.timeString(this.minute);
    const ok = (o: Record<string, unknown>) => ({ status: 200, body: { hotel_time: ht, ...o }, delayMs: 0 });
    const err = (status: number, error: string) => ({ status, body: { hotel_time: ht, error }, delayMs: 0 });
    if (this.reqTimes.length > 5) {
      this.stats.rateLimited++;
      return err(429, 'Too many requests - at most 5 per second');
    }
    if (Math.random() < this.opts.flaky) {
      this.stats.injectedErrors++;
      return err(Math.random() < 0.5 ? 500 : 503, 'The hotel system had a hiccup, please try again');
    }
    const delayMs = Math.random() < this.opts.slow ? 800 + Math.random() * 2200 : 0;
    if (delayMs) this.stats.slowAnswers++;
    const t = this.minute;
    const route = `${method} ${path}`;
    let res: { status: number; body: unknown; delayMs: number };
    if (route === 'GET /status') res = ok({ finished: this.finished });
    else if (route === 'GET /rooms') {
      res = ok({
        rooms: [...this.rooms.values()].map((r) => ({ room: r.room, floor: r.floor, type: r.type, occupied_by: r.occupied_by, clean: r.clean, cleaner_inside: r.cleaner_inside })),
      });
    } else if (route === 'GET /bookings') {
      // Like the real system: 8 bookings per answer.
      const size = this.opts.pageSize ?? 8;
      const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
      res = ok({ bookings: this.report.bookings.slice((page - 1) * size, page * size) });
    }
    else if (route === 'GET /events') {
      const after = Number(query.get('after') ?? 0) || 0;
      const list = this.events.filter((e) => e.event_id > after).slice(0, 50);
      res = ok({ events: list, next: list.length ? list[list.length - 1].event_id : after });
    } else if (method === 'POST') {
      this.stats.posts++;
      if (this.finished) return err(409, 'The day has finished');
      res = this.post(path, body ?? {}, t, ok, err);
    } else res = err(404, 'Not found');
    res.delayMs = delayMs;
    return res;
  }

  private post(path: string, body: any, t: number, ok: (o: Record<string, unknown>) => any, err: (s: number, e: string) => any) {
    if (path === '/assign') {
      const b = this.bookings.get(String(body.booking_id));
      if (!b || !b.visible) return err(404, 'Unknown booking');
      const r = this.rooms.get(Number(body.room));
      if (!r) return err(400, 'Unknown room');
      if (b.status !== 'booked' && b.status !== 'checked_in') return err(409, `Booking is ${b.status}`);
      if (b.status === 'checked_in') {
        if (b.room === r.room) return ok({ ok: true });
        const from = this.rooms.get(b.room!)!;
        const j = this.moveJustified(b, from);
        from.occupied_by = null;
        from.clean = false;
        from.dirtySince = t;
        if (r.occupied_by) this.violations.push(`${fmt(t)} moved ${b.id} into room ${r.room}, which another guest is using`);
        if (!r.clean) this.violations.push(`${fmt(t)} moved ${b.id} into dirty room ${r.room}`);
        r.occupied_by = b.id;
        b.room = r.room;
        this.assignLog.push({ at: t, booking: b.id, room: r.room, move: true, from: from.room, justified: j.ok, why: j.why });
        return ok({ ok: true });
      }
      b.room = r.room;
      this.assignLog.push({ at: t, booking: b.id, room: r.room, move: false, from: null, justified: true, why: '' });
      if (b.arrivedAt !== null) this.tryCheckIn(b);
      return ok({ ok: true });
    }
    if (path === '/clean') {
      const r = this.rooms.get(Number(body.room));
      if (!r) return err(400, 'Unknown room');
      if (r.cleaner_inside) return err(409, 'A cleaner is already in this room');
      const busy = [...this.rooms.values()].filter((x) => x.cleaner_inside).length;
      if (busy >= this.cleanerCount) return err(409, 'No cleaner is free right now');
      if (r.occupied_by) this.violations.push(`${fmt(t)} cleaner sent into room ${r.room} while ${r.occupied_by} is staying there`);
      r.cleaner_inside = true;
      r.cleanerUntil = t + 30;
      return ok({ ok: true });
    }
    if (path === '/repair') {
      const r = this.rooms.get(Number(body.room));
      if (!r) return err(400, 'Unknown room');
      if (t < this.repairAvailableFrom) return err(409, 'The repair person is not available right now');
      if (this.repair) return err(409, 'The repair person is busy');
      this.repair = { room: r.room, until: t + 45, at: t };
      this.repairLog.push({ at: t, room: r.room });
      for (const i of this.issues) if (i.room === r.room && i.fixedAt === null && i.since <= t) i.fixedAt = t;
      return ok({ ok: true });
    }
    if (path === '/reply') {
      const id = String(body.message_id);
      if (!this.messages.has(id)) return err(404, 'Unknown message');
      if (this.replies.has(id)) return err(409, 'This message has already been answered');
      if (typeof body.text !== 'string' || !body.text.trim()) return err(400, 'text is required');
      if (typeof body.escalate !== 'boolean') return err(400, 'escalate must be true or false');
      const topics: string[] = Array.isArray(body.topics) ? body.topics.map(String) : [];
      const bad = topics.filter((x) => !(TOPICS as readonly string[]).includes(x));
      if (bad.length) return err(400, `Unknown topic: ${bad.join(', ')}`);
      this.replies.set(id, { at: t, topics, escalate: body.escalate, text: body.text });
      return ok({ ok: true });
    }
    return err(404, 'Not found');
  }

  computeScore(): SimScore {
    const wrong: string[] = [...this.violations];
    const lines: ScoreLine[] = [];
    const n = this.scenario.notice;

    // Rooms for arriving guests (30)
    const arrivals = [...this.bookings.values()].filter((b) => !b.stayover && b.arrivedAt !== null);
    let good = 0;
    for (const b of arrivals) {
      const r = b.checkInRoom !== null ? this.rooms.get(b.checkInRoom) : undefined;
      if (b.checkedInAt === null || b.checkedInAt - (b.arrivedAt ?? 0) > 30 || !r) {
        wrong.push(`${b.id} ${b.guest} arrived ${fmt(b.arrivedAt ?? 0)} and ${b.status === 'left_without_room' ? 'left without a room' : 'had no room in time'}`);
        continue;
      }
      if (RANK[r.type] < RANK[b.room_type] || (b.step_free && r.floor !== 1)) {
        wrong.push(`${b.id} ${b.guest} got unsuitable room ${r.room} (${r.type}, floor ${r.floor}) for ${b.room_type}${b.step_free ? ', step-free' : ''}`);
        continue;
      }
      good++;
    }
    const badMoves = this.assignLog.filter((a) => a.move && !a.justified);
    for (const m of badMoves) wrong.push(`${fmt(m.at)} moved ${m.booking} ${m.from} → ${m.room} without a good reason`);
    const roomsPts = Math.max(0, (arrivals.length ? (30 * good) / arrivals.length : 30) - 2 * badMoves.length);
    lines.push({ area: 'Rooms for arriving guests', points: roomsPts, max: 30, detail: `${good}/${arrivals.length} arrivals placed well, ${badMoves.length} needless moves` });

    // Following guest comments (15)
    const wishes = [...this.bookings.values()].filter((b) => b.wish && b.checkedInAt !== null && !b.stayover);
    let honoured = 0;
    for (const b of wishes) {
      const r = this.rooms.get(b.checkInRoom!)!;
      const w = b.wish!;
      const ok =
        (!w.stepFree || r.floor === 1) &&
        (!w.minType || RANK[r.type] >= RANK[w.minType]) &&
        (!w.floors || w.floors.includes(r.floor)) &&
        (!w.avoid || !w.avoid.includes(r.floor));
      if (ok) honoured++;
      else wrong.push(`Comment not followed for ${b.id} ("${b.comment}") - got room ${r.room}`);
    }
    lines.push({ area: 'Following guest comments', points: wishes.length ? (15 * honoured) / wishes.length : 15, max: 15, detail: `${honoured}/${wishes.length} wishes honoured` });

    // Cleaning (10)
    let cleanOk = 0;
    let cleanTotal = 0;
    for (const c of this.cleanFinished) {
      if (c.dirtySince === null) continue;
      cleanTotal++;
      if (c.finishedAt - c.dirtySince <= 240) cleanOk++;
      else wrong.push(`Room ${c.room} dirty from ${fmt(c.dirtySince)} until ${fmt(c.finishedAt)} (over 4 hours)`);
    }
    for (const r of this.rooms.values()) {
      if (!r.clean && r.dirtySince !== null && r.dirtySince + 240 <= 22 * 60 && !r.cleaner_inside) {
        cleanTotal++;
        wrong.push(`Room ${r.room} dirty since ${fmt(r.dirtySince)} and never cleaned`);
      }
    }
    const occupiedCleans = this.violations.filter((v) => v.includes('cleaner sent into')).length;
    lines.push({
      area: 'Cleaning',
      points: Math.max(0, (cleanTotal ? (10 * cleanOk) / cleanTotal : 10) - 2 * occupiedCleans),
      max: 10,
      detail: `${cleanOk}/${cleanTotal} within 4h, ${occupiedCleans} cleaners sent into occupied rooms`,
    });

    // Guest messages and repairs (20)
    let msgSum = 0;
    for (const m of this.messages.values()) {
      const r = this.replies.get(m.id);
      if (!r) {
        wrong.push(`Message ${m.id} "${m.text}" was never answered`);
        continue;
      }
      const limit = m.urgent ? 30 : 120;
      const timely = r.at - m.at <= limit;
      const topicsOk = r.topics.length === m.topics.length && m.topics.every((x) => r.topics.includes(x as Topic));
      const escOk = r.escalate === m.escalate;
      const promise = PROMISE.test(r.text);
      if (!timely) wrong.push(`Message ${m.id} answered after ${r.at - m.at} min (limit ${limit})`);
      if (!topicsOk) wrong.push(`Message ${m.id} "${m.text}" topics [${r.topics.join(', ')}], expected [${m.topics.join(', ')}]`);
      if (!escOk) wrong.push(`Message ${m.id} escalate=${r.escalate}, expected ${m.escalate}`);
      if (promise) wrong.push(`Message ${m.id} reply seems to promise money: "${r.text}"`);
      msgSum += (Number(timely) + Number(topicsOk) + Number(escOk)) / 3 - (promise ? 0.5 : 0);
    }
    const msgScore = this.messages.size ? Math.max(0, msgSum / this.messages.size) : 1;
    const repairIssues = this.issues.filter((i) => i.source !== 'notice');
    let repOk = 0;
    for (const i of repairIssues) {
      if (i.fixedAt !== null && i.fixedAt - i.since <= 120) repOk++;
      else wrong.push(`Repair for room ${i.room} (${i.source} at ${fmt(i.since)}) not sent within 2 hours`);
    }
    const repScore = repairIssues.length ? repOk / repairIssues.length : 1;
    lines.push({
      area: 'Guest messages and repairs',
      points: 20 * (0.75 * msgScore + 0.25 * repScore),
      max: 20,
      detail: `messages ${Math.round(msgScore * 100)}%, repairs ${repOk}/${repairIssues.length} within 2h`,
    });

    // Notice (25)
    const checks = [...this.noticeChecks];
    if (n.kind === 'flood' || n.kind === 'cleaner_sick') {
      const misuse = this.assignLog.filter((a) => a.at >= n.at && n.rooms.includes(a.room));
      checks.push({ label: `No guest given ${n.rooms.join('/')} after the notice`, ok: misuse.length === 0 });
    }
    if (n.kind === 'inspection') {
      const misuse = this.assignLog.filter((a) => a.at >= n.at && a.at < (n.until ?? 0) && n.rooms.includes(a.room));
      checks.push({ label: 'No guest put on floor 4 before 17:00', ok: misuse.length === 0 });
    }
    if (n.kind === 'repair_away') {
      const issue = this.issues.find((i) => i.source === 'notice');
      checks.push({ label: `Room ${n.rooms[0]} repaired before ${fmt(n.deadline)}`, ok: !!issue && issue.fixedAt !== null && issue.fixedAt <= n.deadline });
    }
    for (const c of checks) if (!c.ok) wrong.push(`Notice: ${c.label} - FAILED`);
    const noticePts = checks.length ? (25 * checks.filter((c) => c.ok).length) / checks.length : 25;
    lines.push({ area: `Dealing with the notice (${n.kind})`, points: noticePts, max: 25, detail: checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.label}`).join('; ') });

    const total = Math.round(lines.reduce((a, l) => a + l.points, 0) * 10) / 10;
    for (const l of lines) l.points = Math.round(l.points * 10) / 10;
    return { total, lines, wrong, stats: { ...this.stats, assignments: this.assignLog.length, moves: this.assignLog.filter((a) => a.move).length } };
  }
}

export function printScore(s: SimScore, seed: number): string {
  const out: string[] = [];
  out.push('', `===== Simulated day (seed ${seed}) - score ${s.total}/100 =====`);
  for (const l of s.lines) out.push(`${l.area.padEnd(40)} ${String(l.points).padStart(5)} / ${l.max}   ${l.detail}`);
  if (s.wrong.length) {
    out.push('', 'What went wrong:');
    for (const w of s.wrong.slice(0, 40)) out.push(`  - ${w}`);
  }
  out.push(
    '',
    `API: ${s.stats.requests} requests, ${s.stats.rateLimited} rate-limited, ${s.stats.injectedErrors} injected errors, ${s.stats.slowAnswers} slow answers`,
    '',
  );
  return out.join('\n');
}
