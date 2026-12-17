import { canonicalRoom } from '../api/normalize.js';
import { COMMENT_SYSTEM, type RequirementsJson, RequirementsSchema } from '../ai/prompts.js';
import { requirementsFromTextRules } from '../ai/rules.js';
import { formatClock } from '../domain/time.js';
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

/**
 * Reads booking comments. A rules result is available instantly; when an AI key is set the AI
 * reading replaces it a second or two later (and the allocator re-plans if the guest has not arrived).
 */
export class CommentService {
  private inflight = new Set<string>();
  private analyzed = new Map<string, string>();

  constructor(private readonly engine: Engine) {}

  pending(b: Booking): boolean {
    return this.inflight.has(b.id);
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
    if (!this.engine.ai.available) {
      if (b.commentReq.affectsRoom) this.engine.act('info', `Comment for ${who(b)} → ${b.commentReq.summary} (rules)`);
      return;
    }
    if (this.inflight.has(b.id)) return;
    this.inflight.add(b.id);
    const user = `Booked room type: ${b.roomType}. Children: ${b.children}. Step-free flag: ${b.stepFree}. Nights: ${b.nights}. Arrival: ${formatClock(
      b.arrivalTime,
    )}.\nComment: """${text}"""`;
    this.engine.ai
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
