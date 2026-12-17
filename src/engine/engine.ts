import { createHash } from 'node:crypto';
import { type ApiResult, HotelApi, type Priority } from '../api/client.js';
import {
  asArray,
  bookingIdOf,
  extractBookingFields,
  type HotelEvent,
  nextCursor,
  normalizeEvent,
  normalizeRoom,
  parseStatus,
} from '../api/normalize.js';
import { type PageMemory, readAllPages } from '../api/pages.js';
import { LlmClient } from '../ai/llm.js';
import type { Config } from '../config.js';
import { DAY_END, DAY_START, formatClock, HotelClock, parseClock } from '../domain/time.js';
import type { ActivityEntry, Booking, GuestMessage, Room, Topic } from '../domain/types.js';
import { InspectionService } from '../qa/inspection.js';
import { type DayReport, writeReport } from '../report/report.js';
import { Logger } from '../util/logger.js';
import { Allocator } from './allocator.js';
import { CommentService } from './comments.js';
import { applyBookingFields, applyEvent, who } from './events.js';
import { Housekeeping } from './housekeeping.js';
import { DoorLocks } from './locks.js';
import { Maintenance } from './maintenance.js';
import { MessageService } from './messages.js';
import { NoticeService } from './notices.js';
import { RuntimeStore } from './persist.js';
import { HotelState } from './state.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Phase = 'starting' | 'waiting' | 'catching_up' | 'running' | 'finished' | 'stopped';

export interface EngineOptions {
  log?: Logger;
  /** Stop after one hotel day (used by the simulator demo and tests). */
  exitAfterDay?: boolean;
}

/**
 * The autopilot. Polls the hotel system carefully, keeps an up-to-date picture of the hotel,
 * and every second lets each planner (rooms, housekeeping, repairs, notices) act on it.
 * Guest messages are handled the moment they arrive.
 */
export class Engine {
  readonly clock = new HotelClock();
  readonly log: Logger;
  readonly api: HotelApi;
  readonly ai: LlmClient;
  readonly store: RuntimeStore;
  state: HotelState;
  allocator!: Allocator;
  housekeeping!: Housekeeping;
  maintenance!: Maintenance;
  messages!: MessageService;
  notices!: NoticeService;
  comments!: CommentService;
  locks!: DoorLocks;
  qa!: InspectionService;
  phase: Phase = 'starting';
  statusText = '';
  lastReportPath: string | null = null;
  lastReport: DayReport | null = null;
  dayNumber = 0;
  private running = false;
  private dayActive = false;
  private newDaySignal = false;
  private restoredReplies: Set<string> | null = null;
  private listeners = new Set<() => void>();
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStatusError = '';

  constructor(
    readonly cfg: Config,
    private readonly opts: EngineOptions = {},
  ) {
    this.log = opts.log ?? new Logger({ dir: cfg.dirs.logs, name: 'autopilot' });
    this.log.setClockLabel(() => (this.clock.known ? formatClock(this.clock.now()) : ''));
    this.api = new HotelApi({
      baseUrl: cfg.apiBase,
      apiKey: cfg.apiKey,
      maxPerSecond: cfg.maxRequestsPerSecond,
      timeoutMs: cfg.requestTimeoutMs,
      clock: this.clock,
      log: this.log,
      dryRun: cfg.dryRun,
    });
    this.ai = new LlmClient(cfg.ai, cfg.aiProviders);
    this.ai.onWarn = (m) => this.log.warn(m);
    this.store = new RuntimeStore(cfg.dirs.data);
    this.state = new HotelState(cfg.cleaners, cfg.repairStaff);
    this.createServices();
    this.clock.onReset = () => {
      if (this.phase === 'running') this.newDaySignal = true;
    };
  }

  private createServices(): void {
    this.allocator = new Allocator(this);
    this.housekeeping = new Housekeeping(this);
    this.maintenance = new Maintenance(this);
    this.messages = new MessageService(this);
    this.notices = new NoticeService(this);
    this.comments = new CommentService(this);
    this.locks = new DoorLocks(this);
    const previous = this.qa;
    this.qa = new InspectionService(this);
    if (previous) for (const fn of previous['notifiers'] as ((...a: any[]) => void)[]) this.qa.onNotify(fn);
  }

