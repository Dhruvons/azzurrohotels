// Shapes of the live data the autopilot sends (see src/dashboard/snapshot.ts).

export type RoomType = 'single' | 'double' | 'family';
export type Phase = 'starting' | 'waiting' | 'catching_up' | 'running' | 'finished' | 'stopped';

export interface Room {
  id: string;
  floor: number;
  type: RoomType;
  occupiedBy: string | null;
  guest: string | null;
  bookingId: string | null;
  checkoutDue: string | null;
  clean: boolean;
  cleanerInside: boolean;
  dirtySince: string | null;
  cleanBy: string | null;
  overdue: boolean;
  blocked: { reason: string; evacuate: boolean; until: string | null } | null;
  reserved: string | null;
  heldFor: { id: string; guest: string; arrival: string } | null;
  repairing: boolean;
  repairQueued: boolean;
  qa: string | null;
  /** Set when reception created a door code. The code itself is fetched on request. */
  door: { createdAt: string; reason: string; version: number } | null;
}

export interface Arrival {
  id: string;
  guest: string;
  type: RoomType;
  stepFree: boolean;
  children: number;
  arrival: string;
  arrivalPlanned: string;
  comment: string;
  wish: string;
  wishSource: string;
  need: string;
  room: string | null;
  state: 'left' | 'checked in' | 'waiting' | 'room ready' | 'planning';
  waitedMin: number | null;
}

export interface InHouse {
  id: string;
  guest: string;
  room: string | null;
  checkoutDue: string;
  type: RoomType;
  stepFree: boolean;
}

export interface Message {
  id: string;
  guest: string;
  text: string;
  receivedAt: string;
  status: string;
  topics: string[];
  escalate: boolean;
  source: string | null;
  reply: string | null;
  repliedAt: string;
  tookMin: number | null;
  limitMin: number;
  minutesLeft: number | null;
  error: string | null;
}

export interface RepairJob {
  id: string;
  room: string;
  reason: string;
  urgent: boolean;
  status: 'queued' | 'dispatched' | 'done' | 'failed';
  source: string;
  createdAtLabel: string;
  deadlineLabel: string;
  dispatchedAtLabel: string;
}

export interface NoticeStep {
  id: string;
  label: string;
  kind: string;
  status: 'pending' | 'done' | 'failed' | 'manual';
  detail: string;
  rooms: string[];
}

export interface Notice {
  id: string;
  text: string;
  receivedAt: string;
  deadline: string;
  minutesLeft: number | null;
  realSecondsLeft: number | null;
  status: 'interpreting' | 'active' | 'done' | 'needs_operator';
  summary: string;
  planSource: string | null;
  steps: NoticeStep[];
  completedAt: string;
  history: string[];
}

export interface AiVerdict {
  verdict: 'pass' | 'fail' | 'unsure';
  confidence: number;
  checklist: { item: string; status: string; note: string }[];
  issues: string[];
  summary: string;
  model: string;
}

export interface Inspection {
  id: string;
  room: string;
  kind: 'cleaning' | 'repair';
  status: 'awaiting_photo' | 'checking' | 'approved' | 'rejected' | 'needs_review';
  photos: { id: string; url: string; staff: string; caption: string }[];
  verdict: AiVerdict | null;
  decidedBy: 'ai' | 'human' | null;
  reviewer: string | null;
  reviewNote: string | null;
  reason: string;
  createdAtLabel: string;
  updatedAtLabel: string;
}

export interface Provider {
  label: string;
  model: string;
  visionModel: string;
  off: boolean;
  pausedSeconds: number;
  calls: number;
  ok: number;
}

export interface Snapshot {
  phase: Phase;
  statusText: string;
  day: number;
  hotelTime: string;
  hotelMinutes: number;
  clockRate: number;
  autopilot: boolean;
  paused: boolean;
  dryRun: boolean;
  ai: { available: boolean; description: string; calls: number; ok: number; failures: number; lastError: string | null; providers: Provider[] };
  api: { base: string; rps: number; queue: number; requests: number; ok: number; errors: number; retries: number; rateLimited: number; lastError: string | null; latencyMs: number };
  staff: { cleaners: number; cleanersBusy: number; repairStaff: number; repairBusy: number; repairUntil: string | null };
  rooms: Room[];
  arrivals: Arrival[];
  inHouse: InHouse[];
  messages: Message[];
  cleaningPlan: { room: string; latestStart: string; reason: string; late: boolean }[];
  repairs: RepairJob[];
  notices: Notice[];
  moves: { bookingId: string; guest: string; from: string; to: string; atLabel: string; reason: string }[];
  alerts: { atLabel: string; text: string; level: 'info' | 'warn' | 'critical' }[];
  activity: { at: string; kind: string; text: string }[];
  qa: {
    summary: { awaiting: number; reviewQueue: number; approved: number; rejected: number; aiApproved: number; humanDecided: number };
    active: boolean;
    gate: boolean;
    inspections: Inspection[];
  };
  counters: Record<string, number>;
  report: { headline: string; path: string } | null;
}
