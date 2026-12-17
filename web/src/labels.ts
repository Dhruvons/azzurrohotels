import type { Arrival, Inspection, Message, Room } from './types';

export type Tone = 'green' | 'blue' | 'amber' | 'teal' | 'red' | 'grey' | 'violet';

export interface RoomStatus {
  key: 'closed' | 'repair' | 'occupied' | 'cleaning' | 'dirty' | 'held' | 'kept' | 'ready';
  label: string;
  tone: Tone;
  detail: string;
}

/** One plain-language status per room, most important first. */
export function roomStatus(r: Room): RoomStatus {
  if (r.blocked) return { key: 'closed', label: 'Closed', tone: 'grey', detail: r.blocked.until ? `Until ${r.blocked.until}` : 'Until reopened' };
  if (r.repairing) return { key: 'repair', label: 'Being repaired', tone: 'red', detail: 'Repair person is in the room' };
  if (r.occupiedBy) return { key: 'occupied', label: 'Guest staying', tone: 'blue', detail: `${r.guest ?? 'Guest'}${r.checkoutDue ? `, leaves ${r.checkoutDue}` : ''}` };
  if (r.cleanerInside) return { key: 'cleaning', label: 'Being cleaned', tone: 'teal', detail: 'Cleaner is in the room' };
  if (!r.clean)
    return {
      key: 'dirty',
      label: r.overdue ? 'Cleaning overdue' : 'Needs cleaning',
      tone: r.overdue ? 'red' : 'amber',
      detail: r.cleanBy ? `Clean by ${r.cleanBy}` : 'Waiting for a cleaner',
    };
  if (r.heldFor) return { key: 'held', label: 'Ready, kept for guest', tone: 'violet', detail: `${r.heldFor.guest || r.heldFor.id}, arrives ${r.heldFor.arrival}` };
  if (r.reserved) return { key: 'kept', label: 'Kept free', tone: 'grey', detail: cleanReason(r.reserved) };
  return { key: 'ready', label: 'Ready', tone: 'green', detail: 'Clean and free' };
}

export function cleanReason(reason: string): string {
  return reason.replace(/^(operator|notice):\s*/i, '');
}

export const TYPE_LABEL: Record<string, string> = { single: 'Single', double: 'Double', family: 'Family' };

export const TOPIC_LABEL: Record<string, string> = {
  room_problem: 'Room problem',
  noise: 'Noise',
  late_arrival: 'Arriving late',
  early_checkin: 'Early check-in',
  refund: 'Refund request',
  lost_property: 'Lost property',
  safety: 'Safety',
  question: 'Question',
};

export function arrivalTone(a: Arrival): { label: string; tone: Tone } {
  switch (a.state) {
    case 'left':
      return { label: 'Left without a room', tone: 'red' };
    case 'checked in':
      return { label: 'Checked in', tone: 'blue' };
    case 'waiting':
      return { label: `Waiting${a.waitedMin !== null ? ` ${a.waitedMin} min` : ''}`, tone: (a.waitedMin ?? 0) >= 15 ? 'red' : 'amber' };
    case 'room ready':
      return { label: 'Room ready', tone: 'green' };
    default:
      return { label: 'Room chosen nearer arrival', tone: 'grey' };
  }
}

export function messageTone(m: Message): { label: string; tone: Tone } {
  if (m.status === 'replied') {
    const took = m.tookMin !== null ? ` in ${m.tookMin} min` : '';
    return m.escalate ? { label: `Replied${took}, manager told`, tone: 'violet' } : { label: `Replied${took}`, tone: 'green' };
  }
  if (m.error) return { label: 'Reply failed', tone: 'red' };
  if (m.minutesLeft !== null && m.minutesLeft < 0) return { label: 'Reply late', tone: 'red' };
  return { label: m.minutesLeft !== null ? `Waiting, ${m.minutesLeft} min left` : 'Waiting for reply', tone: 'amber' };
}

export function inspectionTone(i: Inspection): { label: string; tone: Tone } {
  switch (i.status) {
    case 'approved':
      return { label: i.decidedBy === 'human' ? 'Approved by supervisor' : 'Approved by AI', tone: 'green' };
    case 'rejected':
      return { label: 'Not done, redo asked', tone: 'red' };
    case 'needs_review':
      return { label: 'Needs your check', tone: 'amber' };
    case 'checking':
      return { label: 'AI is checking', tone: 'blue' };
    default:
      return { label: 'Waiting for photo', tone: 'grey' };
  }
}

export const ACTIVITY_KINDS: { key: string; label: string; tone: Tone }[] = [
  { key: 'assign', label: 'Room given', tone: 'green' },
  { key: 'move', label: 'Guest moved', tone: 'violet' },
  { key: 'clean', label: 'Cleaning', tone: 'teal' },
  { key: 'repair', label: 'Repair', tone: 'red' },
  { key: 'reply', label: 'Reply', tone: 'blue' },
  { key: 'notice', label: 'Notice', tone: 'amber' },
  { key: 'qa', label: 'Photo check', tone: 'teal' },
  { key: 'manual', label: 'You', tone: 'violet' },
  { key: 'warn', label: 'Warning', tone: 'amber' },
  { key: 'error', label: 'Problem', tone: 'red' },
  { key: 'info', label: 'Info', tone: 'grey' },
];

export function kindOf(key: string) {
  return ACTIVITY_KINDS.find((k) => k.key === key) ?? { key, label: key, tone: 'grey' as Tone };
}

export const PHASE_LABEL: Record<string, string> = {
  starting: 'Starting up',
  waiting: 'Waiting for a day to start',
  catching_up: 'Reading the day so far',
  running: 'Day running',
  finished: 'Day finished',
  stopped: 'Stopped',
};
