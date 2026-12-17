import { looksAlreadyDone } from '../api/client.js';
import { TRIAGE_SYSTEM, type TriageJson, TriageSchema } from '../ai/prompts.js';
import { classifyMessageRules, mentionsMoney, requirementsFromTextRules, type RuleTriage } from '../ai/rules.js';
import { formatClock, parseClock } from '../domain/time.js';
import { type Booking, type GuestMessage, type Topic, TOPICS, type Triage } from '../domain/types.js';
import { requirementsFromJson } from './comments.js';
import type { Engine } from './engine.js';
import { who } from './events.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Signals strong enough to override the AI if it misses them: these always escalate. */
const STRONG_SAFETY =
  /\b(fire\b|flames?|smoke\b|sparks?|sparking|exposed wires?|live wires?|electric(al)? shock|gas leak|smell(s|ing)? (of )?gas|bleeding|injured|unconscious|can'?t breathe|chest pain|broken glass|trapped|ambulance)\b/i;
const STRONG_REFUND = /\b(refund\w*|money back|reimburs\w*|compensation|charged (me |us )?twice|double[- ]charged)\b/i;

const ROOM_CHANGE_INTENT =
  /\b(move (us|me)|be moved|change (our|my|the) room|switch rooms?|swap rooms?|another room|different room|new room|bigger room|larger room|room on the ground floor|ground[- ]floor room|lower floor|higher floor|downstairs|upstairs|extra bed|more space|need a (double|family|bigger|larger))\b/i;

export function normalizeTopic(t: string): Topic | null {
  const s = t.toLowerCase().trim().replace(/[\s-]+/g, '_');
  if ((TOPICS as readonly string[]).includes(s)) return s as Topic;
  if (/refund|money|compens|charge/.test(s)) return 'refund';
  if (/safe|danger|hurt|emerg|injur/.test(s)) return 'safety';
  if (/noise|loud/.test(s)) return 'noise';
  if (/late/.test(s)) return 'late_arrival';
  if (/early/.test(s)) return 'early_checkin';
  if (/lost|property|left_behind/.test(s)) return 'lost_property';
  if (/room|broken|repair|maint|fault|problem|dirty|clean/.test(s)) return 'room_problem';
  if (/question|info|enquir|inquir|request/.test(s)) return 'question';
  return null;
}

export function triageFromRules(r: RuleTriage, text: string, booked: { roomType: Booking['roomType']; children: number }): Triage {
  const topics = [...r.topics];
  const req = requirementsFromTextRules(text, booked);
  return {
    topics,
    escalate: topics.includes('safety') || topics.includes('refund'),
    safety: topics.includes('safety'),
    refund: topics.includes('refund'),
    needsRepair: r.needsRepair,
    repairIssue: r.needsRepair ? text.slice(0, 120) : null,
    earlyTime: r.earlyTime,
    lateTime: r.lateTime,
    // Without AI, only act on room needs when the guest clearly asks for a different room
    // ("my son slipped" must not turn into "needs a double room").
    requirements: req.affectsRoom && (req.stepFree || req.minType || req.allowedFloors) && ROOM_CHANGE_INTENT.test(text) ? req : null,
    reply: null,
    source: 'rules',
  };
}

export function triageFromAi(j: TriageJson, r: RuleTriage, text: string, booked: { roomType: Booking['roomType']; children: number }): Triage {
  const topics = new Set<Topic>();
  for (const t of j.topics) {
    const n = normalizeTopic(String(t));
    if (n) topics.add(n);
  }
  if (j.someone_could_get_hurt || (r.safety && STRONG_SAFETY.test(text))) topics.add('safety');
  if (j.wants_money_back || (r.refund && STRONG_REFUND.test(text))) topics.add('refund');
  if (j.needs_repair) topics.add('room_problem');
  if (!topics.size) r.topics.forEach((t) => topics.add(t));
  const req = j.room_requirements ? requirementsFromJson(j.room_requirements, booked) : null;
  return {
    topics: TOPICS.filter((t) => topics.has(t)),
    escalate: topics.has('safety') || topics.has('refund'),
    safety: topics.has('safety'),
    refund: topics.has('refund'),
    needsRepair: !!j.needs_repair,
    repairIssue: j.repair_issue ?? null,
    earlyTime: parseClock(j.early_arrival_time ?? null),
    lateTime: parseClock(j.late_arrival_time ?? null),
    requirements: req && req.affectsRoom ? req : null,
    reply: j.reply?.trim() || null,
    source: 'ai',
  };
}

const firstName = (b?: Booking): string => {
  const g = (b?.guest ?? '').trim();
  if (!g) return '';
  const parts = g.split(/\s+/);
  return /^(mr|mrs|ms|miss|dr|prof)\.?$/i.test(parts[0]) && parts.length > 1 ? g : parts[0];
};

/** Pre-written replies. They never mention or promise money. */
export function templateReply(t: Triage, b: Booking | undefined, repairRoom: string | null): string {
  const name = firstName(b);
  const out: string[] = [name ? `Hi ${name},` : 'Hello,'];
  const has = (x: Topic) => t.topics.includes(x);
  if (has('safety')) {
    out.push(
      'Thank you for telling us - your safety comes first. Please move away from the danger and call reception straight away (or the emergency services if anyone is hurt). Our duty manager has been alerted and staff are on their way.',
    );
  }
  if (has('room_problem')) {
    out.push(
      repairRoom
        ? `I'm sorry about this. Our technician is on the way to room ${repairRoom} to sort it out.`
        : "I'm sorry about this. I've passed it to our team and someone will sort it out as soon as possible.",
    );
  }
  if (has('noise')) out.push("I'm sorry about the noise. Our team is looking into it right away.");
  if (has('late_arrival')) out.push('Thanks for letting us know about your late arrival - your booking stays in place and we will be ready for you.');
  if (has('early_checkin')) out.push("Thanks for letting us know. We'll do our best to have your room ready early and will tell you as soon as it is.");
  if (has('lost_property')) out.push("I've logged your item with housekeeping and our lost-and-found team, and we'll contact you as soon as we find it.");
  if (has('refund')) out.push("I've passed your request to our duty manager, who will review it and get back to you personally.");
  if (has('question') && out.length === 1) out.push('Thanks for your question - our front desk team will get back to you with the details shortly.');
  else if (has('question')) out.push('Our front desk team will also follow up on your question.');
  const [greeting, ...body] = out;
  return `${greeting}\n${body.join(' ')}\n- Front Desk`;
}

/**
 * Guest messages: understand (AI, with rules as fallback and safety net), act (repair visit,
 * room needs, arrival time), then reply once with the right topics and escalation flag.
 */
export class MessageService {
  constructor(private readonly engine: Engine) {}

  enqueue(msg: GuestMessage): void {
    if (msg.status !== 'new') return;
    void this.process(msg).catch((e: Error) => {
      msg.status = 'failed';
      msg.error = e.message;
      this.engine.act('error', `Message ${msg.id} could not be handled: ${e.message}. Answer it by hand from the dashboard.`);
    });
  }

  async process(msg: GuestMessage): Promise<void> {
    const eng = this.engine;
    const s = eng.state;
    msg.status = 'triaging';
    let b = msg.bookingId ? s.bookings.get(msg.bookingId) : undefined;
    if (msg.bookingId && (!b || !b.guest)) {
      await eng.syncBookings();
      b = s.bookings.get(msg.bookingId);
    }
    const booked = { roomType: b?.roomType ?? 'single', children: b?.children ?? 0 };
    const rules = classifyMessageRules(msg.text);
    let triage: Triage;
    if (eng.ai.available) {
      try {
        const j = await eng.ai.json({
          label: 'message',
          system: TRIAGE_SYSTEM,
          user: this.context(msg, b),
          schema: TriageSchema,
          maxTokens: 700,
          timeoutMs: rules.safety ? Math.min(eng.cfg.ai.timeoutMs, 7000) : eng.cfg.ai.timeoutMs,
        });
        triage = triageFromAi(j, rules, msg.text, booked);
      } catch (e) {
        eng.log.warn(`Message ${msg.id}: the AI could not read it (${(e as Error).message}) - the built-in rules answered instead`);
        triage = triageFromRules(rules, msg.text, booked);
      }
    } else triage = triageFromRules(rules, msg.text, booked);
    msg.triage = triage;

    const repairRoom = this.actOn(msg, triage, b);
    let text = triage.reply && !mentionsMoney(triage.reply) && triage.reply.length <= 700 ? triage.reply : templateReply(triage, b, repairRoom);
    if (triage.reply && text !== triage.reply) eng.log.debug(`AI draft for ${msg.id} mentioned money - replaced with a safe template`);
    await this.send(msg, text, triage);
  }

  private context(msg: GuestMessage, b?: Booking): string {
    const s = this.engine.state;
    const room = b ? s.roomOfGuest(b) : undefined;
    const status = !b
      ? 'unknown guest'
      : room
        ? `staying in room ${room.id} (${room.type}, floor ${room.floor})`
        : b.arrivedAt !== null
          ? 'arrived, waiting for a room'
          : b.status === 'expected'
            ? `arriving ${formatClock(b.arrivalTime)} (not arrived yet)`
            : b.status;
    return [
      `Hotel time now: ${formatClock(this.engine.now())}`,
      `Guest: ${b?.guest || 'unknown'} (booking ${msg.bookingId ?? 'none'}), ${status}`,
      b ? `Booked: ${b.roomType}, ${b.children} children, step_free=${b.stepFree}, nights=${b.nights}${b.comment ? `, booking comment: "${b.comment}"` : ''}` : '',
      `Message: """${msg.text}"""`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** Turns the understanding into work. Returns the room a repair visit was booked for. */
  private actOn(msg: GuestMessage, t: Triage, b?: Booking): string | null {
    const eng = this.engine;
    const s = eng.state;
    const now = eng.now();
    const room = b && s.isStayingGuest(b) ? s.roomOfGuest(b) : undefined;
    let repairRoom: string | null = null;
    if (t.needsRepair) {
      if (room) {
        eng.maintenance.enqueue(room.id, t.repairIssue || 'guest reported a fault', msg.receivedAt, t.safety, `message ${msg.id}`);
        repairRoom = room.id;
      } else eng.log.info(`Message ${msg.id} reports a fault but ${who(b)} is not in a room - no repair visit`);
    }
    if (b && t.requirements?.affectsRoom) {
      b.messageReq = t.requirements;
      eng.act('info', `${who(b)} told us: ${t.requirements.summary || 'new room needs'} - room choice updated`);
      if (room) eng.allocator.requestRecheck(b, `guest asked: ${t.requirements.summary || 'different room'}`);
    }
    if (b && b.status === 'expected' && b.arrivedAt === null) {
      if (t.topics.includes('early_checkin')) {
        const at = t.earlyTime ?? now;
        if (b.arrivalTime === null || at < b.arrivalTime) {
          b.expectedArrivalOverride = Math.max(now, at);
          eng.act('info', `${who(b)} wants to arrive early (${formatClock(b.expectedArrivalOverride)}) - preparing a room now`);
        }
      }
      if (t.topics.includes('late_arrival') && t.lateTime !== null) b.expectedArrivalOverride = t.lateTime;
    }
    if (t.safety) s.alert(now, `SAFETY - ${who(b)}: "${msg.text}"`, 'critical');
    if (t.refund) s.alert(now, `Money-back request for the manager - ${who(b)}: "${msg.text}"`, 'warn');
    return repairRoom;
  }

  private async send(msg: GuestMessage, text: string, t: Triage): Promise<void> {
    const eng = this.engine;
    msg.status = 'replying';
    let body = text;
    for (let attempt = 1; attempt <= 4; attempt++) {
      msg.attempts++;
      const res = await eng.reply(msg, body, t.topics, t.escalate);
      if (res.ok || looksAlreadyDone(res.error)) {
        msg.status = 'replied';
        msg.reply = body;
        msg.repliedAt = eng.now();
        msg.error = null;
        eng.store.markReplied(msg.id);
        eng.state.counters.replies++;
        if (t.escalate) eng.state.counters.escalations++;
        const late = msg.repliedAt - msg.receivedAt;
        eng.act(
          'reply',
          `Replied to ${msg.id} in ${Math.round(late)} min [${t.topics.join(', ')}]${t.escalate ? ' ESCALATED' : ''} (${t.source}): ${body.replace(/\n/g, ' ')}`,
        );
        return;
      }
      msg.error = res.error;
      if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 && body.length > 300) body = body.slice(0, 280).trim() + '…';
      await sleep(1200 * attempt);
    }
    msg.status = 'failed';
    eng.act('error', `Could not reply to message ${msg.id}: ${msg.error}`);
    eng.state.alert(eng.now(), `Reply to message ${msg.id} failed - answer it by hand from the dashboard`, 'critical');
  }

  /** Manual reply from the dashboard (operator wrote or edited the text). */
  async manualReply(msg: GuestMessage, text: string, topics: Topic[], escalate: boolean): Promise<boolean> {
    const t: Triage = {
      ...(msg.triage ?? triageFromRules(classifyMessageRules(msg.text), msg.text, { roomType: 'single', children: 0 })),
      topics,
      escalate,
      reply: text,
    };
    msg.triage = t;
    await this.send(msg, text, t);
    return msg.status === 'replied';
  }
}
