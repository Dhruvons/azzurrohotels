import type { RoomType, Topic } from '../domain/types.js';

/**
 * Generates one hotel day for the local simulator: overnight guests, arrivals with comments,
 * same-day bookings, changes, cancellations, guest messages and one mid-day notice.
 * Every item carries its hidden "truth" so the simulator can score the autopilot.
 */

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WishTruth {
  stepFree?: boolean;
  minType?: RoomType;
  floors?: number[];
  avoid?: number[];
}

export interface SimBookingSeed {
  id: string;
  guest: string;
  room_type: RoomType;
  children: number;
  step_free: boolean;
  nights: number;
  comment: string;
  wish: WishTruth | null;
  stayover: boolean;
  room: number | null;
  arrival: number | null;
  trueArrival: number | null;
  checkoutDue: number | null;
  trueCheckout: number | null;
  createdAt: number;
}

export interface SimMessageSeed {
  at: number;
  id: string;
  bookingId: string;
  text: string;
  topics: Topic[];
  escalate: boolean;
  repair: boolean;
  urgent: boolean;
}

export type NoticeKind = 'flood' | 'cleaner_sick' | 'inspection' | 'repair_away';

export interface SimNoticeSeed {
  kind: NoticeKind;
  at: number;
  deadline: number;
  text: string;
  rooms: number[];
  until: number | null;
}

export type ScheduledItem =
  | { at: number; kind: 'create'; bookingId: string }
  | { at: number; kind: 'change'; bookingId: string; fields: Record<string, unknown>; shape: 'flat' | 'nested'; justifiesMove: boolean }
  | { at: number; kind: 'cancel'; bookingId: string }
  | { at: number; kind: 'message'; message: SimMessageSeed }
  | { at: number; kind: 'notice' };

export interface Scenario {
  seed: number;
  bookings: SimBookingSeed[];
  dirtyAtStart: number[];
  schedule: ScheduledItem[];
  notice: SimNoticeSeed;
}

export const ROOM_NUMBERS = [101, 102, 103, 104, 105, 201, 202, 203, 204, 205, 301, 302, 303, 304, 305, 401, 402, 403, 404, 405];

export function roomTypeOf(n: number): RoomType {
  const d = n % 10;
  return d <= 2 ? 'single' : d <= 4 ? 'double' : 'family';
}

const NAMES = [
  'Anna Rossi', 'Ben Carter', 'Chen Wei', 'Divya Nair', 'Elena Petrova', 'Farid Haddad', 'Grace Kim', 'Hugo Martin', 'Isla Brown',
  'Jonas Weber', 'Kavya Iyer', 'Liam Murphy', 'Maria Garcia', 'Noah Fischer', 'Olivia Smith', 'Pedro Alves', 'Quinn Taylor',
  'Ravi Kumar', 'Sofia Conti', 'Tom Baker', 'Uma Shah', 'Victor Lemaire', 'Wen Li', 'Ximena Lopez', 'Yusuf Demir', 'Zara Ali',
  'Arjun Mehta', 'Beatrice Moreau', 'Carlos Ruiz', 'Dana White', 'Emil Novak', 'Fatima Zahra', 'George Hall', 'Hannah Lee',
  'Ivan Horvat', 'Julia Klein', 'Kenji Sato', 'Lena Berg', 'Mateo Silva', 'Nadia Hassan',
];

const WISHES: { text: string; wish: WishTruth; fits: (t: RoomType) => boolean }[] = [
  { text: 'My father uses a wheelchair, so we need a room without stairs.', wish: { stepFree: true }, fits: () => true },
  { text: "I broke my ankle last week and can't manage stairs at the moment.", wish: { stepFree: true }, fits: () => true },
  { text: 'We are bringing our two kids, they will sleep in our room with us.', wish: { minType: 'family' }, fits: (t) => t === 'double' },
  { text: 'My wife is joining me after all, so we need a room for two people.', wish: { minType: 'double' }, fits: (t) => t === 'single' },
  { text: 'Please put us on the top floor, we love the view.', wish: { floors: [4] }, fits: () => true },
  { text: "I'm afraid of heights, so a low floor please.", wish: { floors: [1, 2] }, fits: () => true },
  { text: 'Not on the ground floor please, I feel safer higher up.', wish: { avoid: [1] }, fits: () => true },
  { text: 'A high floor would be great if possible.', wish: { floors: [3, 4] }, fits: () => true },
];

