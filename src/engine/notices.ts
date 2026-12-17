import { canonicalRoom } from '../api/normalize.js';
import { type NoticeAction, type NoticePlan, NOTICE_SYSTEM, NoticePlanSchema } from '../ai/prompts.js';
import { DAY_END, formatClock, parseClock } from '../domain/time.js';
import { NO_REQUIREMENTS, type Requirements, type RoomType } from '../domain/types.js';
import type { Engine } from './engine.js';
import { who } from './events.js';
import type { HotelState, Notice, NoticeStep } from './state.js';

const WORD_NUM: Record<string, number> = { no: 0, zero: 0, none: 0, one: 1, two: 2, three: 3, four: 4, a: 1, an: 1 };

export function parseDeadline(text: string, now: number): number | null {
  const t = text.toLowerCase();
  // "by / before / no later than" name the deadline; "until" usually says how long something lasts,
  // so it is only used when nothing else is given.
  const m =
    t.match(/\b(?:by|before|no later than|not later than|deadline(?: is)?:?|at the latest|latest by)\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon|midday)/) ??
    t.match(/\bat\s+(\d{1,2}[:.]\d{2}\s*(?:am|pm|a\.m\.|p\.m\.)?|\d{1,2}\s*(?:am|pm)|noon|midday)/) ??
    t.match(/\b(?:until|till)\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|noon|midday)/);
  if (m) {
    if (/noon|midday/.test(m[1])) return 720;
    let v = parseClock(m[1].replace('.', ':'));
    if (v === null) {
      const h = Number(m[1].trim());
      if (Number.isFinite(h) && h >= 0 && h <= 23) v = h * 60;
    }
    if (v !== null && v < 6 * 60 && !/am|a\.m\./.test(m[1])) v += 12 * 60;
    if (v !== null) return v;
  }
  const w = t.match(/\bwithin\s+(\d+|an?|one|two|three|half an?)\s*(hours?|hrs?|minutes?|mins?)\b/);
  if (w) {
    const n = /half/.test(w[1]) ? 0.5 : (WORD_NUM[w[1]] ?? Number(w[1]));
    return now + (/^h/.test(w[2]) ? n * 60 : n);
  }
  const any = t.match(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/);
  if (any) return parseClock(any[0].replace('.', ':'));
  return null;
}

const FLOOR_WORDS: Record<string, number> = { first: 1, ground: 1, second: 2, third: 3, fourth: 4, top: 4, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4 };

