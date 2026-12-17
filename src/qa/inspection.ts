import fs from 'node:fs';
import path from 'node:path';
import { canonicalRoom } from '../api/normalize.js';
import { INSPECTION_SYSTEM, InspectionSchema } from '../ai/prompts.js';
import { formatClock } from '../domain/time.js';
import type { Engine } from '../engine/engine.js';

export type InspectionKind = 'cleaning' | 'repair';
export type InspectionStatus = 'awaiting_photo' | 'checking' | 'approved' | 'rejected' | 'needs_review';
export type Channel = 'web' | 'whatsapp' | 'api';

export interface AiVerdict {
  verdict: 'pass' | 'fail' | 'unsure';
  confidence: number;
  isRoomPhoto: boolean;
  quality: 'good' | 'poor';
  checklist: { item: string; status: string; note: string }[];
  issues: string[];
  summary: string;
  model: string;
  ms: number;
}

export interface InspectionPhoto {
  id: string;
  file: string;
  url: string;
  mediaType: string;
  uploadedAt: number;
  staff: string;
  channel: Channel;
  caption: string;
}

export interface Inspection {
  id: string;
  room: string;
  kind: InspectionKind;
  createdAt: number;
  updatedAt: number;
  status: InspectionStatus;
  photos: InspectionPhoto[];
  verdict: AiVerdict | null;
  decidedBy: 'ai' | 'human' | null;
  reviewer: string | null;
  reviewNote: string | null;
  reason: string;
  issue: string | null;
  history: { at: number; text: string }[];
}

export interface ChatMessage {
  id: string;
  at: number;
  real: number;
  from: 'staff' | 'bot' | 'supervisor';
  author: string;
  text: string;
  image?: string;
  inspectionId?: string;
  status?: InspectionStatus;
}

const MEDIA: Record<string, string> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/**
 * Photo proof of work. After a room is cleaned (or a fault repaired) staff send one photo
 * through the staff chat (or WhatsApp). A vision model checks it against the hotel checklist:
 *   - clearly done          → approved automatically
 *   - clearly not done      → sent back to the staff member with the reasons
 *   - unclear / no AI / bad photo / no photo in time → human review queue for the supervisor
 * Nothing is approved without either the AI being confident or a person saying yes.
 */
export class InspectionService {
  readonly inspections: Inspection[] = [];
  readonly chat: ChatMessage[] = [];
  private seq = 0;
  private chatSeq = 0;
  private notifiers: ((m: ChatMessage, inspection?: Inspection) => void)[] = [];
  /** QA becomes active once staff send the first photo (or when rooms are gated on QA). */
  active = false;
  readonly photoDir: string;

  constructor(private readonly engine: Engine) {
    this.photoDir = path.join(engine.cfg.dirs.data, 'photos');
    this.active = engine.cfg.qa.gateRooms;
  }

  onNotify(fn: (m: ChatMessage, inspection?: Inspection) => void): void {
    this.notifiers.push(fn);
  }

  private say(from: ChatMessage['from'], author: string, text: string, extra: Partial<ChatMessage> = {}, ins?: Inspection): ChatMessage {
    const m: ChatMessage = { id: `c${++this.chatSeq}`, at: this.engine.now(), real: Date.now(), from, author, text, ...extra };
    this.chat.push(m);
    if (this.chat.length > 300) this.chat.shift();
    if (from !== 'staff') for (const fn of this.notifiers) fn(m, ins);
    return m;
  }

  private create(room: string, kind: InspectionKind, reason: string): Inspection {
    const now = this.engine.now();
    const job = [...this.engine.state.repairJobs].reverse().find((j) => j.room === room);
    const ins: Inspection = {
      id: `Q${++this.seq}`,
      room,
      kind,
      createdAt: now,
      updatedAt: now,
      status: 'awaiting_photo',
      photos: [],
      verdict: null,
      decidedBy: null,
      reviewer: null,
      reviewNote: null,
      reason,
      issue: kind === 'repair' ? (job?.reason ?? null) : null,
      history: [{ at: now, text: reason }],
    };
    this.inspections.push(ins);
    if (this.inspections.length > 200) this.inspections.shift();
    return ins;
  }

  openFor(room: string, kind?: InspectionKind): Inspection | undefined {
    return [...this.inspections]
      .reverse()
      .find((i) => i.room === room && (!kind || i.kind === kind) && ['awaiting_photo', 'needs_review', 'rejected', 'checking'].includes(i.status));
  }

  onWorkFinished(kind: InspectionKind, room: string, _at: number): void {
    if (this.openFor(room, kind)?.status === 'awaiting_photo') return;
    const ins = this.create(room, kind, kind === 'cleaning' ? 'cleaning finished' : 'repair finished');
    this.say(
      'bot',
      'Autopilot',
      kind === 'cleaning'
        ? `Room ${room} cleaning finished. Please send one photo of the room (bed and floor), caption "${room}".`
        : `Repair in room ${room} finished${ins.issue ? ` (${ins.issue})` : ''}. Please send a photo of the fixed item, caption "${room} fixed".`,
      { inspectionId: ins.id, status: ins.status },
      ins,
    );
  }

