import { formatClock } from '../domain/time.js';
import type { RepairJob } from '../domain/types.js';
import type { Engine } from './engine.js';

const REPAIR_MINUTES = 45;

/**
 * One repair person, 45 minutes per job, each fault must get a visit within 2 hours.
 * Jobs that could hurt someone go first; then earliest deadline first. Two reports about the
 * same room become one visit.
 */
export class Maintenance {
  constructor(private readonly engine: Engine) {}

  enqueue(roomId: string, reason: string, createdAt: number, urgent: boolean, source: string, deadline?: number): RepairJob {
    const s = this.engine.state;
    const existing = s.repairJobs.find((j) => j.room === roomId && j.status === 'queued');
    if (existing) {
      existing.urgent ||= urgent;
      existing.deadline = Math.min(existing.deadline, deadline ?? createdAt + 120);
      if (!existing.reason.includes(reason)) existing.reason += `; ${reason}`;
      this.engine.store.saveRepairs(s.repairJobs);
      return existing;
    }
    const job: RepairJob = {
      id: `R${s.repairJobs.length + 1}`,
      room: roomId,
      reason,
      createdAt,
      deadline: deadline ?? createdAt + 120,
      urgent,
      status: 'queued',
      dispatchedAt: null,
      finishedAt: null,
      source,
      attempts: 0,
    };
    s.repairJobs.push(job);
    this.engine.store.saveRepairs(s.repairJobs);
    this.engine.act('repair', `Repair queued for room ${roomId}: ${reason}${urgent ? ' (URGENT - safety)' : ''} - visit by ${formatClock(job.deadline)}`);
    return job;
  }

  async tick(now: number): Promise<void> {
    const s = this.engine.state;
    if (s.repairStaffUntil !== null && now >= s.repairStaffUntil) {
      s.repairStaff = s.defaultRepairStaff;
      s.repairStaffUntil = null;
      this.engine.act('info', `Repair staff back to ${s.repairStaff}`);
    }
    for (const j of s.repairJobs) {
      if (j.status === 'dispatched' && j.dispatchedAt !== null && now - j.dispatchedAt > REPAIR_MINUTES + 25) {
        j.status = 'done';
        j.finishedAt = j.dispatchedAt + REPAIR_MINUTES;
      }
    }
    const busy = s.repairJobs.filter((j) => j.status === 'dispatched').length;
    if (busy >= s.repairStaff) return;
    const job = s.repairJobs
      .filter((j) => j.status === 'queued' && !s.onCooldown(`repair:${j.id}`))
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.deadline - b.deadline)[0];
    if (!job) return;
    const room = s.rooms.get(job.room);
    if (!room) {
      job.status = 'failed';
      return;
    }
    const res = await this.engine.repair(room, job.reason);
    if (res.ok) {
      job.status = 'dispatched';
      job.dispatchedAt = now;
      this.engine.store.saveRepairs(s.repairJobs);
      return;
    }
    job.attempts++;
    if (res.busy) {
      s.setCooldown(`repair:${job.id}`, 3000);
      return;
    }
    if (job.attempts >= 5) {
      job.status = 'failed';
      this.engine.act('error', `Could not send the repair person to room ${job.room} after ${job.attempts} tries: ${res.error}. Please send someone by hand.`);
      s.alert(now, `Repair for room ${job.room} could not be dispatched - please send someone by hand`, 'critical');
    } else s.setCooldown(`repair:${job.id}`, 4000);
  }
}
