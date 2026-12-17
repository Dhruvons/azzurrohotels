import { describe, expect, it } from 'vitest';
import { asArray, canonicalRoom, extractBookingFields, nextCursor, normalizeEvent, normalizeRoom, normStatus, parseStatus } from '../src/api/normalize.js';

describe('normalising hotel answers', () => {
  it('finds the list inside any wrapper', () => {
    expect(asArray([1, 2])).toEqual([1, 2]);
    expect(asArray({ rooms: [1] }, 'rooms')).toEqual([1]);
    expect(asArray({ hotel_time: '06:00', items: [3] }, 'rooms')).toEqual([3]);
  });

  it('reads rooms in different shapes', () => {
    const r = normalizeRoom({ room: 304, floor: 3, type: 'Double', occupied_by: null, clean: 'dirty', cleaner_inside: false })!;
    expect(r).toMatchObject({ id: '304', apiId: 304, floor: 3, type: 'double', occupiedBy: null, clean: false });
    const r2 = normalizeRoom({ room: '105', occupied_by: { booking_id: 'B1' }, clean: true })!;
    expect(r2).toMatchObject({ id: '105', floor: 1, type: 'family', occupiedBy: 'B1', clean: true });
    expect(canonicalRoom('Room 203')).toBe('203');
  });

  it('maps booking statuses', () => {
    expect(normStatus('booked')).toBe('expected');
    expect(normStatus('checked_in')).toBe('staying');
    expect(normStatus('due_out')).toBe('staying');
    expect(normStatus('checked_out')).toBe('departed');
    expect(normStatus('cancelled')).toBe('cancelled');
    expect(normStatus('left_without_room')).toBe('gone');
  });

  it('only takes the booking fields that are present', () => {
    const f = extractBookingFields({ arrival_time: '15:30', step_free: 'yes' });
    expect(f).toEqual({ arrivalTime: 930, stepFree: true });
  });

  it('ignores a checkout on a later date', () => {
    expect(extractBookingFields({ checkout_due: '2026-12-18T11:00:00' }, '2026-12-17')).toEqual({ checkoutDue: null });
  });

  it('reads events and the next cursor', () => {
    const e = normalizeEvent({ event_id: 7, type: 'guest.arrived', occurred_at: '09:12', data: { booking_id: 'B9' } })!;
    expect(e).toMatchObject({ id: '7', seq: 7, type: 'guest.arrived', at: 552 });
    expect(nextCursor({ next: 12 }, [e], 0)).toBe(12);
    expect(nextCursor({}, [e], 0)).toBe(7);
    expect(normalizeEvent({ event_id: 'E12', type: 'notice', occurred_at: '13:00', data: {} })!.seq).toBe(12);
  });

  it('reads /status', () => {
    expect(parseStatus({ finished: false }).finished).toBe(false);
    expect(parseStatus({ finished: true }).finished).toBe(true);
    expect(parseStatus({ status: 'Day finished' }).finished).toBe(true);
  });
});
