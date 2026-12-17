import { describe, expect, it } from 'vitest';
import { noticePlanRules, parseDeadline } from '../src/engine/notices.js';
import { HotelState } from '../src/engine/state.js';

const state = new HotelState(2, 1);
const plan = (t: string) => noticePlanRules(t, 780, state);

describe('notice deadlines', () => {
  it('prefers "by/before" over "until"', () => {
    expect(parseDeadline('The repair person is away until 14:58. Fix room 402 before 16:58.', 780)).toBe(1018);
    expect(parseDeadline('Move guests out by 3pm', 780)).toBe(900);
    expect(parseDeadline('Do this within 2 hours', 780)).toBe(900);
  });
});

describe('notice rules (fallback when AI is off)', () => {
  it('closes only the named rooms, not the whole floor', () => {
    const p = plan('A water pipe has burst on floor 2. Rooms 203, 204 and 205 cannot be used for the rest of the day. Move any guests in them by 14:41.');
    expect(p.actions[0]).toMatchObject({ type: 'close_rooms', rooms: ['203', '204', '205'], floors: [], move_guests_out: true });
    expect(p.deadline).toBe('14:41');
  });

  it('closes a whole floor when no rooms are named', () => {
    const p = plan('Fire safety inspection: every room on floor 4 must be empty and clean by 14:24, and no guest may be put on floor 4 until 17:00.');
    expect(p.actions[0]).toMatchObject({ type: 'close_rooms', floors: [4], until: '17:00' });
  });

  it('reads staff changes', () => {
    expect(plan('One of our two cleaners has gone home sick, so from now on there is only one cleaner.').actions[0]).toMatchObject({ type: 'set_cleaners', count: 1 });
    const p = plan('The repair person has been called to another hotel until 14:58. The heater in room 402 has stopped working - make sure it is repaired before 16:58.');
    expect(p.actions.map((a) => a.type)).toEqual(['set_repair_staff', 'repair_rooms']);
    expect(p.actions[0]).toMatchObject({ count: 0, until: '14:58' });
    expect(p.deadline).toBe('16:58');
  });

  it('keeps a room free for a VIP', () => {
    const p = plan('A VIP guest is coming later: room 401 must be clean and empty by 15:34 and must not be given to any other guest today.');
    expect(p.actions.map((a) => a.type)).toContain('reserve_rooms');
  });

  it('reads the inspector notice from the practice day: move out, clean, closed for one hour', () => {
    const p = plan('A safety inspector is coming. Rooms 102 and 203 must be empty and clean at 17:04 and stay that way for one hour. Guests in those rooms need to be moved.');
    expect(p.deadline).toBe('17:04');
    expect(p.actions[0]).toMatchObject({ type: 'close_rooms', rooms: ['102', '203'], move_guests_out: true, until: '18:04' });
    expect(p.actions[1]).toMatchObject({ type: 'clean_rooms', rooms: ['102', '203'] });
  });

  it('hands anything else to a person', () => {
    expect(plan('The lift is making a strange noise.').actions[0].type).toBe('operator_task');
  });
});
