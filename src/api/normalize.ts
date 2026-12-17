import { parseDateTime } from '../domain/time.js';
import { type Booking, type BookingStatus, type Room, type RoomType, typeFromRoomNumber } from '../domain/types.js';

/**
 * The hotel system is old and its answers are not documented in detail, so everything that
 * comes back is normalised here. Unknown shapes degrade gracefully instead of crashing.
 */

export function asArray(data: unknown, ...keys: string[]): any[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>;
    for (const k of keys) if (Array.isArray(o[k])) return o[k] as any[];
    for (const [k, v] of Object.entries(o)) if (Array.isArray(v) && k !== 'topics') return v as any[];
  }
  return [];
}

export function idString(v: unknown): string | null {
  if (v === null || v === undefined || v === '' || v === false) return null;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return idString(o.booking_id ?? o.id ?? o.guest ?? o.name ?? null);
  }
  return String(v).trim() || null;
}

export function toBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    return ['true', 'yes', 'y', '1', 'clean', 'inside', 'on'].includes(s);
  }
  return false;
}

export function normType(v: unknown): RoomType | null {
  if (typeof v !== 'string') return null;
  const s = v.toLowerCase();
  if (s.includes('fam')) return 'family';
  if (s.includes('doub') || s.includes('twin')) return 'double';
  if (s.includes('sing')) return 'single';
  return null;
}

/** "Room 304", 304, "304" → "304". */
export function canonicalRoom(v: unknown): string | null {
  if (v === null || v === undefined || v === '' || v === false) return null;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return canonicalRoom(o.room ?? o.number ?? o.id ?? null);
  }
  const digits = String(v).match(/\d{3}/);
  return digits ? String(Number(digits[0])) : null;
}

export function normalizeRoom(raw: unknown): Room | null {
  if (raw === null || raw === undefined) return null;
  const o: Record<string, any> = typeof raw === 'object' ? (raw as Record<string, any>) : { room: raw };
  const apiId = o.room ?? o.number ?? o.room_number ?? o.id;
  const id = canonicalRoom(apiId);
  if (!id) return null;
  const n = Number(id);
  const floorRaw = Number(o.floor);
  return {
    id,
    apiId: typeof apiId === 'number' || typeof apiId === 'string' ? apiId : n,
    number: n,
    floor: o.floor !== undefined && o.floor !== null && Number.isFinite(floorRaw) ? floorRaw : Math.floor(n / 100),
    type: normType(o.type) ?? typeFromRoomNumber(n),
    occupiedBy: idString(o.occupied_by ?? o.guest ?? null),
    clean: o.clean === undefined ? (o.status ? !/dirty/i.test(String(o.status)) : true) : toBool(o.clean),
    cleanerInside: toBool(o.cleaner_inside),
  };
}

