import { describe, expect, it } from 'vitest';
import { formatClock, HotelClock, parseClock, parseDateTime } from '../src/domain/time.js';

describe('hotel time parsing', () => {
  it('reads the usual formats', () => {
    expect(parseClock('14:30')).toBe(870);
    expect(parseClock('2:30 pm')).toBe(870);
    expect(parseClock('2pm')).toBe(840);
    expect(parseClock('2026-12-17T08:15:00')).toBe(495);
    expect(parseClock(870)).toBe(870);
    expect(parseClock({ hour: 9, minute: 5 })).toBe(545);
    expect(parseClock(null)).toBeNull();
    expect(parseClock('soon')).toBeNull();
  });

  it('keeps the date when there is one', () => {
    expect(parseDateTime('2026-12-18T11:00:00')).toEqual({ date: '2026-12-18', minutes: 660 });
  });

  it('formats minutes as HH:MM', () => {
    expect(formatClock(870)).toBe('14:30');
    expect(formatClock(null)).toBe('--:--');
  });
});

describe('HotelClock', () => {
  it('measures how fast hotel time runs', () => {
    const c = new HotelClock();
    c.observe('06:00', 0);
    c.observe('06:20', 15_000);
    expect(c.rate).toBeCloseTo(20 / 15, 2);
    expect(c.now(15_000 + 3_000)).toBeCloseTo(380 + 4, 0);
  });

  it('detects a new day when the clock jumps back', () => {
    const c = new HotelClock();
    let resets = 0;
    c.onReset = () => resets++;
    c.observe('21:50', 0);
    c.observe('06:00', 1000);
    expect(resets).toBe(1);
  });
});
