import {
  type BookingFields,
  bookingIdOf,
  canonicalRoom,
  extractBookingFields,
  type HotelEvent,
  isBookingFieldKey,
} from '../api/normalize.js';
import { formatClock } from '../domain/time.js';
import type { Booking, BookingStatus, GuestMessage } from '../domain/types.js';
import type { Engine } from './engine.js';
import type { Notice } from './state.js';

export const who = (b: Booking | undefined | null): string => (b ? `${b.guest || 'Guest'} (${b.id})` : 'unknown guest');

const STATUS_RANK: Record<BookingStatus, number> = { expected: 0, staying: 1, departed: 2, gone: 2, cancelled: 2 };

/**
 * Applies booking fields. Events and our own actions are fresher than the hourly booking report,
 * so the report never overwrites a field that an event has set, and never moves a status backwards.
 */
export function applyBookingFields(b: Booking, fields: BookingFields, at: number, source: 'event' | 'report'): string[] {
  const changed: string[] = [];
  if (fields.roomType) b.detailsKnown = true;
  for (const [k, v] of Object.entries(fields) as [keyof BookingFields, unknown][]) {
    if (source === 'report') {
      if (b.fieldUpdatedAt[k] !== undefined) continue;
      if (k === 'status' && STATUS_RANK[v as BookingStatus] < STATUS_RANK[b.status]) continue;
    } else {
      b.fieldUpdatedAt[k] = at;
    }
    if ((b as unknown as Record<string, unknown>)[k] !== v) {
      (b as unknown as Record<string, unknown>)[k] = v;
      changed.push(k);
    }
  }
  return changed;
}

/** booking.changed can describe "what changed" in several shapes; flatten them to API field names. */
export function extractChanges(d: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  const unwrap = (v: any) =>
    v && typeof v === 'object' && !Array.isArray(v) && ['to', 'new', 'after', 'value', 'new_value', 'current'].some((k) => k in v)
      ? (v.to ?? v.new ?? v.after ?? v.new_value ?? v.current ?? v.value)
      : v;
  const take = (k: string, v: any) => {
    out[k] = unwrap(v);
  };
  const c = d.changes ?? d.changed ?? d.what_changed ?? d.fields ?? d.diff ?? d.update ?? d.updates;
  if (Array.isArray(c)) {
    for (const item of c) {
      if (typeof item === 'string') {
        if (item in d) take(item, d[item]);
      } else if (item && typeof item === 'object') {
        const field = item.field ?? item.name ?? item.key;
        if (field) take(String(field), item.to ?? item.new ?? item.after ?? item.new_value ?? item.value);
        else for (const [k, v] of Object.entries(item)) take(k, v);
      }
    }
  } else if (c && typeof c === 'object') {
    for (const [k, v] of Object.entries(c)) take(k, v);
  }
  if (d.field) take(String(d.field), d.to ?? d.new ?? d.new_value ?? d.value ?? d.after);
  for (const [k, v] of Object.entries(d)) if (isBookingFieldKey(k) && !(k in out)) take(k, v);
  return out;
}

function bookingFrom(engine: Engine, d: Record<string, any>): Booking | undefined {
  const apiId = bookingIdOf(d);
  if (apiId === null) return undefined;
  const b = engine.state.ensureBooking(String(apiId), apiId);
  // The old system sometimes loses a "booking created" event. Ask for the details straight away.
  if (b.detailsKnown === false && !engine.state.catchingUp) void engine.lookupBooking(b);
  return b;
}