export function normStatus(v: unknown): BookingStatus {
  const s = String(v ?? '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!s) return 'expected';
  if (s.includes('cancel')) return 'cancelled';
  if (/(no_?show|without|walked|gone|lost|abandon|turned_away|gave_up|walk_?out)/.test(s)) return 'gone';
  if (/(due_?out|in_?house|checked_?in|check_?in_?done|arrived|staying|stay|occupied|in_?room|waiting)/.test(s)) return 'staying';
  if (/(checked_?out|check_?out|departed|left|complete|finished|closed)/.test(s)) return 'departed';
  return 'expected';
}

const BOOKING_FIELD_KEYS = [
  'guest',
  'guest_name',
  'name',
  'room_type',
  'children',
  'step_free',
  'nights',
  'status',
  'room',
  'comment',
  'arrival_time',
  'checkout_due',
] as const;

export type BookingFields = Partial<
  Pick<
    Booking,
    'guest' | 'roomType' | 'children' | 'stepFree' | 'nights' | 'status' | 'rawStatus' | 'room' | 'comment' | 'arrivalTime' | 'checkoutDue'
  >
>;

/** Only the fields that are present in `raw` (used for booking.changed partial updates). */
export function extractBookingFields(raw: Record<string, any>, today: string | null = null): BookingFields {
  const f: BookingFields = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(raw, k);
  if (has('guest') || has('guest_name') || has('name')) {
    const g = raw.guest ?? raw.guest_name ?? raw.name;
    f.guest = typeof g === 'object' && g !== null ? String(g.name ?? g.full_name ?? JSON.stringify(g)) : String(g ?? '');
  }
  if (has('room_type')) f.roomType = normType(raw.room_type) ?? undefined;
  if (has('children')) f.children = Array.isArray(raw.children) ? raw.children.length : Number(raw.children) || 0;
  if (has('step_free')) f.stepFree = toBool(raw.step_free);
  if (has('nights')) f.nights = Number(raw.nights) || 1;
  if (has('status')) {
    f.status = normStatus(raw.status);
    f.rawStatus = String(raw.status ?? '');
  }
  if (has('room')) f.room = canonicalRoom(raw.room);
  if (has('comment')) f.comment = raw.comment === null || raw.comment === undefined ? '' : String(raw.comment);
  if (has('arrival_time')) f.arrivalTime = parseDateTime(raw.arrival_time).minutes;
  if (has('checkout_due')) {
    const p = parseDateTime(raw.checkout_due);
    // A checkout on a later date is not today's problem.
    f.checkoutDue = p.date && today && p.date > today ? null : p.minutes;
  }
  for (const k of Object.keys(f) as (keyof BookingFields)[]) if (f[k] === undefined) delete f[k];
  return f;
}

export function bookingIdOf(raw: Record<string, any> | null | undefined): string | number | null {
  if (!raw) return null;
  const v = raw.booking_id ?? raw.id ?? raw.booking ?? null;
  if (v && typeof v === 'object') return bookingIdOf(v as Record<string, any>);
  return v === null || v === undefined || v === '' ? null : (v as string | number);
}

export function isBookingFieldKey(k: string): boolean {
  return (BOOKING_FIELD_KEYS as readonly string[]).includes(k);
}

export interface HotelEvent {
  id: string;
  seq: number | null;
  type: string;
  at: number | null;
  data: Record<string, any>;
}

export function normalizeEvent(raw: unknown): HotelEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, any>;
  const id = o.event_id ?? o.id;
  if (id === undefined || id === null) return null;
  const data = o.data ?? o.payload ?? {};
  const digits = String(id).match(/\d+/g);
  return {
    id: String(id),
    // "E12" -> 12, so events can be put back in order if the old system sends them shuffled.
    seq: Number.isFinite(Number(id)) ? Number(id) : digits ? Number(digits.join('')) : null,
    type: String(o.type ?? o.event ?? o.name ?? '').toLowerCase(),
    at: parseDateTime(o.occurred_at ?? o.time ?? o.hotel_time).minutes,
    data: typeof data === 'object' && data !== null ? data : { value: data },
  };
}

export function nextCursor(data: unknown, events: HotelEvent[], current: string | number): string | number {
  if (data && typeof data === 'object') {
    const o = data as Record<string, any>;
    const v = o.next ?? o.next_after ?? o.cursor ?? o.after ?? null;
    if (v !== null && v !== undefined && v !== '') return v;
  }
  const last = events[events.length - 1];
  if (last) return last.seq ?? last.id;
  return current;
}

/** Reads "is the day finished?" from /status, whatever shape it has. */
export function parseStatus(data: unknown): { finished: boolean; running: boolean; text: string } {
  if (!data || typeof data !== 'object') return { finished: false, running: false, text: String(data ?? '') };
  const o = data as Record<string, any>;
  const text = String(o.status ?? o.state ?? o.day_status ?? o.message ?? '');
  const finishedFlag = o.finished ?? o.day_finished ?? o.is_finished ?? o.done ?? o.ended ?? o.over;
  let finished = finishedFlag !== undefined ? toBool(finishedFlag) : /finish|ended|over|complete|closed/i.test(text);
  if (o.running !== undefined && toBool(o.running) && finishedFlag === undefined) finished = false;
  const notStarted = /not[\s_-]?started|no[\s_-]?day/i.test(text) || (o.started !== undefined && !toBool(o.started));
  const runningFlag = o.running !== undefined ? toBool(o.running) : !finished && !notStarted;
  return { finished, running: runningFlag && !finished, text };
}