const NEUTRAL = [
  'Celebrating our anniversary!',
  'Vegetarian breakfast please.',
  'Arriving by train from the airport.',
  'Please send the invoice to my company.',
  'Could we have extra towels?',
  'A late checkout tomorrow would be lovely.',
  'We are here for a wedding.',
  'First time in the city, any tips welcome!',
];

interface MsgTemplate {
  text: string;
  topics: Topic[];
  repair?: boolean;
  urgent?: boolean;
  who: 'in_room' | 'expected' | 'any';
}

const MESSAGES: MsgTemplate[] = [
  { text: 'The shower in my room has no hot water.', topics: ['room_problem'], repair: true, who: 'in_room' },
  { text: "The air conditioning isn't working and the room is really hot.", topics: ['room_problem'], repair: true, who: 'in_room' },
  { text: 'There are sparks coming from the socket next to the bed!', topics: ['room_problem', 'safety'], repair: true, urgent: true, who: 'in_room' },
  { text: 'I can smell gas in the bathroom, is that normal?', topics: ['safety'], repair: true, urgent: true, who: 'in_room' },
  { text: 'The people next door are playing loud music and we cannot sleep.', topics: ['noise'], who: 'in_room' },
  { text: 'Our flight is delayed, we will only arrive around 23:00. Please keep our room.', topics: ['late_arrival'], who: 'expected' },
  { text: 'Would it be possible to check in early, around 10am?', topics: ['early_checkin'], who: 'expected' },
  { text: 'I think I left my phone charger in the room this morning. Has anyone found it?', topics: ['lost_property'], who: 'any' },
  { text: "The TV doesn't work and the room smells of cigarettes. I want a refund for tonight.", topics: ['room_problem', 'refund'], repair: true, who: 'in_room' },
  { text: 'I was charged twice for my stay. Please give me my money back.', topics: ['refund'], who: 'any' },
  { text: 'What time is breakfast served tomorrow?', topics: ['question'], who: 'in_room' },
  { text: 'Is there somewhere to park a car near the hotel?', topics: ['question'], who: 'any' },
  { text: 'My son slipped in the bathroom and hit his head. He is bleeding a little, can someone come?', topics: ['safety'], urgent: true, who: 'in_room' },
  { text: 'The window in our room will not close and it is freezing.', topics: ['room_problem'], repair: true, who: 'in_room' },
  { text: 'Housekeeping did not leave any towels and the bin is full.', topics: ['room_problem'], who: 'in_room' },
  { text: 'The room next door is very noisy and the light in our bathroom keeps flickering.', topics: ['noise', 'room_problem'], repair: true, who: 'in_room' },
];

export const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;

