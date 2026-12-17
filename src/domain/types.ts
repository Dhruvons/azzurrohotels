export type RoomType = 'single' | 'double' | 'family';

export const TYPE_RANK: Record<RoomType, number> = { single: 1, double: 2, family: 3 };
export const RANK_TYPE: Record<number, RoomType> = { 1: 'single', 2: 'double', 3: 'family' };

export const TOPICS = [
  'room_problem',
  'noise',
  'late_arrival',
  'early_checkin',
  'refund',
  'lost_property',
  'safety',
  'question',
] as const;
export type Topic = (typeof TOPICS)[number];

export interface Room {
  id: string;
  /** The room value exactly as the API gave it, sent back unchanged in POST bodies. */
  apiId: string | number;
  number: number;
  floor: number;
  type: RoomType;
  occupiedBy: string | null;
  clean: boolean;
  cleanerInside: boolean;
}

/** expected = not arrived yet, staying = in the hotel, departed = checked out, gone = left without a room. */
export type BookingStatus = 'expected' | 'staying' | 'departed' | 'cancelled' | 'gone';

/** What a guest's own words (booking comment or message) say about which room suits them. */
export interface Requirements {
  affectsRoom: boolean;
  minType: RoomType | null;
  stepFree: boolean;
  allowedFloors: number[] | null;
  avoidFloors: number[] | null;
  preferredFloors: number[] | null;
  preferredRooms: string[] | null;
  sameFloorAs: string[] | null;
  quiet: boolean;
  summary: string;
}

export const NO_REQUIREMENTS: Requirements = {
  affectsRoom: false,
  minType: null,
  stepFree: false,
  allowedFloors: null,
  avoidFloors: null,
  preferredFloors: null,
  preferredRooms: null,
  sameFloorAs: null,
  quiet: false,
  summary: '',
};

export interface Booking {
  id: string;
  apiId: string | number;
  guest: string;
  roomType: RoomType;
  children: number;
  stepFree: boolean;
  nights: number;
  status: BookingStatus;
  rawStatus: string;
  room: string | null;
  comment: string;
  arrivalTime: number | null;
  checkoutDue: number | null;
  arrivedAt: number | null;
  checkedInAt: number | null;
  departedAt: number | null;
  lostAt: number | null;
  commentReq: Requirements | null;
  commentReqSource: 'none' | 'rules' | 'ai';
  messageReq: Requirements | null;
  /** Hotel minute at which an event last set each field (newer than the hourly report). */
  fieldUpdatedAt: Record<string, number>;
  /** False until the hotel system has told us the booking's room type (its events can go missing). */
  detailsKnown?: boolean;
  /** Rooms the hotel accepted but did not check this guest into, so they do not fit the booking. */
  rejectedRooms?: string[];
  /** Smallest room size to try for a booking whose details are unknown (1 single, 2 double, 3 family). */
  minRank?: number;
  /** Arrival time a guest told us in a message (early check-in / late arrival). */
  expectedArrivalOverride: number | null;
  createdAt: number | null;
}

export interface Triage {
  topics: Topic[];
  escalate: boolean;
  safety: boolean;
  refund: boolean;
  needsRepair: boolean;
  repairIssue: string | null;
  earlyTime: number | null;
  lateTime: number | null;
  requirements: Requirements | null;
  reply: string | null;
  source: 'ai' | 'rules';
}

export type MessageStatus = 'new' | 'triaging' | 'replying' | 'replied' | 'failed';

export interface GuestMessage {
  id: string;
  apiId: string | number;
  bookingId: string | null;
  text: string;
  receivedAt: number;
  status: MessageStatus;
  triage: Triage | null;
  reply: string | null;
  repliedAt: number | null;
  attempts: number;
  error: string | null;
  deadline: number;
  fromReplay: boolean;
}

export interface RepairJob {
  id: string;
  room: string;
  reason: string;
  createdAt: number;
  deadline: number;
  urgent: boolean;
  status: 'queued' | 'dispatched' | 'done' | 'failed';
  dispatchedAt: number | null;
  finishedAt: number | null;
  source: string;
  attempts: number;
}

export interface RoomBlock {
  room: string;
  reason: string;
  noticeId: string | null;
  evacuate: boolean;
  allowCleaning: boolean;
  until: number | null;
  since: number;
}

export interface ActivityEntry {
  at: number;
  real: number;
  kind: 'assign' | 'move' | 'clean' | 'repair' | 'reply' | 'notice' | 'qa' | 'info' | 'warn' | 'error' | 'manual';
  text: string;
}

export interface MoveRecord {
  bookingId: string;
  guest: string;
  from: string;
  to: string;
  at: number;
  reason: string;
}

export function typeFromRoomNumber(n: number): RoomType {
  const last = n % 10;
  if (last === 1 || last === 2) return 'single';
  if (last === 3 || last === 4) return 'double';
  return 'family';
}

export function typeRank(t: RoomType | null | undefined): number {
  return t ? TYPE_RANK[t] : 0;
}
