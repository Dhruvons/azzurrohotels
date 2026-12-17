import { describe, expect, it } from 'vitest';
import { hardViolations, needOf, roomCost } from '../src/domain/suitability.js';
import { NO_REQUIREMENTS, type Requirements, type Room } from '../src/domain/types.js';

const room = (n: number, type: Room['type']) => ({ id: String(n), number: n, floor: Math.floor(n / 100), type });
const req = (r: Partial<Requirements>): Requirements => ({ ...NO_REQUIREMENTS, affectsRoom: true, ...r });
const booking = (o: Partial<Parameters<typeof needOf>[0]> = {}) => ({ roomType: 'double' as const, stepFree: false, children: 0, commentReq: null, messageReq: null, ...o });

describe('room suitability', () => {
  it('never gives a smaller room or a step-free guest an upper floor', () => {
    const n = needOf(booking({ stepFree: true }));
    expect(hardViolations(room(103, 'double'), n)).toEqual([]);
    expect(hardViolations(room(101, 'single'), n, 2)).toContain('smaller than the booked room');
    expect(hardViolations(room(203, 'double'), n, 2)).toContain('step-free guest must be on floor 1');
  });

  it('treats needs from the comment as hard but relaxable', () => {
    const n = needOf(booking({ commentReq: req({ minType: 'family' }) }));
    expect(hardViolations(room(203, 'double'), n, 0)).toHaveLength(1);
    expect(hardViolations(room(203, 'double'), n, 2)).toHaveLength(0);
    expect(hardViolations(room(205, 'family'), n, 0)).toHaveLength(0);
  });

  it('a newer message overrides the floor wish in the comment', () => {
    const n = needOf(booking({ commentReq: req({ allowedFloors: [4] }), messageReq: req({ allowedFloors: [2] }) }));
    expect(n.allowedFloors).toEqual([2]);
  });

  it('step-free beats a floor wish', () => {
    const n = needOf(booking({ stepFree: true, commentReq: req({ allowedFloors: [4] }) }));
    expect(n.allowedFloors).toBeNull();
  });

  it('prefers the requested room and keeps big rooms for those who need them', () => {
    const n = needOf(booking({ roomType: 'single', commentReq: req({ preferredRooms: ['302'] }) }));
    expect(roomCost(room(302, 'single'), n)).toBeLessThan(roomCost(room(301, 'single'), n));
    const plain = needOf(booking({ roomType: 'single' }));
    const pressure = { type: { single: 0, double: 0, family: 1 }, floor1: 0 };
    expect(roomCost(room(205, 'family'), plain, pressure)).toBeGreaterThan(roomCost(room(201, 'single'), plain, pressure));
  });
});