  now(): number {
    return this.clock.known ? this.clock.now() : DAY_START;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      for (const fn of this.listeners) {
        try {
          fn();
        } catch {
          /* listener errors never stop the hotel */
        }
      }
    }, 250);
  }

  act(kind: ActivityEntry['kind'], text: string, opts: { quiet?: boolean; at?: number } = {}): void {
    const at = opts.at ?? this.now();
    this.state.addActivity({ at, real: Date.now(), kind, text });
    if (opts.quiet) this.log.debug(text);
    else this.log.event(kind, text);
    this.emit();
  }

  // ---------------------------------------------------------------- actions

  async assign(b: Booking, room: Room, reason: string, mode: 'arrival' | 'preassign' | 'move' | 'manual'): Promise<boolean> {
    const s = this.state;
    const key = `assign:${b.id}`;
    if (s.inflight.has(key)) return false;
    s.inflight.set(key, Date.now());
    const before = s.isStayingGuest(b) ? s.roomOfGuest(b) : undefined;
    try {
      const res = await this.api.post('/assign', { booking_id: b.apiId, room: room.apiId }, mode === 'preassign' ? 1 : 0);
      if (!res.ok) {
        s.counters.failedActions++;
        s.setCooldown(`room:${b.id}:${room.id}`, 15000);
        this.act('warn', `Could not give room ${room.id} to ${who(b)}: ${res.error}`);
        return false;
      }
      const now = this.now();
      b.room = room.id;
      b.fieldUpdatedAt.room = now;
      if (before && before.id !== room.id) {
        before.occupiedBy = null;
        before.clean = false;
        if (!s.dirtySince.has(before.id)) s.dirtySince.set(before.id, now);
        room.occupiedBy = b.id;
        s.moves.push({ bookingId: b.id, guest: b.guest, from: before.id, to: room.id, at: now, reason });
        s.counters.moves++;
        this.act('move', `Moved ${who(b)} ${before.id} → ${room.id}: ${reason}`);
      } else if (b.arrivedAt !== null || before) {
        room.occupiedBy = b.id;
        b.checkedInAt ??= now;
        s.counters.arrivalAssignments++;
        this.act(mode === 'manual' ? 'manual' : 'assign', `${who(b)} → room ${room.id} (${reason})`);
      } else {
        s.counters.preassignments++;
        this.act(
          mode === 'manual' ? 'manual' : 'assign',
          `Room ${room.id} ready for ${who(b)} arriving ${formatClock(this.allocator.needTime(b, now))} (${reason})`,
        );
      }
      this.emit();
      return true;
    } finally {
      s.inflight.delete(key);
    }
  }

  async clean(room: Room, reason: string): Promise<boolean> {
    const s = this.state;
    if (room.occupiedBy) return false;
    const key = `clean:${room.id}`;
    if (s.inflight.has(key) || s.onCooldown(key)) return false;
    s.inflight.set(key, Date.now());
    try {
      const res = await this.api.post('/clean', { room: room.apiId }, 1);
      if (!res.ok) {
        s.setCooldown(key, 6000);
        if (/busy|no (free )?cleaner|unavailable|all cleaners|in use/i.test(res.error ?? '')) this.log.debug(`clean ${room.id} refused: ${res.error}`);
        else {
          s.counters.failedActions++;
          this.act('warn', `Cleaner could not be sent to ${room.id}: ${res.error}`);
        }
        return false;
      }
      const now = this.now();
      s.pendingCleaning.set(room.id, Date.now());
      room.cleanerInside = true;
      s.cleanings.push({ room: room.id, dirtySince: s.dirtySince.get(room.id) ?? null, startedAt: now, finishedAt: null });
      s.counters.cleans++;
      this.act('clean', `Cleaner → room ${room.id} (${reason})`);
      return true;
    } finally {
      s.inflight.delete(key);
    }
  }

  async repair(room: Room, reason: string): Promise<{ ok: boolean; busy: boolean; error: string | null }> {
    const res = await this.api.post('/repair', { room: room.apiId }, 1);
    if (res.ok) {
      this.state.counters.repairs++;
      this.act('repair', `Repair person → room ${room.id} (${reason})`);
      return { ok: true, busy: false, error: null };
    }
    const busy = /busy|already|unavailable|not available|in progress|occupied/i.test(res.error ?? '');
    if (!busy) this.act('warn', `Could not send the repair person to ${room.id}: ${res.error}`);
    return { ok: false, busy, error: res.error };
  }

  reply(msg: GuestMessage, text: string, topics: Topic[], escalate: boolean): Promise<ApiResult> {
    return this.api.post('/reply', { message_id: msg.apiId, text, topics, escalate }, 0);
  }

  // ---------------------------------------------------------------- syncing

  async pollEvents(replay = false): Promise<number> {
    let total = 0;
    for (let page = 0; page < 60; page++) {
      const res = await this.api.get(`/events?after=${encodeURIComponent(String(this.state.cursor))}`, replay ? 1 : 2);
      if (!res.ok) break;
      const raw = asArray(res.data, 'events', 'items', 'data', 'results');
      // The hotel numbers its events; a gap means some were lost. Bookings may be among them,
      // so re-read the booking report.
      const seqs = raw.map((r: any) => Number(r?.seq)).filter((n: number) => Number.isFinite(n)).sort((a: number, c: number) => a - c);
      let gap = false;
      for (const n of seqs) {
        if (this.lastRawSeq !== null && n > this.lastRawSeq + 1) gap = true;
        if (this.lastRawSeq === null || n > this.lastRawSeq) this.lastRawSeq = n;
      }
      if (gap && !this.state.catchingUp) {
        this.log.debug('The hotel system skipped some events - re-reading the booking report');
        void this.syncBookings();
      }
      const events = raw.map(normalizeEvent).filter((e): e is HotelEvent => !!e);
      const next = nextCursor(res.data, events, this.state.cursor);
      // Apply in the order things happened, even if the old system sends them shuffled.
      events.sort((a, b) => (a.seq !== null && b.seq !== null ? a.seq - b.seq : (a.at ?? 0) - (b.at ?? 0)));
      if (events.length && !this.store.bound) this.bindStore(events[0]);
      for (const e of events) {
        if (this.state.seenEvents.has(e.id)) continue;
        this.state.seenEvents.add(e.id);
        this.log.debug(`event ${e.id} ${e.type}`, raw.find((r: any) => String(r?.event_id ?? r?.id) === e.id));
        try {
          applyEvent(this, e, replay);
        } catch (err) {
          this.log.error(`Could not process hotel event ${e.id} (${e.type}): ${(err as Error).message}. Skipped it; everything else continues.`, e);
        }
        total++;
      }
      const advanced = String(next) !== String(this.state.cursor);
      this.state.cursor = next;
      if (events.length < 50 || !advanced) break;
    }
    return total;
  }

  private bindStore(first: HotelEvent): void {
    const digest = createHash('sha1').update(JSON.stringify(first.data ?? {})).digest('hex').slice(0, 12);
    const fp = `${first.id}|${first.type}|${first.at ?? ''}|${digest}`;
    this.state.firstEventFingerprint = fp;
    const { replied, repairs, doorCodes, resumed } = this.store.bind(fp);
    for (const d of doorCodes) if (!this.state.doorCodes.has(d.room)) this.state.doorCodes.set(d.room, d);
    if (this.state.doorCodes.size) this.store.saveDoorCodes(this.state.doorCodes.values());
    if (resumed) {
      this.restoredReplies = replied;
      if (!this.state.repairJobs.length && repairs.length) this.state.repairJobs.push(...repairs);
      this.log.info(`Resuming today's run: ${replied.size} replies and ${repairs.length} repair jobs restored from data/runtime-state.json`);
    }
  }

  async syncRooms(): Promise<void> {
    const res = await this.api.get('/rooms', 2);
    if (!res.ok) return;
    const s = this.state;
    const now = this.now();
    for (const raw of asArray(res.data, 'rooms', 'items', 'data', 'results')) {
      const r = normalizeRoom(raw);
      if (!r) continue;
      const pend = s.pendingCleaning.get(r.id);
      if (pend !== undefined) {
        if (!r.cleanerInside && !r.clean && Date.now() - pend < 15000) r.cleanerInside = true;
        else s.pendingCleaning.delete(r.id);
      }
      const prev = s.rooms.get(r.id);
      if (prev && !prev.clean && r.clean && !s.lastCleanedAt.has(r.id)) s.lastCleanedAt.set(r.id, now);
      if (!r.clean && !r.occupiedBy && !s.dirtySince.has(r.id)) s.dirtySince.set(r.id, now);
      if (r.clean) s.dirtySince.delete(r.id);
      if (r.occupiedBy) {
        const b = s.bookingByOccupant(r.occupiedBy);
        if (b && s.isStayingGuest(b)) {
          b.room = r.id;
          if (b.arrivedAt !== null && b.checkedInAt === null) b.checkedInAt = now;
        }
      }
      if (prev) Object.assign(prev, r);
      else s.rooms.set(r.id, r);
    }
    this.locks.sync();
    s.roomsSyncedAtReal = Date.now();
    s.roomsSyncedHotel = now;
  }

  /**
   * Fetches a booking we only know by its number (its "created" event went missing): first the
   * single booking, then the booking report. Until it is found the allocator gives the guest the
   * largest free room, so any booking type fits.
   */
  async lookupBooking(b: Booking): Promise<void> {
    const s = this.state;
    if (b.detailsKnown || s.onCooldown(`lookup:${b.id}`)) return;
    s.setCooldown(`lookup:${b.id}`, 15000);
    // Not every hotel system can look up a single booking; after one "no such address" only the report is used.
    const one = this.noSingleBooking ? null : await this.api.get(`/bookings/${encodeURIComponent(String(b.apiId))}`, 0);
    if (one?.status === 404) this.noSingleBooking = true;
    if (one?.ok && one.data && typeof one.data === 'object') {
      const o = one.data as Record<string, any>;
      const raw = o.booking ?? o.data ?? o;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) applyBookingFields(b, extractBookingFields(raw, this.clock.date), this.now(), 'event');
    }
    if (b.detailsKnown === false) await this.syncBookings(0);
    if (b.detailsKnown) {
      this.act('info', `Found the missing booking details for ${who(b)}: ${b.roomType}${b.comment ? `, comment "${b.comment}"` : ''}`);
      if (b.comment) this.comments.analyze(b);
    } else if (!s.onCooldown(`lookupwarn:${b.id}`)) {
      s.setCooldown(`lookupwarn:${b.id}`, 60000);
      this.act('warn', `The hotel system has no details for booking ${b.id} yet - if the guest arrives first they get the largest free room, so any booking fits`);
    }
  }

  /** Reads the whole booking report, all pages. Calls that overlap share one read. */
  syncBookings(priority: Priority = 2): Promise<void> {
    this.bookingsRead ??= this.readBookings(priority).finally(() => (this.bookingsRead = null));
    return this.bookingsRead;
  }

  private async readBookings(priority: Priority): Promise<void> {
    const id = (raw: any) => {
      const v = bookingIdOf(raw);
      return v === null ? null : String(v);
    };
    const report = await readAllPages((p) => this.api.get(p, priority), '/bookings', ['bookings', 'items', 'data', 'results'], id, this.bookingPages);
    if (!report.ok) return;
    const meta = report.meta;
    const size = `${report.rows.length} bookings on ${report.pages} page${report.pages === 1 ? '' : 's'}`;
    if (size !== this.lastReportSize) {
      this.lastReportSize = size;
      this.log.info(`Booking report: ${size}`, { pagedBy: this.bookingPages.style, fields: meta });
    }
    if (!report.complete) this.log.debug('The booking report has more pages than could be read this time - it will be read again');
    const reportTime = parseClock(meta.refreshed_at ?? meta.generated_at ?? meta.as_of ?? meta.updated_at ?? meta.report_time ?? null);
    const s = this.state;
    s.bookingsReportTime = reportTime ?? Math.floor(this.now() / 60) * 60;
    for (const raw of report.rows) {
      const apiId = bookingIdOf(raw)!;
      const b = s.ensureBooking(String(apiId), apiId);
      const beforeComment = b.comment;
      applyBookingFields(b, extractBookingFields(raw, this.clock.date), s.bookingsReportTime, 'report');
      if (!s.catchingUp && (b.comment !== beforeComment || (b.comment && b.commentReqSource === 'none'))) this.comments.analyze(b);
    }
  }

  private async checkStatus(): Promise<void> {
    const res = await this.api.get('/status', 2);
    if (!res.ok) return;
    const st = parseStatus(res.data);
    this.statusText = st.text;
    if (st.finished) this.state.dayFinished = true;
  }

  // ---------------------------------------------------------------- planning

  private async plannerTick(): Promise<void> {
    const s = this.state;
    if (s.catchingUp) return;
    const now = this.now();
    this.checkLostGuests(now);
    this.notices.tick(now);
    this.qa.tick(now);
    if (this.cfg.autopilot && !s.paused) {
      await this.allocator.tick(now);
      await this.housekeeping.tick(this.now());
      await this.maintenance.tick(this.now());
    }
    this.notices.tick(this.now());
    this.emit();
  }

  private checkLostGuests(now: number): void {
    for (const b of this.state.bookings.values()) {
      if (!this.state.isWaiting(b)) continue;
      if (now - (b.arrivedAt ?? now) > 35) {
        b.lostAt = now;
        const arrived = b.arrivedAt ?? now;
        if (this.startedAt !== null && arrived + 35 <= this.startedAt) {
          // Happened before this program was running - report it as history, not as a new failure.
          this.act('warn', `Before the autopilot started: ${who(b)} arrived at ${formatClock(arrived)}, got no room and left`);
          continue;
        }
        this.act('error', `${who(b)} waited more than 30 minutes without a room and left`);
        this.state.alert(now, `${who(b)} left without a room`, 'critical');
      }
    }
  }

  // ---------------------------------------------------------------- lifecycle

  async run(): Promise<void> {
    this.running = true;
    while (this.running) {
      this.phase = 'waiting';
      if (!(await this.waitForDay())) break;
      this.dayNumber++;
      this.phase = 'catching_up';
      await this.catchUp();
      this.phase = 'running';
      this.act('info', `Autopilot running - AI: ${this.ai.description}`);
      await this.runDay();
      if (!this.running) break;
      this.phase = 'finished';
      await this.finishDay();
      if (this.opts.exitAfterDay) break;
      if (!(await this.waitForNextDay())) break;
      this.resetForNewDay();
    }
    this.phase = 'stopped';
    this.emit();
  }

  stop(): void {
    this.running = false;
    this.dayActive = false;
  }

  private async waitForDay(): Promise<boolean> {
    let announced = false;
    while (this.running) {
      const res = await this.api.get('/status', 1);
      if (res.ok) {
        const st = parseStatus(res.data);
        this.statusText = st.text;
        if (!st.finished) return true;
        if (!announced) {
          this.log.info('The hotel day is not running. Start a day on the task page - the autopilot will pick it up by itself.');
          announced = true;
        }
      } else {
        const msg = `Cannot start yet - ${res.error}. Trying again every few seconds.`;
        if (msg !== this.lastStatusError) {
          this.log.warn(msg);
          this.lastStatusError = msg;
        }
      }
      this.emit();
      await sleep(2500);
    }
    return false;
  }

  private async waitForNextDay(): Promise<boolean> {
    this.log.info('Waiting for the next day to start (start a practice day or the final run on the task page). Press Ctrl+C to quit.');
    while (this.running) {
      await sleep(3000);
      const res = await this.api.get('/status', 1);
      if (!res.ok) continue;
      if (!parseStatus(res.data).finished || this.newDaySignal) return true;
    }
    return false;
  }

  /** Highest event sequence number the hotel system has sent (to notice lost events). */
  private lastRawSeq: number | null = null;

  /** How the booking report is paged, learned on the first read. */
  private bookingPages: PageMemory = { style: null, quietUntil: 0 };
  private bookingsRead: Promise<void> | null = null;
  private lastReportSize = '';
  private noSingleBooking = false;

  /** Hotel time when this program finished reading the day so far. */
  private startedAt: number | null = null;

  private async catchUp(): Promise<void> {
    const s = this.state;
    s.catchingUp = true;
    this.log.info('Reading what has happened today so far…');
    await this.syncBookings();
    const n = await this.pollEvents(true);
    await this.syncRooms();
    s.catchingUp = false;
    this.startedAt = this.now();
    if (this.restoredReplies) {
      for (const m of s.messages.values()) {
        if (this.restoredReplies.has(m.id)) {
          m.status = 'replied';
          m.repliedAt = m.receivedAt;
          m.reply = '(answered before the restart)';
        }
      }
    }
    this.log.info(`Caught up: ${n} events, ${s.rooms.size} rooms, ${s.bookings.size} bookings. Hotel time ${formatClock(this.now())}.`);
    for (const b of s.bookings.values()) this.comments.analyze(b);
    for (const m of s.messages.values()) if (m.status === 'new') this.messages.enqueue(m);
    for (const notice of s.notices) if (!notice.plan) void this.notices.interpret(notice);
  }

  private async runDay(): Promise<void> {
    this.dayActive = true;
    this.newDaySignal = false;
    const loop = async (name: string, fn: () => Promise<unknown>, every: () => number) => {
      let lastProblem = '';
      while (this.dayActive && this.running) {
        const t = Date.now();
        try {
          await fn();
        } catch (e) {
          const err = e as Error;
          const text = `Something went wrong while ${name}: ${err.message}. The autopilot keeps running; the technical details are in the log file.`;
          if (text !== lastProblem) this.log.error(text, { stack: err.stack });
          lastProblem = text;
        }
        if (this.state.dayFinished || this.newDaySignal) {
          this.dayActive = false;
          break;
        }
        await sleep(Math.max(40, every() - (Date.now() - t)));
      }
    };
    await Promise.all([
      loop('reading new events', () => this.pollEvents(false), () => this.cfg.pollEventsMs),
      loop('reading the room list', () => this.syncRooms(), () => this.cfg.pollRoomsMs),
      loop('reading the booking report', () => this.syncBookings(), () => this.cfg.pollBookingsMs),
      loop('checking the day status', () => this.checkStatus(), () => (this.now() >= DAY_END - 20 ? Math.min(2000, this.cfg.pollStatusMs) : this.cfg.pollStatusMs)),
      loop('planning rooms, cleaning and repairs', () => this.plannerTick(), () => this.cfg.plannerMs),
    ]);
  }

  async finishDay(): Promise<void> {
    await this.pollEvents(false).catch(() => 0);
    this.store.flush();
    try {
      const { file, report } = writeReport(this);
      this.lastReportPath = file;
      this.lastReport = report;
      this.log.info(`Day finished. Report saved to ${file}`);
      for (const line of report.headline) this.log.info(`  ${line}`);
    } catch (e) {
      this.log.error(`Could not write the day report: ${(e as Error).message}`);
    }
    this.emit();
  }

  private resetForNewDay(): void {
    this.state = new HotelState(this.cfg.cleaners, this.cfg.repairStaff);
    this.clock.reset();
    this.store.reset();
    this.restoredReplies = null;
    this.newDaySignal = false;
    this.createServices();
    this.log.info('A new day has started - fresh state.');
    this.emit();
  }
}
