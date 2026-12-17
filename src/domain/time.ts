/**
 * Hotel time helpers. Internally every time is "minutes since midnight of the hotel day"
 * (06:00 = 360, 22:00 = 1320). The API format is not fixed, so parsing is forgiving:
 * "14:30", "2:30 pm", "2026-12-17T14:30:00", 870, {hour: 14, minute: 30} all work.
 */

export const DAY_START = 6 * 60;
export const DAY_END = 22 * 60;

export interface ParsedDateTime {
  date: string | null;
  minutes: number | null;
}

export function parseDateTime(value: unknown): ParsedDateTime {
  if (value === null || value === undefined || value === '') return { date: null, minutes: null };
  if (typeof value === 'number') {
    return { date: null, minutes: Number.isFinite(value) && value >= 0 && value <= 48 * 60 ? value : null };
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (o.hour !== undefined) return { date: null, minutes: Number(o.hour) * 60 + Number(o.minute ?? 0) };
    if (o.time !== undefined) return parseDateTime(o.time);
    return { date: null, minutes: null };
  }
  const s = String(value).trim();
  const dateMatch = s.match(/(\d{4}-\d{2}-\d{2})/);
  const date = dateMatch ? dateMatch[1] : null;
  const rest = date ? s.slice(s.indexOf(date) + date.length) : s;
  const m = rest.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    let hours = Number(m[1]);
    const mins = Number(m[2]);
    const secs = m[3] ? Number(m[3]) : 0;
    const after = rest.slice((m.index ?? 0) + m[0].length);
    const ampm = after.match(/^\s*([ap])\.?m\.?\b/i);
    if (ampm) hours = (hours % 12) + (ampm[1].toLowerCase() === 'p' ? 12 : 0);
    return { date, minutes: hours * 60 + mins + secs / 60 };
  }
  const ampmOnly = rest.match(/\b(\d{1,2})\s*([ap])\.?m\.?\b/i);
  if (ampmOnly) {
    const hours = (Number(ampmOnly[1]) % 12) + (ampmOnly[2].toLowerCase() === 'p' ? 12 : 0);
    return { date, minutes: hours * 60 };
  }
  const n = Number(s);
  if (Number.isFinite(n)) return parseDateTime(n);
  return { date, minutes: null };
}

export function parseClock(value: unknown): number | null {
  return parseDateTime(value).minutes;
}

export function formatClock(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '--:--';
  const total = Math.floor(minutes);
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Tracks hotel time from the hotel_time field that every API answer carries, and estimates
 * how fast the hotel clock runs compared with the real clock (practice ~80x, final ~32x).
 */
export class HotelClock {
  private samples: { real: number; hotel: number }[] = [];
  date: string | null = null;
  onReset: (() => void) | null = null;

  observe(value: unknown, realMs = Date.now()): void {
    const p = parseDateTime(value);
    if (p.minutes === null) return;
    const last = this.samples[this.samples.length - 1];
    const dateChanged = p.date && this.date && p.date !== this.date;
    if (last && (p.minutes < last.hotel - 30 || (dateChanged && p.minutes < last.hotel))) {
      this.samples = [];
      if (this.onReset) this.onReset();
    }
    if (p.date) this.date = p.date;
    this.samples.push({ real: realMs, hotel: p.minutes });
    if (this.samples.length > 120) this.samples.shift();
  }

  get known(): boolean {
    return this.samples.length > 0;
  }

  /** Hotel minutes per real second. */
  get rate(): number {
    if (this.samples.length < 2) return 0;
    const last = this.samples[this.samples.length - 1];
    let first = this.samples[0];
    for (const s of this.samples) {
      if (last.real - s.real <= 60_000) {
        first = s;
        break;
      }
    }
    const dt = (last.real - first.real) / 1000;
    if (dt < 2) return 0;
    return Math.max(0, (last.hotel - first.hotel) / dt);
  }

  /** Best estimate of the current hotel time (minutes since midnight). */
  now(realMs = Date.now()): number {
    const last = this.samples[this.samples.length - 1];
    if (!last) return DAY_START;
    const ahead = Math.min(15_000, Math.max(0, realMs - last.real)) / 1000;
    return last.hotel + this.rate * ahead;
  }

  /** Real seconds until a hotel time, using the measured clock speed. */
  realSecondsUntil(hotelMinutes: number, realMs = Date.now()): number | null {
    const r = this.rate;
    if (!r) return null;
    return (hotelMinutes - this.now(realMs)) / r;
  }

  reset(): void {
    this.samples = [];
    this.date = null;
  }
}