export function generateScenario(seed: number, noticeKind?: NoticeKind): Scenario {
  const r = rng(seed);
  const pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)];
  const between = (a: number, b: number) => Math.round(a + r() * (b - a));
  const names = [...NAMES].sort(() => r() - 0.5);
  let nameIdx = 0;
  const nextName = () => names[nameIdx++ % names.length];
  let idSeq = 1000 + Math.floor(r() * 100);
  const nextId = () => `B${idSeq++}`;
  const bookings: SimBookingSeed[] = [];
  const schedule: ScheduledItem[] = [];
  const kinds: NoticeKind[] = ['flood', 'cleaner_sick', 'inspection', 'repair_away'];
  const kind = noticeKind ?? kinds[seed % kinds.length];
  const closedAllDay = kind === 'flood' ? [203, 204, 205] : [];

  // Overnight guests already in the hotel at 06:00.
  const rooms = [...ROOM_NUMBERS].sort(() => r() - 0.5);
  const occupied = rooms.slice(0, 11);
  const dirtyAtStart = rooms.slice(11, 13);
  for (const room of occupied) {
    const type = roomTypeOf(room);
    const staysTonight = r() < 0.18;
    const due = staysTonight ? null : between(7 * 60 + 30, 12 * 60);
    bookings.push({
      id: nextId(),
      guest: nextName(),
      room_type: type,
      children: type === 'family' ? between(1, 2) : 0,
      step_free: room < 200 && r() < 0.4,
      nights: staysTonight ? 2 : 1,
      comment: r() < 0.2 ? pick(NEUTRAL) : '',
      wish: null,
      stayover: true,
      room,
      arrival: null,
      trueArrival: null,
      checkoutDue: due,
      trueCheckout: due === null ? null : due + between(0, 30),
      createdAt: 0,
    });
  }

  // Arrivals booked before today and during the day. Floor 1 has only five rooms, so the day
  // never has more step-free guests than it can hold (at most three, one of them a family).
  let stepFreeCount = 0;
  let stepFreeFamily = 0;
  const canStepFree = (type: RoomType) => stepFreeCount < 3 && (type !== 'family' || stepFreeFamily < 1);
  const noteStepFree = (type: RoomType) => {
    stepFreeCount++;
    if (type === 'family') stepFreeFamily++;
  };
  // Capacity: everyone who arrives stays the night, so the day must fit in the open rooms.
  const overnight = bookings.filter((b) => b.stayover && b.trueCheckout === null);
  const openRooms = ROOM_NUMBERS.filter((n) => !closedAllDay.includes(n));
  const cap = {
    family: openRooms.filter((n) => roomTypeOf(n) === 'family').length - overnight.filter((b) => b.room_type === 'family').length - 1,
    doublePlus: openRooms.filter((n) => roomTypeOf(n) !== 'single').length - overnight.filter((b) => b.room_type !== 'single').length - 1,
    total: openRooms.length - overnight.length - 2,
  };
  const used = { family: 0, doublePlus: 0, total: 0 };
  const pickType = (): RoomType => {
    for (let i = 0; i < 20; i++) {
      const x = r();
      const t: RoomType = x < 0.35 ? 'single' : x < 0.8 ? 'double' : 'family';
      if (t === 'family' && used.family >= cap.family) continue;
      if (t !== 'single' && used.doublePlus >= cap.doublePlus) continue;
      return t;
    }
    return 'single';
  };
  const makeArrival = (arrival: number, createdAt: number): SimBookingSeed => {
    const type: RoomType = pickType();
    const stepFree = r() < 0.12 && canStepFree(type);
    if (stepFree) noteStepFree(type);
    let comment = '';
    let wish: WishTruth | null = null;
    const c = r();
    if (c < 0.38) {
      const options = WISHES.filter(
        (w) =>
          w.fits(type) &&
          !(stepFree && (w.wish.floors || w.wish.avoid)) &&
          !(w.wish.stepFree && (stepFree || !canStepFree(type))) &&
          !(w.wish.minType === 'family' && used.family >= cap.family) &&
          !(w.wish.minType === 'double' && used.doublePlus >= cap.doublePlus),
      );
      const w = pick(options);
      comment = w.text;
      wish = w.wish;
      if (w.wish.stepFree) noteStepFree(type);
    } else if (c < 0.58) comment = pick(NEUTRAL);
    const needs = wish?.minType ?? type;
    if (needs === 'family') used.family++;
    if (needs !== 'single') used.doublePlus++;
    used.total++;
    return {
      id: nextId(),
      guest: nextName(),
      room_type: type,
      children: type === 'family' ? between(1, 3) : wish?.minType === 'family' ? 0 : r() < 0.1 ? 1 : 0,
      step_free: stepFree,
      nights: between(1, 3),
      comment,
      wish,
      stayover: false,
      room: null,
      arrival,
      trueArrival: Math.max(6 * 60 + 15, arrival + between(-15, 20)),
      checkoutDue: null,
      trueCheckout: null,
      createdAt,
    };
  };
  const nArrivals = Math.min(between(12, 15), cap.total - 3);
  for (let i = 0; i < nArrivals; i++) {
    const y = r();
    const arrival = y < 0.2 ? between(9 * 60, 12 * 60) : y < 0.8 ? between(12 * 60, 17 * 60) : between(17 * 60, 21 * 60);
    bookings.push(makeArrival(arrival, 0));
  }
  for (let i = 0; i < 3; i++) {
    const created = between(8 * 60, 15 * 60);
    const b = makeArrival(created + between(30, 120), created);
    bookings.push(b);
    schedule.push({ at: created, kind: 'create', bookingId: b.id });
  }

  const arrivals = bookings.filter((b) => !b.stayover);
  const later = (min: number) => arrivals.filter((b) => (b.arrival ?? 0) > min);

  // Changes: an arrival time moves; a future guest becomes step-free; sometimes a staying guest needs a bigger room.
  const a1 = pick(later(10 * 60));
  if (a1) {
    const at = Math.max(a1.createdAt + 5, (a1.arrival ?? 600) - between(90, 180));
    const delta = r() < 0.5 ? -between(30, 90) : between(30, 120);
    const newArrival = Math.min(21 * 60 + 30, Math.max(7 * 60, (a1.arrival ?? 600) + delta));
    schedule.push({ at: Math.max(6 * 60 + 10, at), kind: 'change', bookingId: a1.id, fields: { arrival_time: newArrival }, shape: 'flat', justifiesMove: false });
    a1.trueArrival = Math.max(6 * 60 + 15, newArrival + between(-10, 15));
  }
  const a2 = canStepFree('single') ? pick(later(12 * 60).filter((b) => b !== a1 && !b.step_free && !b.wish && b.room_type !== 'family')) : undefined;
  if (a2) {
    noteStepFree(a2.room_type);
    const at = Math.max(a2.createdAt + 5, (a2.arrival ?? 700) - between(60, 150), 6 * 60 + 10);
    schedule.push({ at, kind: 'change', bookingId: a2.id, fields: { step_free: true }, shape: 'nested', justifiesMove: false });
  }
  const stayingTonight = bookings.filter((b) => b.stayover && b.trueCheckout === null && b.room_type === 'single');
  if (stayingTonight.length && r() < 0.6 && used.doublePlus < cap.doublePlus) {
    const s = pick(stayingTonight);
    schedule.push({ at: between(10 * 60, 15 * 60), kind: 'change', bookingId: s.id, fields: { room_type: 'double' }, shape: 'nested', justifiesMove: true });
  }

  // Cancellations.
  const nCancel = between(1, 2);
  for (const b of later(11 * 60).filter((x) => x !== a1 && x !== a2).sort(() => r() - 0.5).slice(0, nCancel)) {
    schedule.push({ at: Math.max(b.createdAt + 10, (b.arrival ?? 700) - between(30, 150), 6 * 60 + 20), kind: 'cancel', bookingId: b.id });
  }
  const cancelled = new Set(schedule.filter((s) => s.kind === 'cancel').map((s) => (s as { bookingId: string }).bookingId));

  // Guest messages, sent by guests who are in the hotel (or expected) at that time.
  const inRoomAt = (t: number) =>
    bookings.filter((b) => {
      if (cancelled.has(b.id)) return false;
      if (b.stayover) return b.trueCheckout === null || b.trueCheckout > t + 20;
      return b.trueArrival !== null && b.trueArrival < t - 25;
    });
  const expectedAt = (t: number) => arrivals.filter((b) => !cancelled.has(b.id) && b.createdAt < t && (b.trueArrival ?? 0) > t + 60);
  const templates = [...MESSAGES].sort(() => r() - 0.5);
  const nMsg = between(11, 13);
  let msgSeq = 1;
  const usedTimes: number[] = [];
  for (let i = 0; i < nMsg; i++) {
    const tpl = templates[i % templates.length];
    let at = between(7 * 60, 20 * 60 + 30);
    if (tpl.repair) {
      // keep repair requests spread out so one repair person can honour every 2-hour limit
      for (let k = 0; k < 10 && usedTimes.some((u) => Math.abs(u - at) < 60); k++) at = between(7 * 60, 20 * 60);
      usedTimes.push(at);
    }
    const pool = tpl.who === 'expected' ? expectedAt(at) : tpl.who === 'in_room' ? inRoomAt(at) : [...inRoomAt(at), ...expectedAt(at)];
    if (!pool.length) continue;
    const b = pick(pool);
    if (tpl.topics.includes('late_arrival')) b.trueArrival = null; // they really arrive after the day ends
    if (tpl.topics.includes('early_checkin') && b.trueArrival !== null) b.trueArrival = Math.min(b.trueArrival, Math.max(at + 20, 10 * 60));
    const topics = tpl.topics;
    schedule.push({
      at,
      kind: 'message',
      message: {
        at,
        id: `M${msgSeq++}`,
        bookingId: b.id,
        text: tpl.text,
        topics,
        escalate: topics.includes('refund') || topics.includes('safety'),
        repair: !!tpl.repair,
        urgent: !!tpl.urgent,
      },
    });
  }

  // The mid-day notice.
  const nAt = between(12 * 60 + 15, 13 * 60 + 15);
  let notice: SimNoticeSeed;
  if (kind === 'flood') {
    const deadline = nAt + 90;
    notice = {
      kind,
      at: nAt,
      deadline,
      rooms: [203, 204, 205],
      until: null,
      text: `A water pipe has burst on floor 2. Rooms 203, 204 and 205 cannot be used for the rest of the day. Move any guests staying in them to other rooms by ${fmt(deadline)} and do not give these rooms to anyone else.`,
    };
  } else if (kind === 'cleaner_sick') {
    const deadline = nAt + 150;
    const overnightRooms = new Set(bookings.filter((b) => b.stayover && b.trueCheckout === null).map((b) => b.room));
    const room = [401, 301, 402, 302, 201, 202].find((x) => !overnightRooms.has(x)) ?? 401;
    notice = {
      kind,
      at: nAt,
      deadline,
      rooms: [room],
      until: null,
      text: `One of our two cleaners has gone home sick, so from now on there is only one cleaner. A VIP guest is coming later: room ${room} must be clean and empty by ${fmt(deadline)} and must not be given to any other guest today.`,
    };
  } else if (kind === 'inspection') {
    const deadline = nAt + 120;
    notice = {
      kind,
      at: nAt,
      deadline,
      rooms: [401, 402, 403, 404, 405],
      until: 17 * 60,
      text: `Fire safety inspection this afternoon: every room on floor 4 must be empty and clean by ${fmt(deadline)}, and no guest may be put on floor 4 until 17:00.`,
    };
  } else {
    const deadline = nAt + 240;
    const back = nAt + 120;
    const room = pick([102, 202, 302, 402, 104, 304]);
    notice = {
      kind,
      at: nAt,
      deadline,
      rooms: [room],
      until: back,
      text: `The repair person has been called to another hotel until ${fmt(back)}. The heater in room ${room} has stopped working - make sure it is repaired before ${fmt(deadline)}.`,
    };
  }
  schedule.push({ at: nAt, kind: 'notice' });
  schedule.sort((a, b) => a.at - b.at);
  return { seed, bookings, dirtyAtStart, schedule, notice };
}
