import type { NoticePlan } from '../ai/prompts.js';
import type { DoorCode } from './locks.js';
import type { ActivityEntry, Booking, GuestMessage, MoveRecord, RepairJob, Room, RoomBlock } from '../domain/types.js';

export interface NoticeStep {
  id: string;
  label: string;
  kind: string;
  status: 'pending' | 'done' | 'failed' | 'manual';
  detail: string;
  rooms: string[];
  bookingId: string | null;
}

export interface Notice {
  id: string;
  text: string;
  receivedAt: number;
  deadline: number | null;
  status: 'interpreting' | 'active' | 'done' | 'needs_operator';
  plan: NoticePlan | null;
  planSource: 'ai' | 'rules' | 'operator' | null;
  steps: NoticeStep[];
  summary: string;
  history: string[];
  completedAt: number | null;
}

export interface MoveRequest {
  bookingId: string;
  /** Only set when a person named the room; otherwise the allocator picks the best one. */
  toRoom: string | null;
  /** Where the guest was when the move was asked for. */
  fromRoom: string | null;
  reason: string;
  deadline: number | null;
  done: boolean;
}

export interface CleaningRecord {
  room: string;
  dirtySince: number | null;
  startedAt: number;
  finishedAt: number | null;
}

/** Everything the autopilot knows about the hotel right now. */
export class HotelState {
  rooms = new Map<string, Room>();
  bookings = new Map<string, Booking>();
  messages = new Map<string, GuestMessage>();
  notices: Notice[] = [];
  repairJobs: RepairJob[] = [];
  blocks = new Map<string, RoomBlock>();
  /** Door codes created by reception, by room. */
  doorCodes = new Map<string, DoorCode>();
  reserved = new Map<string, { reason: string; noticeId: string | null; deadline: number | null }>();
  dirtySince = new Map<string, number>();
  lastCleanedAt = new Map<string, number>();
  forceClean = new Map<string, { reason: string; deadline: number | null; since: number }>();
  pendingCleaning = new Map<string, number>();
  cleanings: CleaningRecord[] = [];
  moveRequests: MoveRequest[] = [];
  moves: MoveRecord[] = [];
  activity: ActivityEntry[] = [];
  seenEvents = new Set<string>();
  cursor: string | number = 0;
  cooldowns = new Map<string, number>();
  inflight = new Map<string, number>();
  cleanersTotal: number;
  repairStaff: number;
  readonly defaultRepairStaff: number;
  repairStaffUntil: number | null = null;
  dayFinished = false;
  catchingUp = true;
  paused = false;
  firstEventFingerprint = '';
  bookingsReportTime: number | null = null;
  roomsSyncedAtReal = 0;
  roomsSyncedHotel: number | null = null;
  alerts: { at: number; text: string; level: 'info' | 'warn' | 'critical' }[] = [];
  /** Booking id → room we already re-confirmed once for a guest who was not checked in. */
  nudged = new Map<string, string>();
  counters = {
    arrivalAssignments: 0,
    preassignments: 0,
    moves: 0,
    cleans: 0,
    repairs: 0,
    replies: 0,
    escalations: 0,
    failedActions: 0,
  };

  constructor(cleaners: number, repairStaff: number) {
    this.cleanersTotal = cleaners;
    this.repairStaff = repairStaff;
    this.defaultRepairStaff = repairStaff;
  }

  ensureBooking(id: string, apiId: string | number): Booking {
    let b = this.bookings.get(id);
    if (!b) {
      b = {
        id,
        apiId,
        guest: '',
        detailsKnown: false,
        roomType: 'single',
        children: 0,
        stepFree: false,
        nights: 1,
        status: 'expected',
        rawStatus: '',
        room: null,
        comment: '',
        arrivalTime: null,
        checkoutDue: null,
        arrivedAt: null,
        checkedInAt: null,
        departedAt: null,
        lostAt: null,
        commentReq: null,
        commentReqSource: 'none',
        messageReq: null,
        fieldUpdatedAt: {},
        expectedArrivalOverride: null,
        createdAt: null,
      };
      this.bookings.set(id, b);
    }
    return b;
  }

  /** occupied_by may hold a booking id or a guest name. */
  bookingByOccupant(occ: string | null): Booking | undefined {
    if (!occ) return undefined;
    const direct = this.bookings.get(occ);
    if (direct) return direct;
    const o = occ.trim().toLowerCase();
    for (const b of this.bookings.values()) {
      if (String(b.apiId).toLowerCase() === o || (b.guest && b.guest.trim().toLowerCase() === o)) return b;
    }
    return undefined;
  }

  /** The room a guest is physically staying in, if any. */
  roomOfGuest(b: Booking): Room | undefined {
    for (const r of this.rooms.values()) {
      if (r.occupiedBy && this.bookingByOccupant(r.occupiedBy) === b) return r;
    }
    return undefined;
  }

  isStayingGuest(b: Booking): boolean {
    return b.status === 'staying' || b.arrivedAt !== null;
  }

  isWaiting(b: Booking): boolean {
    if (b.arrivedAt === null || b.lostAt !== null) return false;
    if (b.status === 'cancelled' || b.status === 'departed' || b.status === 'gone') return false;
    return !this.roomOfGuest(b);
  }

  isBlocked(roomId: string, now: number): boolean {
    const blk = this.blocks.get(roomId);
    if (!blk) return false;
    if (blk.until !== null && now >= blk.until) {
      this.blocks.delete(roomId);
      return false;
    }
    return true;
  }

  /**
   * Another guest holding this room: a future guest it was assigned to, or a guest who has just
   * arrived and checked in but does not show in the room list yet (it is refreshed every few
   * seconds). With includeArrived=false only future guests count.
   */
  heldBy(roomId: string, except?: Booking, includeArrived = true): Booking | undefined {
    for (const b of this.bookings.values()) {
      if (b === except || b.room !== roomId || b.lostAt !== null) continue;
      if (b.status === 'expected' && b.arrivedAt === null) return b;
      if (includeArrived && b.arrivedAt !== null && (b.status === 'staying' || b.status === 'expected')) return b;
    }
    return undefined;
  }

  addActivity(entry: ActivityEntry): void {
    this.activity.push(entry);
    if (this.activity.length > 600) this.activity.splice(0, this.activity.length - 600);
  }

  alert(at: number, text: string, level: 'info' | 'warn' | 'critical' = 'warn'): void {
    this.alerts.push({ at, text, level });
    if (this.alerts.length > 50) this.alerts.shift();
  }

  setCooldown(key: string, ms: number): void {
    this.cooldowns.set(key, Date.now() + ms);
  }

  onCooldown(key: string): boolean {
    const until = this.cooldowns.get(key);
    if (!until) return false;
    if (Date.now() >= until) {
      this.cooldowns.delete(key);
      return false;
    }
    return true;
  }
}
