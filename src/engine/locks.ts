import { randomInt } from 'node:crypto';
import type { Engine } from './engine.js';
import { who } from './events.js';

export interface DoorCode {
  room: string;
  code: string;
  reason: string;
  /** Hotel minute the code was created. */
  createdAt: number;
  /** Real time it was created; a newer code always has a higher number. */
  version: number;
  /** The guest the code belongs to. Null while the room is empty; the next guest then takes it over. */
  bookingId: string | null;
}

export const DOOR_REASONS: Record<string, string> = {
  lost: 'guest lost the key',
  not_opening: 'door is not opening',
  safety: 'safety reset',
};

const tooEasy = (code: string, room: string): boolean =>
  /^(\d)\1{3}$/.test(code) || '0123456789'.includes(code) || '9876543210'.includes(code) || code.includes(room);

/** A random 4-digit code that is not easy to guess and not one of `avoid`. */
export function newDoorCode(room: string, avoid: Iterable<string> = []): string {
  const used = new Set(avoid);
  for (;;) {
    const code = String(randomInt(10000)).padStart(4, '0');
    if (!used.has(code) && !tooEasy(code, room)) return code;
  }
}

/**
 * Door codes. A reset drops whatever opened the room before and gives it one new 4-digit code.
 * A code ends when its guest leaves the room. Codes are never written to the log.
 * The hotel system has no door-lock function: a real lock would be programmed from reset() and sync().
 */
export class DoorLocks {
  constructor(private readonly engine: Engine) {}

  private occupant(roomId: string): string | null {
    const s = this.engine.state;
    const occ = s.rooms.get(roomId)?.occupiedBy ?? null;
    return occ ? (s.bookingByOccupant(occ)?.id ?? occ) : null;
  }

  reset(roomId: string, reason: string): DoorCode {
    const s = this.engine.state;
    const guest = this.occupant(roomId);
    const entry: DoorCode = {
      room: roomId,
      code: newDoorCode(roomId, [...s.doorCodes.values()].map((d) => d.code)),
      reason,
      createdAt: this.engine.now(),
      version: Math.max(Date.now(), (s.doorCodes.get(roomId)?.version ?? 0) + 1),
      bookingId: guest,
    };
    s.doorCodes.set(roomId, entry);
    this.engine.store.saveDoorCodes(s.doorCodes.values());
    const b = guest ? s.bookings.get(guest) : undefined;
    this.engine.act('manual', `Door lock of room ${roomId} reset (${reason}): the old key no longer works, new 4-digit code created${b ? ` for ${who(b)}` : ''}`);
    return entry;
  }

  /** Called after each room-list update: a code must not outlive the stay of the guest who knows it. */
  sync(): void {
    const s = this.engine.state;
    let changed = false;
    for (const d of s.doorCodes.values()) {
      const guest = this.occupant(d.room);
      if (guest === d.bookingId) continue;
      changed = true;
      if (d.bookingId === null) d.bookingId = guest;
      else {
        s.doorCodes.delete(d.room);
        this.engine.act('info', `Door code of room ${d.room} ended: the guest has left the room`);
      }
    }
    if (changed) this.engine.store.saveDoorCodes(s.doorCodes.values());
  }
}