export function applyEvent(engine: Engine, e: HotelEvent, replay: boolean): void {
  const { state } = engine;
  const at = e.at ?? engine.now();
  const d = e.data ?? {};
  const say = (kind: Parameters<Engine['act']>[0], text: string) => engine.act(kind, text, { quiet: replay, at });

  switch (e.type) {
    case 'booking.created': {
      const raw = d.booking && typeof d.booking === 'object' ? d.booking : d;
      const apiId = bookingIdOf(raw) ?? bookingIdOf(d);
      if (apiId === null) return;
      const b = state.ensureBooking(String(apiId), apiId);
      const fields = extractBookingFields(raw, engine.clock.date);
      // If its cancellation was already seen, a "created" event must not bring the booking back.
      if (b.status === 'cancelled') delete fields.status;
      applyBookingFields(b, fields, at, 'event');
      b.createdAt ??= at;
      say(
        'info',
        `New booking ${who(b)}: ${b.roomType}${b.stepFree ? ', step-free' : ''}${b.children ? `, ${b.children} children` : ''}${
          b.arrivalTime !== null ? `, arrives ${formatClock(b.arrivalTime)}` : ''
        }${b.comment ? `, comment "${b.comment}"` : ''}`,
      );
      if (!replay) engine.comments.analyze(b);
      break;
    }
    case 'booking.changed': {
      const b = bookingFrom(engine, d);
      if (!b) return;
      const changes = extractChanges(d);
      const fields = extractBookingFields(changes, engine.clock.date);
      if (b.status === 'cancelled' && fields.status && fields.status !== 'cancelled') delete fields.status;
      const changed = applyBookingFields(b, fields, at, 'event');
      if (!changed.length) return;
      say('info', `Booking ${who(b)} changed: ${changed.map((k) => `${k}=${JSON.stringify((b as any)[k])}`).join(', ')}`);
      if (changed.includes('comment') && !replay) engine.comments.analyze(b);
      if (['roomType', 'stepFree', 'children', 'comment'].some((k) => changed.includes(k)) && state.roomOfGuest(b)) {
        engine.allocator.requestRecheck(b, `booking changed (${changed.join(', ')})`);
      }
      break;
    }
    case 'booking.cancelled': {
      const b = bookingFrom(engine, d);
      if (!b) return;
      b.status = 'cancelled';
      b.fieldUpdatedAt.status = at;
      say('info', `Booking ${who(b)} cancelled${b.room ? ` - room ${b.room} released` : ''}`);
      break;
    }
    case 'guest.arrived': {
      const b = bookingFrom(engine, d);
      if (!b) return;
      b.arrivedAt = at;
      if (b.status === 'expected') {
        b.status = 'staying';
        b.fieldUpdatedAt.status = at;
      }
      const held = b.room ? state.rooms.get(b.room) : undefined;
      const mine = held && (!held.occupiedBy || state.bookingByOccupant(held.occupiedBy) === b);
      const ready = !!held && !!mine && held.clean && !held.cleanerInside;
      if (ready) b.checkedInAt ??= at;
      say('assign', `${who(b)} arrived${held ? (ready ? ` - room ${held.id} was ready, checked in` : ` - room ${held.id} is NOT ready, finding another`) : ' - needs a room now'}`);
      break;
    }
    case 'guest.checked_out': {
      const b = bookingFrom(engine, d);
      const roomId = canonicalRoom(d.room) ?? b?.room ?? null;
      if (b) {
        b.status = 'departed';
        b.departedAt = at;
        b.fieldUpdatedAt.status = at;
      }
      if (roomId) {
        const r = state.rooms.get(roomId);
        if (r && (!r.occupiedBy || state.bookingByOccupant(r.occupiedBy) === b)) {
          r.occupiedBy = null;
          r.clean = false;
        }
        if (!state.dirtySince.has(roomId)) state.dirtySince.set(roomId, at);
      }
      say('clean', `${who(b)} checked out of ${roomId ?? '?'} - room needs cleaning within 4h`);
      break;
    }
    case 'message.received': {
      const mid = d.message_id ?? d.id;
      if (mid === undefined || mid === null) return;
      const id = String(mid);
      if (state.messages.has(id)) return;
      const bid = bookingIdOf({ booking_id: d.booking_id ?? d.booking ?? null });
      const msg: GuestMessage = {
        id,
        apiId: mid,
        bookingId: bid === null ? null : String(bid),
        text: String(d.text ?? d.message ?? d.body ?? ''),
        receivedAt: at,
        status: 'new',
        triage: null,
        reply: null,
        repliedAt: null,
        attempts: 0,
        error: null,
        deadline: at + 120,
        fromReplay: replay,
      };
      state.messages.set(id, msg);
      const b = msg.bookingId ? state.bookings.get(msg.bookingId) : undefined;
      say('reply', `Message from ${who(b)}: "${msg.text}"`);
      if (!replay) engine.messages.enqueue(msg);
      break;
    }
    case 'cleaning.finished': {
      const roomId = canonicalRoom(d.room);
      if (!roomId) return;
      const r = state.rooms.get(roomId);
      if (r) {
        r.clean = true;
        r.cleanerInside = false;
      }
      state.pendingCleaning.delete(roomId);
      state.dirtySince.delete(roomId);
      state.lastCleanedAt.set(roomId, at);
      const rec = [...state.cleanings].reverse().find((c) => c.room === roomId && c.finishedAt === null);
      if (rec) rec.finishedAt = at;
      const fc = state.forceClean.get(roomId);
      if (fc && (!rec || rec.startedAt >= fc.since)) state.forceClean.delete(roomId);
      say('clean', `Room ${roomId} is clean`);
      if (!replay) engine.qa.onWorkFinished('cleaning', roomId, at);
      break;
    }
    case 'repair.finished': {
      const roomId = canonicalRoom(d.room);
      if (!roomId) return;
      const dispatched = state.repairJobs.filter((j) => j.room === roomId && j.status === 'dispatched');
      for (const j of dispatched) {
        j.status = 'done';
        j.finishedAt = at;
      }
      const since = Math.max(...dispatched.map((j) => j.dispatchedAt ?? 0), 0);
      for (const j of state.repairJobs) if (j.room === roomId && j.status === 'queued' && j.createdAt <= since) {
        j.status = 'done';
        j.finishedAt = at;
      }
      say('repair', `Repair finished in room ${roomId}`);
      if (!replay) engine.qa.onWorkFinished('repair', roomId, at);
      engine.store.saveRepairs(state.repairJobs);
      break;
    }
    case 'notice': {
      const text = String(d.text ?? d.message ?? d.notice ?? JSON.stringify(d));
      const n: Notice = {
        id: e.id,
        text,
        receivedAt: at,
        deadline: null,
        status: 'interpreting',
        plan: null,
        planSource: null,
        steps: [],
        summary: '',
        history: [],
        completedAt: null,
      };
      state.notices.push(n);
      say('notice', `NOTICE: ${text}`);
      state.alert(at, `Notice: ${text}`, 'critical');
      if (!replay) void engine.notices.interpret(n);
      break;
    }
    default: {
      if (/left|gave_?up|no_?show|walked|abandon/.test(e.type)) {
        const b = bookingFrom(engine, d);
        if (b) {
          b.status = 'gone';
          b.lostAt = at;
          say('warn', `${who(b)} left (${e.type})`);
        }
        return;
      }
      engine.log.debug(`Unhandled event type ${e.type}`, e);
    }
  }
}