  /** Room gate (only used when QA_GATE_ROOMS=true): a room is released once its last cleaning photo is approved. */
  roomReleased(room: string): boolean {
    const latest = [...this.inspections].reverse().find((i) => i.room === room && i.kind === 'cleaning');
    return !latest || latest.status === 'approved';
  }

  tick(now: number): void {
    if (!this.active) return;
    for (const i of this.inspections) {
      if (i.status === 'awaiting_photo' && now - i.createdAt > 30) {
        i.status = 'needs_review';
        i.updatedAt = now;
        i.history.push({ at: now, text: 'no photo within 30 minutes - supervisor to check in person' });
        this.say('bot', 'Autopilot', `No photo for room ${i.room} after 30 minutes - supervisor, please check it in person.`, { inspectionId: i.id, status: i.status }, i);
      }
    }
  }

  async submitPhoto(input: {
    room?: string | null;
    caption?: string;
    mediaType: string;
    base64: string;
    staff: string;
    channel: Channel;
    kind?: InspectionKind;
  }): Promise<{ inspection: Inspection | null; reply: string }> {
    const eng = this.engine;
    const caption = (input.caption ?? '').trim();
    const staff = (input.staff || 'Staff').slice(0, 40);
    const fromCaption = caption.match(/\b([1-4]0[1-5])\b/)?.[1] ?? null;
    const room = canonicalRoom(input.room ?? null) ?? fromCaption;
    const mediaType = input.mediaType.toLowerCase();
    if (!room || !/^[1-4]0[1-5]$/.test(room)) {
      const reply = 'Which room is this? Please resend the photo with the room number in the caption, for example "204".';
      this.say('bot', 'Autopilot', reply);
      return { inspection: null, reply };
    }
    if (!MEDIA[mediaType]) {
      const reply = 'Please send a JPEG, PNG or WEBP photo.';
      this.say('bot', 'Autopilot', reply);
      return { inspection: null, reply };
    }
    const bytes = Math.floor((input.base64.length * 3) / 4);
    if (bytes > eng.cfg.qa.maxPhotoBytes) {
      const reply = `That photo is too large (${Math.round(bytes / 1024 / 1024)} MB). Please send a smaller one.`;
      this.say('bot', 'Autopilot', reply);
      return { inspection: null, reply };
    }
    this.active = true;
    const kind: InspectionKind = input.kind ?? (/\b(repair|fix|fixed|maint|working)\b/i.test(caption) ? 'repair' : (this.openFor(room)?.kind ?? 'cleaning'));
    const ins = this.openFor(room, kind) ?? this.create(room, kind, 'photo sent without a finished-work event');
    fs.mkdirSync(this.photoDir, { recursive: true });
    const n = ins.photos.length + 1;
    const file = `${ins.id}-${n}.${MEDIA[mediaType]}`;
    fs.writeFileSync(path.join(this.photoDir, file), Buffer.from(input.base64, 'base64'));
    const photo: InspectionPhoto = {
      id: `${ins.id}-${n}`,
      file,
      url: `/photos/${file}`,
      mediaType,
      uploadedAt: eng.now(),
      staff,
      channel: input.channel,
      caption,
    };
    ins.photos.push(photo);
    ins.status = 'checking';
    ins.updatedAt = eng.now();
    ins.history.push({ at: eng.now(), text: `photo from ${staff} via ${input.channel}` });
    this.say('staff', staff, caption || `Room ${room}`, { image: photo.url, inspectionId: ins.id });

    const verdict = await this.check(ins, input.base64, mediaType, caption);
    ins.verdict = verdict;
    const { status, why } = this.decide(verdict);
    ins.status = status;
    ins.decidedBy = status === 'needs_review' ? null : 'ai';
    ins.updatedAt = eng.now();
    ins.history.push({ at: eng.now(), text: `${status}: ${why}` });
    let reply: string;
    if (status === 'approved') {
      reply = `✅ Room ${room} approved (${Math.round((verdict?.confidence ?? 0) * 100)}% sure): ${verdict?.summary || 'looks good'}. Thank you!`;
    } else if (status === 'rejected') {
      const issues = verdict?.issues.length ? verdict.issues.join('; ') : verdict?.summary || 'the photo shows the job is not finished';
      reply = `❌ Room ${room} is not ready yet: ${issues}. Please fix it and send a new photo.`;
      if (eng.cfg.qa.autoReclean && kind === 'cleaning') {
        eng.state.forceClean.set(room, { reason: `photo check failed: ${issues}`, deadline: eng.now() + 60, since: eng.now() });
      }
    } else {
      reply = `🟡 Room ${room}: sent to the supervisor for a check (${why}).`;
      eng.state.alert(eng.now(), `Photo of room ${room} needs a human check: ${why}`, 'info');
    }
    eng.act('qa', `Photo check ${ins.id} room ${room} (${kind}) → ${status.toUpperCase()}: ${why}`);
    this.say('bot', 'Autopilot', reply, { inspectionId: ins.id, status }, ins);
    return { inspection: ins, reply };
  }

