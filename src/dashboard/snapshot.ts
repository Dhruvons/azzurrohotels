import { needOf, describeNeed } from '../domain/suitability.js';
import { formatClock } from '../domain/time.js';
import type { Engine } from '../engine/engine.js';
import { who } from '../engine/events.js';

/** A JSON picture of the hotel for the dashboard (sent a few times a second over SSE). */
export function snapshot(engine: Engine) {
  const s = engine.state;
  const now = engine.now();
  const alloc = engine.allocator;
  const activeRepairs = s.repairJobs.filter((j) => j.status === 'dispatched');
  const qaLatest = new Map<string, string>();
  for (const i of engine.qa.inspections) qaLatest.set(i.room, i.status);

  const rooms = [...s.rooms.values()]
    .sort((a, b) => a.number - b.number)
    .map((r) => {
      const occ = r.occupiedBy ? s.bookingByOccupant(r.occupiedBy) : undefined;
      const held = s.heldBy(r.id);
      const blk = s.blocks.get(r.id);
      const since = s.dirtySince.get(r.id) ?? null;
      const door = s.doorCodes.get(r.id);
      return {
        id: r.id,
        floor: r.floor,
        type: r.type,
        occupiedBy: r.occupiedBy,
        guest: occ ? occ.guest || occ.id : r.occupiedBy,
        bookingId: occ?.id ?? null,
        checkoutDue: occ?.checkoutDue != null ? formatClock(occ.checkoutDue) : null,
        clean: r.clean,
        cleanerInside: r.cleanerInside,
        dirtySince: since !== null && !r.clean ? formatClock(since) : null,
        cleanBy: since !== null && !r.clean ? formatClock(since + 240) : null,
        overdue: since !== null && !r.clean && now > since + 240,
        blocked: blk && s.isBlocked(r.id, now) ? { reason: blk.reason, evacuate: blk.evacuate, until: blk.until !== null ? formatClock(blk.until) : null } : null,
        reserved: s.reserved.get(r.id)?.reason ?? null,
        heldFor: held ? { id: held.id, guest: held.guest, arrival: formatClock(alloc.needTime(held, now)) } : null,
        repairing: activeRepairs.some((j) => j.room === r.id),
        repairQueued: s.repairJobs.some((j) => j.room === r.id && j.status === 'queued'),
        qa: qaLatest.get(r.id) ?? null,
        // The code itself is only sent when reception asks for it (show_door_code).
        door: door ? { createdAt: formatClock(door.createdAt), reason: door.reason, version: door.version } : null,
      };
    });

  const bookings = [...s.bookings.values()];
  const arrivals = bookings
    .filter((b) => (b.status === 'expected' && b.arrivedAt === null) || s.isWaiting(b) || (b.arrivedAt !== null && b.checkedInAt !== null && now - b.checkedInAt < 90))
    .filter((b) => b.status !== 'cancelled')
    .sort((a, b) => alloc.needTime(a, now) - alloc.needTime(b, now))
    .map((b) => {
      const need = needOf(b);
      const waiting = s.isWaiting(b);
      const inRoom = s.isStayingGuest(b) ? s.roomOfGuest(b) : undefined;
      const held = b.room ? s.rooms.get(b.room) : undefined;
      return {
        id: b.id,
        guest: b.guest,
        type: b.roomType,
        stepFree: b.stepFree,
        children: b.children,
        arrival: formatClock(alloc.needTime(b, now)),
        arrivalPlanned: formatClock(b.arrivalTime),
        comment: b.comment,
        wish: b.commentReq?.affectsRoom ? b.commentReq.summary : b.comment ? 'no room impact' : '',
        wishSource: b.commentReqSource,
        need: describeNeed(need),
        room: inRoom?.id ?? b.room,
        state: b.lostAt !== null ? 'left' : inRoom ? 'checked in' : waiting ? 'waiting' : held && alloc.available(held, b, now) ? 'room ready' : 'planning',
        waitedMin: waiting && b.arrivedAt !== null ? Math.round(now - b.arrivedAt) : null,
      };
    });

  const inHouse = bookings
    .filter((b) => s.isStayingGuest(b) && b.status === 'staying' && s.roomOfGuest(b))
    .map((b) => ({ id: b.id, guest: b.guest, room: s.roomOfGuest(b)?.id ?? null, checkoutDue: formatClock(b.checkoutDue), type: b.roomType, stepFree: b.stepFree }));

  const messages = [...s.messages.values()]
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, 60)
    .map((m) => {
      const b = m.bookingId ? s.bookings.get(m.bookingId) : undefined;
      const limit = m.triage?.safety ? 30 : 120;
      return {
        id: m.id,
        guest: who(b),
        text: m.text,
        receivedAt: formatClock(m.receivedAt),
        status: m.status,
        topics: m.triage?.topics ?? [],
        escalate: m.triage?.escalate ?? false,
        source: m.triage?.source ?? null,
        reply: m.reply,
        repliedAt: formatClock(m.repliedAt),
        tookMin: m.repliedAt !== null ? Math.round(m.repliedAt - m.receivedAt) : null,
        limitMin: limit,
        minutesLeft: m.status === 'replied' ? null : Math.round(m.receivedAt + limit - now),
        error: m.error,
      };
    });

  let cleaningPlan: { room: string; latestStart: string; reason: string; late: boolean }[] = [];
  try {
    cleaningPlan = engine.housekeeping.plan(now).map((p) => ({ room: p.room, latestStart: formatClock(p.latestStart), reason: p.reason, late: p.latestStart < now }));
  } catch {
    cleaningPlan = [];
  }

  return {
    phase: engine.phase,
    statusText: engine.statusText,
    day: engine.dayNumber,
    hotelTime: formatClock(now),
    hotelMinutes: now,
    clockRate: Math.round(engine.clock.rate * 100) / 100,
    autopilot: engine.cfg.autopilot,
    paused: s.paused,
    dryRun: engine.cfg.dryRun,
    ai: {
      available: engine.ai.available,
      description: engine.ai.description,
      ...engine.ai.stats,
      providers: engine.ai.providers.map((p) => ({
        label: p.label,
        model: p.model,
        visionModel: p.visionModel,
        off: p.disabled,
        pausedSeconds: Math.max(0, Math.round((p.coolUntil - Date.now()) / 1000)),
        calls: p.calls,
        ok: p.okCalls,
      })),
    },
    api: {
      base: engine.cfg.apiBase,
      rps: engine.api.recentRps,
      queue: engine.api.queueLength,
      ...engine.api.stats,
    },
    staff: {
      cleaners: s.cleanersTotal,
      cleanersBusy: engine.housekeeping.busyCount(),
      repairStaff: s.repairStaff,
      repairBusy: activeRepairs.length,
      repairUntil: s.repairStaffUntil !== null ? formatClock(s.repairStaffUntil) : null,
    },
    rooms,
    arrivals,
    inHouse,
    messages,
    cleaningPlan,
    repairs: s.repairJobs
      .slice(-25)
      .reverse()
      .map((j) => ({
        ...j,
        createdAtLabel: formatClock(j.createdAt),
        deadlineLabel: formatClock(j.deadline),
        dispatchedAtLabel: formatClock(j.dispatchedAt),
      })),
    notices: s.notices.map((n) => ({
      id: n.id,
      text: n.text,
      receivedAt: formatClock(n.receivedAt),
      deadline: formatClock(n.deadline),
      minutesLeft: n.deadline !== null ? Math.round(n.deadline - now) : null,
      realSecondsLeft: n.deadline !== null ? engine.clock.realSecondsUntil(n.deadline) : null,
      status: n.status,
      summary: n.summary,
      planSource: n.planSource,
      steps: n.steps,
      completedAt: formatClock(n.completedAt),
      history: n.history,
    })),
    moves: s.moves.map((m) => ({ ...m, atLabel: formatClock(m.at) })),
    alerts: s.alerts.slice(-15).reverse().map((a) => ({ ...a, atLabel: formatClock(a.at) })),
    activity: s.activity
      .slice(-150)
      .reverse()
      .map((a) => ({ at: formatClock(a.at), kind: a.kind, text: a.text })),
    qa: {
      summary: engine.qa.summary(),
      active: engine.qa.active,
      gate: engine.cfg.qa.gateRooms,
      inspections: engine.qa.inspections
        .slice(-30)
        .reverse()
        .map((i) => ({
          ...i,
          createdAtLabel: formatClock(i.createdAt),
          updatedAtLabel: formatClock(i.updatedAt),
        })),
    },
    counters: s.counters,
    report: engine.lastReport ? { headline: engine.lastReport.headline, path: engine.lastReportPath } : null,
  };
}

export type Snapshot = ReturnType<typeof snapshot>;