/** Fallback reading of a notice when no AI is available (or the AI fails). */
export function noticePlanRules(text: string, now: number, state: HotelState): NoticePlan {
  const t = text.toLowerCase();
  const actions: NoticeAction[] = [];
  const rooms = [...new Set([...text.matchAll(/\b([1-4]0[1-5])\b/g)].map((m) => m[1]))];
  const floors = new Set<number>();
  for (const m of t.matchAll(/\b(?:floor|level)\s*([1-4])\b|\b(first|second|third|fourth|ground|top|1st|2nd|3rd|4th)\s+(?:floor|level)\b/g)) {
    const f = m[1] ? Number(m[1]) : FLOOR_WORDS[m[2]];
    if (f) floors.add(f);
  }
  const untilM = text.match(/\buntil\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)/i);
  let until = untilM ? formatClock(parseClock(untilM[1].replace('.', ':'))) : null;
  // "... at 17:04 and stay that way for one hour" -> closed until 18:04
  const dur = t.match(/\bfor\s+(an?|one|two|three|four|half an?|\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?)\b/);
  if (!until && dur) {
    const n = /half/.test(dur[1]) ? 0.5 : (WORD_NUM[dur[1]] ?? Number(dur[1]));
    const from = parseDeadline(text, now);
    if (from !== null && Number.isFinite(n)) until = formatClock(from + (/^h/.test(dur[2]) ? n * 60 : n));
  }
  const sentences = text.split(/(?<=[.!?])\s+/);
  const reason = sentences[0].slice(0, 200);
  const sentenceWith = (rs: string[]) => (sentences.find((x) => rs.some((r) => x.includes(r))) ?? reason).slice(0, 200);
  const hazard =
    /(leak|flood|burst|water damage|no (hot )?water|power (cut|out|failure)|no power|no electricity|outage|fire|smoke|gas|unsafe|danger|closed|close |out of (order|service|use)|cannot be used|can'?t be used|unusable|not (be )?usable|not available|unavailable|evacuat|must be (empty|vacated|cleared)|vacate|pest|bed ?bugs|mould|mold|asbestos|inspection|inspector|maintenance work|renovation|painting|blocked)/.test(
      t,
    );
  const moveOut =
    /(move|relocate|evacuat|vacate|empty|clear (the|all|them)|get .{0,20} out|transfer|leak|flood|burst|fire|smoke|gas|unsafe|danger|no power|no electricity|pest|bed ?bugs)/.test(t);
  const noEntry = /(do not enter|don'?t enter|no one (may|can|should) enter|keep (everyone|staff|cleaners) out|sealed|no access|must not enter|nobody (may|can) enter|off limits)/.test(t);
  const closing = (rooms.length > 0 || floors.size > 0) && hazard;
  if (closing) {
    // Named rooms win over a floor mentioned as context ("floor 2: rooms 203-205").
    actions.push({ type: 'close_rooms', rooms, floors: rooms.length ? [] : [...floors], move_guests_out: moveOut, allow_cleaning: !noEntry, until, reason: sentenceWith(rooms) });
    // "empty and clean" / "ready": moving guests out leaves rooms dirty, so clean them for the deadline too.
    if (!noEntry && /\b(clean|ready|prepared|spotless)\b/.test(t)) {
      actions.push({ type: 'clean_rooms', rooms, floors: rooms.length ? [] : [...floors], reason: sentenceWith(rooms) });
    }
  }
  if (/cleaner/.test(t) && /(sick|ill\b|went home|gone home|left|unavailable|off\b|absent|only (one|1)|one cleaner|1 cleaner|short)/.test(t)) {
    // "only one cleaner" / "down to 1 cleaner" say the new number; "one of our two cleaners is sick" means one fewer.
    const m =
      t.match(/\b(?:only|just|down to|left with|now have|now only have|there is|there are)\s+(no|zero|one|two|three|a single|1|2|3)\s+cleaners?\b/) ??
      t.match(/\b(no|zero|one|two|three|1|2|3)\s+cleaners?\s+(?:left|available|on duty|working|today|from now)/);
    const word = m ? m[1].replace('a single', 'one') : null;
    const count = word !== null ? (WORD_NUM[word] ?? Number(word)) : Math.max(0, state.cleanersTotal - 1);
    actions.push({ type: 'set_cleaners', count });
  } else if (/(extra|additional|another|third|agency) cleaner/.test(t)) {
    actions.push({ type: 'set_cleaners', count: state.cleanersTotal + 1 });
  }
  const repairAway =
    /(repair (person|man|woman|staff|team)|maintenance (person|man|staff|team)|technician|handyman|engineer)/.test(t) &&
    /(sick|ill\b|unavailable|away|off\b|busy|not available|can'?t come|absent|left|elsewhere|called (away|out|to)|another (hotel|site|job|building|property)|not (here|in|on site)|on leave|gone|emergency)/.test(t);
  if (repairAway) {
    const backM = text.match(/\b(?:until|till|back (?:at|by)|returns? (?:at|by))\s+(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?)/i);
    actions.push({ type: 'set_repair_staff', count: 0, until: backM ? formatClock(parseClock(backM[1].replace('.', ':'))) : until });
  }
  if (!closing && rooms.length && /(clean|re-?clean|deep clean|housekeep|sanitis|sanitiz|disinfect)/.test(t)) {
    actions.push({ type: 'clean_rooms', rooms, reason: sentenceWith(rooms) });
  }
  if (!closing && rooms.length && /(repair(ed)?\b(?! (person|man|woman|staff|team))|fix|broken|faulty|stopped working|not working|out of order|check the|inspect)/.test(t)) {
    actions.push({ type: 'repair_rooms', rooms, reason: sentenceWith(rooms) });
  }
  if (rooms.length && /(vip|reserve|keep .{0,30}(free|empty|available)|hold .{0,30}for|group arriv|block booking|set aside)/.test(t)) {
    actions.push({ type: 'reserve_rooms', rooms, reason: sentenceWith(rooms) });
  }
  if (!actions.length) actions.push({ type: 'operator_task', description: text });
  const deadline = parseDeadline(text, now);
  return {
    summary: `Rules reading: ${actions.map((a) => a.type).join(', ')}`,
    deadline: deadline !== null ? formatClock(deadline) : null,
    actions,
    confidence: 0.4,
  };
}

/**
 * The mid-day notice: read it (AI, rules fallback), turn it into concrete steps the autopilot
 * runs (close rooms, move guests, change staff numbers, extra cleaning or repairs, keep rooms
 * free), then track every step against the deadline. Anything the software cannot do becomes
 * a manual task on the dashboard. The operator can re-plan with an instruction in plain words.
 */
export class NoticeService {
  private warnedDeadline = new Set<string>();

  constructor(private readonly engine: Engine) {}

  async interpret(n: Notice, instruction?: string): Promise<void> {
    const eng = this.engine;
    const now = eng.now();
    n.status = 'interpreting';
    n.deadline ??= parseDeadline(n.text, now);
    let plan: NoticePlan | null = null;
    let source: Notice['planSource'] = 'rules';
    if (eng.ai.available) {
      try {
        plan = await eng.ai.json({
          label: 'notice',
          system: NOTICE_SYSTEM,
          user: this.describe(n, now, instruction),
          schema: NoticePlanSchema,
          maxTokens: 1500,
          timeoutMs: Math.max(20000, eng.cfg.ai.timeoutMs),
        });
        source = instruction ? 'operator' : 'ai';
        if (!plan.actions.length) plan = null;
      } catch (e) {
        eng.log.warn(`The AI could not read the notice (${(e as Error).message}) - the built-in rules made the plan; check it on the dashboard`);
      }
    }
    if (!plan) {
      plan = noticePlanRules(instruction ? `${instruction}\n${n.text}` : n.text, now, eng.state);
      source = instruction ? 'operator' : 'rules';
    }
    n.plan = plan;
    n.planSource = source;
    n.summary = plan.summary;
    const dl = parseClock(plan.deadline ?? null);
    if (dl !== null) n.deadline = dl;
    if (instruction) n.history.push(`Operator: ${instruction}`);
    const added = this.apply(n, plan, eng.now());
    n.status = n.steps.some((s) => s.status === 'manual') ? 'needs_operator' : 'active';
    eng.act('notice', `Plan (${source}): ${plan.summary || 'see steps'} - deadline ${formatClock(n.deadline)}`);
    for (const s of added) eng.act('notice', `  • ${s.label}${s.status === 'manual' ? ' (needs a person)' : ''}`);
    this.tick(eng.now());
  }

  private describe(n: Notice, now: number, instruction?: string): string {
    const s = this.engine.state;
    const lines: string[] = [];
    lines.push(`Hotel time now: ${formatClock(now)}. Notice received at ${formatClock(n.receivedAt)}.`);
    lines.push(`NOTICE: """${n.text}"""`);
    if (instruction) lines.push(`Instruction from the duty manager (follow it): """${instruction}"""`);
    lines.push('', 'Rooms now (room type floor: state):');
    for (const r of [...s.rooms.values()].sort((a, b) => a.number - b.number)) {
      const occ = r.occupiedBy ? s.bookingByOccupant(r.occupiedBy) : undefined;
      const held = s.heldBy(r.id);
      const state = r.occupiedBy
        ? `guest ${occ ? who(occ) : r.occupiedBy}${occ?.stepFree ? ' step-free' : ''}${occ?.checkoutDue != null ? ` leaves ${formatClock(occ.checkoutDue)}` : ''}`
        : r.cleanerInside
          ? 'cleaner inside'
          : r.clean
            ? held
              ? `free, clean, held for ${who(held)}`
              : 'free, clean'
            : 'free, dirty';
      const blk = s.blocks.get(r.id);
      lines.push(`${r.id} ${r.type} f${r.floor}: ${state}${blk ? ` [closed: ${blk.reason}]` : ''}`);
    }
    const expected = [...s.bookings.values()].filter((b) => b.status === 'expected' && b.arrivedAt === null);
    if (expected.length) {
      lines.push('', 'Guests still expected today:');
      for (const b of expected) {
        lines.push(`${who(b)}: ${b.roomType}${b.stepFree ? ', step-free' : ''}, arrives ${formatClock(b.arrivalTime)}${b.room ? `, holds ${b.room}` : ''}`);
      }
    }
    lines.push('', `Staff: ${s.cleanersTotal} cleaners, ${s.repairStaff} repair person(s).`);
    return lines.join('\n');
  }

  private roomsOf(a: NoticeAction): string[] {
    const s = this.engine.state;
    const set = new Set<string>();
    for (const r of a.rooms ?? []) {
      const c = canonicalRoom(r);
      if (c && s.rooms.has(c)) set.add(c);
    }
    // A floor only counts when no rooms are named; "rooms 203-205 on floor 2" means those three.
    if (!set.size) for (const f of a.floors ?? []) for (const r of s.rooms.values()) if (r.floor === Number(f)) set.add(r.id);
    return [...set].sort();
  }

  private findBooking(ref: string | null | undefined) {
    if (!ref) return undefined;
    const s = this.engine.state;
    const q = ref.trim().toLowerCase();
    return s.bookings.get(ref) ?? [...s.bookings.values()].find((b) => String(b.apiId).toLowerCase() === q || (b.guest && b.guest.toLowerCase().includes(q)));
  }

  apply(n: Notice, plan: NoticePlan, now: number): NoticeStep[] {
    const eng = this.engine;
    const s = eng.state;
    const added: NoticeStep[] = [];
    const step = (kind: string, label: string, status: NoticeStep['status'], rooms: string[] = [], bookingId: string | null = null, detail = '') => {
      const st: NoticeStep = { id: `${n.id}-${n.steps.length + 1}`, kind, label, status, rooms, bookingId, detail };
      n.steps.push(st);
      added.push(st);
    };
    for (const a of plan.actions) {
      const type = a.type.toLowerCase().trim();
      const rooms = this.roomsOf(a);
      const reason = a.reason || n.summary || 'notice';
      switch (type) {
        case 'close_rooms': {
          if (!rooms.length) {
            step('operator_task', `Close rooms (could not tell which): ${a.reason ?? n.text}`, 'manual');
            break;
          }
          const until = parseClock(a.until ?? null);
          const evacuate = !!a.move_guests_out;
          for (const r of rooms) {
            s.blocks.set(r, { room: r, reason, noticeId: n.id, evacuate, allowCleaning: a.allow_cleaning ?? true, until, since: now });
          }
          step('close_rooms', `Close ${rooms.join(', ')}${evacuate ? ' and move guests out' : ' to new guests'}${until !== null ? ` until ${formatClock(until)}` : ''}`, 'pending', rooms, null, evacuate ? 'evacuate' : '');
          break;
        }
        case 'reopen_rooms':
          for (const r of rooms) {
            s.blocks.delete(r);
            s.reserved.delete(r);
          }
          step('reopen_rooms', `Reopen ${rooms.join(', ')}`, 'done', rooms);
          break;
        case 'set_cleaners': {
          const c = Math.max(0, Math.min(10, Math.round(Number(a.count ?? s.cleanersTotal))));
          s.cleanersTotal = c;
          step('set_cleaners', `Plan with ${c} cleaner${c === 1 ? '' : 's'}`, 'done');
          break;
        }
        case 'set_repair_staff': {
          const c = Math.max(0, Math.min(5, Math.round(Number(a.count ?? 0))));
          s.repairStaff = c;
          s.repairStaffUntil = parseClock(a.until ?? null);
          step('set_repair_staff', `Repair staff: ${c}${s.repairStaffUntil !== null ? ` until ${formatClock(s.repairStaffUntil)}` : ''}`, 'done');
          break;
        }
        case 'clean_rooms': {
          // "Clean again" means a fresh clean; otherwise a room that is already clean and empty is fine.
          const again = /\b(again|re-?clean|deep|disinfect|sanitis|sanitiz|thorough)/i.test(`${reason} ${n.text}`);
          const already: string[] = [];
          for (const r of rooms) {
            const room = s.rooms.get(r);
            if (!again && room && room.clean && !room.occupiedBy && !room.cleanerInside) already.push(r);
            else s.forceClean.set(r, { reason: `notice: ${reason}`, deadline: n.deadline, since: now });
          }
          step('clean_rooms', `Clean ${rooms.join(', ')} before ${formatClock(n.deadline)}`, rooms.length ? 'pending' : 'manual', rooms, null, already.length ? `clean at notice: ${already.join(',')}` : '');
          break;
        }
        case 'repair_rooms':
          for (const r of rooms) eng.maintenance.enqueue(r, `notice: ${reason}`, now, false, `notice ${n.id}`, n.deadline ?? undefined);
          step('repair_rooms', `Repair visit to ${rooms.join(', ')}`, rooms.length ? 'pending' : 'manual', rooms);
          break;
        case 'reserve_rooms':
          for (const r of rooms) s.reserved.set(r, { reason, noticeId: n.id, deadline: n.deadline });
          step('reserve_rooms', `Keep ${rooms.join(', ')} free and clean (${reason})`, rooms.length ? 'pending' : 'manual', rooms);
          break;
        case 'update_booking': {
          const b = this.findBooking(a.booking_id);
          if (!b) {
            step('operator_task', `Update booking ${a.booking_id ?? '?'} (not found)`, 'manual');
            break;
          }
          const req: Requirements = {
            ...NO_REQUIREMENTS,
            ...(b.messageReq ?? {}),
            stepFree: a.needs_step_free ?? b.messageReq?.stepFree ?? false,
            minType: (a.min_room_type as RoomType | null | undefined) ?? b.messageReq?.minType ?? null,
            allowedFloors: a.allowed_floors && a.allowed_floors.length ? a.allowed_floors : (b.messageReq?.allowedFloors ?? null),
            summary: `notice: ${reason}`,
          };
          req.affectsRoom = !!(req.stepFree || req.minType || req.allowedFloors);
          b.messageReq = req;
          const arr = parseClock(a.arrival_time ?? null);
          if (arr !== null) b.expectedArrivalOverride = arr;
          if (s.roomOfGuest(b)) eng.allocator.requestRecheck(b, `notice: ${reason}`);
          step('update_booking', `Update ${who(b)}: ${req.summary}`, 'done', [], b.id);
          break;
        }
        case 'move_guest': {
          const b = this.findBooking(a.booking_id);
          if (!b) {
            step('operator_task', `Move guest ${a.booking_id ?? '?'} (not found)`, 'manual');
            break;
          }
          // A room the AI suggests is only its guess, so the allocator picks; a room named in the
          // notice or by the duty manager is an order.
          const suggested = canonicalRoom(a.to_room ?? null);
          const to = suggested && `${n.text} ${n.history.join(' ')}`.includes(suggested) ? suggested : null;
          s.moveRequests.push({ bookingId: b.id, toRoom: to, fromRoom: s.roomOfGuest(b)?.id ?? null, reason: `notice: ${reason}`, deadline: n.deadline, done: false });
          step('move_guest', `Move ${who(b)}${to ? ` to ${to}` : ''}`, 'pending', to ? [to] : [], b.id);
          break;
        }
        default:
          step('operator_task', a.description || a.reason || `Unrecognised action: ${JSON.stringify(a)}`, 'manual');
      }
    }
    return added;
  }

  /** Re-checks every open step; a notice is done when all its steps are. */
  tick(now: number): void {
    const s = this.engine.state;
    for (const n of s.notices) {
      if (n.status === 'done' || n.status === 'interpreting') continue;
      for (const st of n.steps) {
        if (st.status !== 'pending') continue;
        if (this.stepDone(n, st)) {
          st.status = 'done';
          this.engine.act('notice', `✓ ${st.label}`);
        }
      }
      if (n.steps.length && n.steps.every((st) => st.status === 'done')) {
        n.status = 'done';
        n.completedAt = now;
        const ok = n.deadline === null || now <= n.deadline;
        this.engine.act('notice', `Notice handled at ${formatClock(now)}${n.deadline !== null ? ` (deadline ${formatClock(n.deadline)}${ok ? ' ✓' : ' - LATE'})` : ''}`);
      } else if (n.deadline !== null && now >= n.deadline - 20 && !this.warnedDeadline.has(n.id)) {
        this.warnedDeadline.add(n.id);
        const open = n.steps.filter((st) => st.status !== 'done').map((st) => st.label);
        s.alert(now, `Notice deadline ${formatClock(n.deadline)} is close - still open: ${open.join('; ')}`, 'critical');
        this.engine.act('warn', `Notice deadline ${formatClock(n.deadline)} is close - still open: ${open.join('; ')}`);
      }
    }
  }

  private stepDone(n: Notice, st: NoticeStep): boolean {
    const s = this.engine.state;
    switch (st.kind) {
      case 'close_rooms':
        return st.rooms.every((id) => {
          const r = s.rooms.get(id);
          if (!r) return true;
          if (st.detail === 'evacuate' && r.occupiedBy) return false;
          return !s.heldBy(id, undefined, st.detail === 'evacuate');
        });
      case 'clean_rooms':
        return st.rooms.every((id) => {
          const r = s.rooms.get(id);
          if (!r || !r.clean || r.occupiedBy || r.cleanerInside) return false;
          return (s.lastCleanedAt.get(id) ?? -1) >= n.receivedAt || st.detail.includes(id);
        });
      case 'repair_rooms':
        return st.rooms.every((id) => !s.repairJobs.some((j) => j.room === id && j.source === `notice ${n.id}` && j.status !== 'done'));
      case 'reserve_rooms':
        return st.rooms.every((id) => {
          const r = s.rooms.get(id);
          return !!r && r.clean && !r.occupiedBy && !r.cleanerInside;
        });
      case 'move_guest':
        return s.moveRequests.some((m) => m.bookingId === st.bookingId && m.done);
      default:
        return false;
    }
  }

  completeStep(noticeId: string, stepId: string): boolean {
    const n = this.engine.state.notices.find((x) => x.id === noticeId);
    const st = n?.steps.find((x) => x.id === stepId);
    if (!n || !st) return false;
    st.status = 'done';
    this.engine.act('manual', `Operator marked done: ${st.label}`);
    this.tick(this.engine.now());
    return true;
  }

  minutesLeft(n: Notice, now: number): number | null {
    return n.deadline === null ? null : Math.min(DAY_END, n.deadline) - now;
  }
}