  private async check(ins: Inspection, base64: string, mediaType: string, caption: string): Promise<AiVerdict | null> {
    const eng = this.engine;
    if (!eng.ai.available) return null;
    const room = eng.state.rooms.get(ins.room);
    const job =
      ins.kind === 'cleaning'
        ? 'Job: room cleaned after the guest checked out; ready for the next guest.'
        : `Job: repair of "${ins.issue ?? 'reported fault'}"; check that it looks fixed and safe.`;
    const started = Date.now();
    try {
      const j = await eng.ai.json({
        label: 'photo',
        system: INSPECTION_SYSTEM,
        user: `Room ${ins.room}${room ? ` (${room.type} room, floor ${room.floor})` : ''}. ${job}\nStaff caption: "${caption}"`,
        images: [{ mediaType: mediaType === 'image/jpg' ? 'image/jpeg' : mediaType, base64 }],
        vision: true,
        schema: InspectionSchema,
        maxTokens: 700,
        timeoutMs: 30000,
      });
      return {
        verdict: j.verdict as AiVerdict['verdict'],
        confidence: j.confidence,
        isRoomPhoto: j.is_hotel_room_photo,
        quality: j.image_quality as AiVerdict['quality'],
        checklist: j.checklist,
        issues: j.issues,
        summary: j.summary,
        model: eng.ai.lastUsed,
        ms: Date.now() - started,
      };
    } catch (e) {
      ins.history.push({ at: eng.now(), text: `AI check failed: ${(e as Error).message}` });
      return null;
    }
  }

  decide(v: AiVerdict | null): { status: InspectionStatus; why: string } {
    const qa = this.engine.cfg.qa;
    if (!v) return { status: 'needs_review', why: this.engine.ai.available ? 'the AI check failed' : 'no AI configured' };
    if (!v.isRoomPhoto) return { status: 'needs_review', why: 'the photo does not look like a hotel room' };
    if (v.quality === 'poor') return { status: 'needs_review', why: 'the photo is too dark or blurry to judge' };
    if (v.verdict === 'pass' && v.confidence >= qa.approveThreshold) return { status: 'approved', why: v.summary || 'all checks passed' };
    if (v.verdict === 'fail' && v.confidence >= qa.rejectThreshold) return { status: 'rejected', why: v.issues.join('; ') || v.summary };
    return { status: 'needs_review', why: `the AI is not sure (${v.verdict}, ${Math.round(v.confidence * 100)}%)` };
  }

  review(id: string, approve: boolean, reviewer: string, note: string): Inspection | null {
    const ins = this.inspections.find((i) => i.id === id);
    if (!ins) return null;
    const now = this.engine.now();
    ins.status = approve ? 'approved' : 'rejected';
    ins.decidedBy = 'human';
    ins.reviewer = reviewer || 'Supervisor';
    ins.reviewNote = note || null;
    ins.updatedAt = now;
    ins.history.push({ at: now, text: `${approve ? 'approved' : 'rejected'} by ${ins.reviewer}${note ? `: ${note}` : ''}` });
    this.engine.act('qa', `Supervisor ${approve ? 'approved' : 'rejected'} room ${ins.room} (${ins.id})${note ? `: ${note}` : ''}`);
    this.say(
      'supervisor',
      ins.reviewer,
      approve ? `✅ Room ${ins.room} approved by ${ins.reviewer}.${note ? ` ${note}` : ''}` : `❌ Room ${ins.room} needs more work: ${note || 'please redo and send a new photo'}.`,
      { inspectionId: ins.id, status: ins.status },
      ins,
    );
    return ins;
  }

  summary(): { awaiting: number; reviewQueue: number; approved: number; rejected: number; aiApproved: number; humanDecided: number } {
    const c = { awaiting: 0, reviewQueue: 0, approved: 0, rejected: 0, aiApproved: 0, humanDecided: 0 };
    for (const i of this.inspections) {
      if (i.status === 'awaiting_photo') c.awaiting++;
      if (i.status === 'needs_review') c.reviewQueue++;
      if (i.status === 'approved') c.approved++;
      if (i.status === 'rejected') c.rejected++;
      if (i.status === 'approved' && i.decidedBy === 'ai') c.aiApproved++;
      if (i.decidedBy === 'human') c.humanDecided++;
    }
    return c;
  }

  describe(i: Inspection): string {
    return `${i.id} room ${i.room} ${i.kind} ${i.status} since ${formatClock(i.createdAt)}`;
  }
}
