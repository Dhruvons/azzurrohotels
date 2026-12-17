import { canonicalRoom } from '../api/normalize.js';
import { COMMENT_SYSTEM, type RequirementsJson, RequirementsSchema } from '../ai/prompts.js';
import { requirementsFromTextRules } from '../ai/rules.js';
import { DAY_END, formatClock } from '../domain/time.js';
import { type Booking, NO_REQUIREMENTS, type Requirements, type RoomType, typeRank } from '../domain/types.js';
import type { Engine } from './engine.js';
import { who } from './events.js';

const nn = <T>(a: T[] | null | undefined): T[] | null => (a && a.length ? a : null);

export function requirementsFromJson(j: Partial<RequirementsJson>, booked: { roomType: RoomType }): Requirements {
  const r: Requirements = {
    ...NO_REQUIREMENTS,
    minType: (j.min_room_type as RoomType | null | undefined) ?? null,
    stepFree: !!j.needs_step_free,
    allowedFloors: nn(j.allowed_floors ?? null),
    avoidFloors: nn(j.avoid_floors ?? null),
    preferredFloors: nn(j.preferred_floors ?? null),
    preferredRooms: nn((j.preferred_rooms ?? []).map((x) => canonicalRoom(x)).filter((x): x is string => !!x)),
    sameFloorAs: nn(j.same_floor_as ?? null),
    quiet: !!j.quiet,
    summary: j.summary ?? '',
  };
  if (r.minType && typeRank(r.minType) <= typeRank(booked.roomType)) r.minType = null;
  r.affectsRoom = !!(r.stepFree || r.minType || r.allowedFloors || r.avoidFloors || r.preferredFloors || r.preferredRooms || r.sameFloorAs || r.quiet);
  if (!r.affectsRoom) r.summary = r.summary || 'No room impact';
  return r;
}

/** Words that suggest a comment may change which room fits; other comments need no AI. */
const ROOM_WORDS =
  /floor|stair|step|lift|elevator|wheel|chair|mobil|walk|crutch|knee|hip|leg|ankle|injur|disab|accessib|room|bed|cot|crib|sleep|kid|child|baby|toddler|infant|family|wife|husband|partner|friend|sister|brother|mother|father|mum|mom|dad|son|daughter|parent|people|person|adult|guest|join|quiet|noise|loud|view|high|low|top|ground|near|next to|same|together|beside|close to|height|smok|allerg|pet|dog|bigger|larger|extra|space|twin|double|single|suite/i;

/**
 * Reads booking comments. A rules result is available instantly. When an AI key is set, comments
 * that could matter are queued for the AI, soonest arrival first and a little apart so the AI's
 * per-minute limits are not hit in a burst; the AI reading then replaces the rules one.
 */
export class CommentService {
  private inflight = new Set<string>();
  private analyzed = new Map<string, string>();
  private queue: Booking[] = [];
  private pumping = false;

  constructor(private readonly engine: Engine) {}

  pending(b: Booking): boolean {
    return this.inflight.has(b.id) || this.queue.includes(b);
  }

  analyze(b: Booking): void {
    const text = (b.comment ?? '').trim();
    if (!text) {
      b.commentReq = null;
      b.commentReqSource = 'none';
      this.analyzed.delete(b.id);
      return;
    }
    if (this.analyzed.get(b.id) === text && b.commentReqSource !== 'none') return;
    this.analyzed.set(b.id, text);
    b.commentReq = requirementsFromTextRules(text, b);
    b.commentReqSource = 'rules';
    if (!this.engine.ai.available || !ROOM_WORDS.test(text)) {
      if (b.commentReq.affectsRoom) this.engine.act('info', `Comment for ${who(b)} → ${b.commentReq.summary} (rules)`);
      return;
    }
    if (!this.queue.includes(b)) this.queue.push(b);
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length) {
        const now = this.engine.now();
        // Guests already in a room come last: their comment only matters if they have to move.
        const order = (x: Booking) => (x.status === 'expected' || this.engine.state.isWaiting(x) ? this.engine.allocator.needTime(x, now) : DAY_END * 2);
        this.queue.sort((a, c) => order(a) - order(c));
        const b = this.queue.shift()!;
        await this.askAi(b);
        await new Promise((r) => setTimeout(r, 1200));
      }
    } finally {
      this.pumping = false;
    }
  }

  private async askAi(b: Booking): Promise<void> {
    const text = (b.comment ?? '').trim();
    if (!text || this.inflight.has(b.id)) return;
    this.inflight.add(b.id);
    const user = `Booked room type: ${b.roomType}. Children: ${b.children}. Step-free flag: ${b.stepFree}. Nights: ${b.nights}. Arrival: ${formatClock(
      b.arrivalTime,
    )}.\nComment: """${text}"""`;
    await this.engine.ai
      .json({ label: 'comment', system: COMMENT_SYSTEM, user, schema: RequirementsSchema, maxTokens: 400 })
      .then((j) => {
        if ((b.comment ?? '').trim() !== text) return;
        b.commentReq = requirementsFromJson(j, b);
        b.commentReqSource = 'ai';
        if (b.commentReq.affectsRoom) this.engine.act('info', `Comment for ${who(b)} → ${b.commentReq.summary || 'room wishes noted'} (AI)`);
        else this.engine.log.debug(`Comment for ${who(b)} has no room impact`);
      })
      .catch((e: Error) => {
        this.engine.log.warn(`The AI could not read the booking comment of ${who(b)} (${e.message}) - the built-in rules read it as: ${b.commentReq?.summary || 'no room impact'}`);
      })
      .finally(() => this.inflight.delete(b.id));
  }
}
