import { type Booking, type Requirements, type Room, type RoomType, typeRank } from './types.js';

/**
 * Which rooms suit a booking, and how good each choice is. Pure functions, unit-tested.
 *
 * Hard rules from the hotel (never relaxed): room type >= booked type, step_free guests on floor 1.
 * Needs from the guest's own words (comment / message) are hard too, but can be relaxed one
 * level at a time if no room satisfies them - a room that misses a wish beats no room at all.
 */

export interface Need {
  bookedRank: number;
  minRank: number;
  flagStepFree: boolean;
  wishStepFree: boolean;
  allowedFloors: number[] | null;
  avoidFloors: number[] | null;
  preferredFloors: number[] | null;
  preferredRooms: string[] | null;
  sameFloorAs: string[] | null;
  quiet: boolean;
  children: number;
}

/** 0 = every rule, 1 = drop floor wishes, 2 = only the hotel's own rules. */
export type RelaxLevel = 0 | 1 | 2;

const union = (a: number[] | null, b: number[] | null): number[] | null => {
  if (!a && !b) return null;
  return [...new Set([...(a ?? []), ...(b ?? [])])];
};

export function needOf(b: Pick<Booking, 'roomType' | 'stepFree' | 'children' | 'commentReq' | 'messageReq' | 'detailsKnown' | 'minRank'>): Need {
  const reqs = [b.commentReq, b.messageReq].filter((r): r is Requirements => !!r && r.affectsRoom);
  // While the booked type is unknown, a size the hotel has already refused must not be tried again.
  const bookedRank = Math.max(typeRank(b.roomType), b.detailsKnown === false ? Math.min(3, b.minRank ?? 1) : 0);
  const minRank = Math.max(bookedRank, ...reqs.map((r) => typeRank(r.minType)));
  const wishStepFree = reqs.some((r) => r.stepFree);
  // The latest words win for floors: a message overrides the booking comment.
  const msg = b.messageReq?.affectsRoom ? b.messageReq : null;
  const com = b.commentReq?.affectsRoom ? b.commentReq : null;
  let allowedFloors = msg?.allowedFloors ?? com?.allowedFloors ?? null;
  let avoidFloors = union(msg?.avoidFloors ?? null, com?.avoidFloors ?? null);
  if (b.stepFree || wishStepFree) {
    allowedFloors = null;
    avoidFloors = avoidFloors ? avoidFloors.filter((f) => f !== 1) : null;
  }
  if (allowedFloors && avoidFloors) allowedFloors = allowedFloors.filter((f) => !avoidFloors!.includes(f));
  if (allowedFloors && allowedFloors.length === 0) allowedFloors = null;
  return {
    bookedRank,
    minRank,
    flagStepFree: b.stepFree,
    wishStepFree,
    allowedFloors,
    avoidFloors: avoidFloors && avoidFloors.length ? avoidFloors : null,
    preferredFloors: msg?.preferredFloors ?? com?.preferredFloors ?? null,
    preferredRooms: [...new Set([...(msg?.preferredRooms ?? []), ...(com?.preferredRooms ?? [])])].filter(Boolean),
    sameFloorAs: [...new Set([...(msg?.sameFloorAs ?? []), ...(com?.sameFloorAs ?? [])])].filter(Boolean),
    quiet: reqs.some((r) => r.quiet),
    children: b.children,
  };
}

export function needsFloor1(n: Need): boolean {
  return n.flagStepFree || n.wishStepFree || (!!n.allowedFloors && n.allowedFloors.length === 1 && n.allowedFloors[0] === 1);
}

export function hardViolations(room: Pick<Room, 'floor' | 'type'>, n: Need, relax: RelaxLevel = 0): string[] {
  const v: string[] = [];
  const rank = typeRank(room.type);
  if (rank < n.bookedRank) v.push('smaller than the booked room');
  if (n.flagStepFree && room.floor !== 1) v.push('step-free guest must be on floor 1');
  if (relax < 2) {
    if (rank < n.minRank) v.push('too small for the party the guest described');
    if (n.wishStepFree && room.floor !== 1) v.push('guest said they cannot use stairs');
  }
  if (relax < 1) {
    if (n.allowedFloors && !n.allowedFloors.includes(room.floor)) v.push(`guest asked for floor ${n.allowedFloors.join('/')}`);
    if (n.avoidFloors && n.avoidFloors.includes(room.floor)) v.push(`guest asked to avoid floor ${n.avoidFloors.join('/')}`);
  }
  return v;
}

export interface Pressure {
  /** How much the future needs each room type (0 = plenty, 2 = very short). */
  type: Record<RoomType, number>;
  /** How much the future needs floor-1 rooms for step-free guests. */
  floor1: number;
}

export const NO_PRESSURE: Pressure = { type: { single: 0, double: 0, family: 0 }, floor1: 0 };

/**
 * Lower is better. Keeps bigger rooms and floor-1 rooms for the guests who will need them,
 * and honours soft wishes (a requested room, floor, quiet room, being near friends).
 */
export function roomCost(room: Pick<Room, 'id' | 'number' | 'floor' | 'type'>, n: Need, p: Pressure = NO_PRESSURE, sameFloorFloors: number[] = []): number {
  let c = 0;
  const waste = typeRank(room.type) - n.minRank;
  if (waste > 0) c += waste * 8 + 40 * (p.type[room.type] ?? 0);
  if (room.floor === 1 && !needsFloor1(n)) c += 5 + 40 * p.floor1;
  if (n.preferredRooms && n.preferredRooms.includes(room.id)) c -= 50;
  if (n.preferredFloors && n.preferredFloors.includes(room.floor)) c -= 20;
  if (sameFloorFloors.includes(room.floor)) c -= 20;
  if (n.quiet) c -= (room.floor - 1) * 3;
  if (n.children > 0 && room.type === 'family' && n.minRank < 3) c -= 10;
  return c + room.number / 1000;
}

export function describeNeed(n: Need): string {
  const parts: string[] = [];
  parts.push(['', 'single', 'double', 'family'][n.minRank] + (n.minRank > n.bookedRank ? ' (upsized for party)' : ''));
  if (n.flagStepFree) parts.push('step-free');
  else if (n.wishStepFree) parts.push('no stairs (guest said)');
  if (n.allowedFloors) parts.push(`floor ${n.allowedFloors.join('/')}`);
  if (n.avoidFloors) parts.push(`not floor ${n.avoidFloors.join('/')}`);
  if (n.preferredRooms?.length) parts.push(`asked for ${n.preferredRooms.join('/')}`);
  if (n.quiet) parts.push('quiet');
  return parts.join(', ');
}
