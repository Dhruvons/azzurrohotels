import { describe, expect, it } from 'vitest';
import { applyBookingFields, extractChanges } from '../src/engine/events.js';
import { HotelState } from '../src/engine/state.js';

describe('booking changes', () => {
  it('understands the different ways a change can be described', () => {
    expect(extractChanges({ booking_id: 'B1', changes: { step_free: { from: false, to: true } } })).toEqual({ step_free: true });
    expect(extractChanges({ booking_id: 'B1', changes: [{ field: 'nights', old: 1, new: 3 }] })).toEqual({ nights: 3 });
    expect(extractChanges({ booking_id: 'B1', field: 'arrival_time', value: '15:00' })).toEqual({ arrival_time: '15:00' });
    expect(extractChanges({ booking_id: 'B1', room_type: 'family' })).toEqual({ room_type: 'family' });
  });

  it('never lets the stale hourly report overwrite something an event told us', () => {
    const s = new HotelState(2, 1);
    const b = s.ensureBooking('B1', 'B1');
    applyBookingFields(b, { arrivalTime: 900 }, 600, 'event');
    applyBookingFields(b, { arrivalTime: 720, guest: 'Ann' }, 660, 'report');
    expect(b.arrivalTime).toBe(900);
    expect(b.guest).toBe('Ann');
  });

  it('never moves a status backwards from the report', () => {
    const s = new HotelState(2, 1);
    const b = s.ensureBooking('B2', 'B2');
    b.status = 'staying';
    applyBookingFields(b, { status: 'expected' }, 700, 'report');
    expect(b.status).toBe('staying');
  });
});
