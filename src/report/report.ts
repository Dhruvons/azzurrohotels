import fs from 'node:fs';
import path from 'node:path';
import { hardViolations, needOf } from '../domain/suitability.js';
import { formatClock } from '../domain/time.js';
import type { MoveRecord } from '../domain/types.js';
import type { Engine } from '../engine/engine.js';
import { who } from '../engine/events.js';

export interface DayReport {
  generatedAt: string;
  hotelTime: string;
  headline: string[];
  arrivals: { total: number; servedWithin30: number; readyOnArrival: number; lost: number; avgWaitMin: number | null };
  comments: { withWishes: number; honoured: number; details: { guest: string; wish: string; room: string | null; ok: boolean }[] };
  cleaning: { dispatched: number; finished: number; within4h: number; overdueNow: string[]; longestDirtyMin: number | null };
  messages: {
    total: number;
    replied: number;
    withinSla: number;
    escalated: number;
    failed: number;
    byTopic: Record<string, number>;
    escalations: { guest: string; text: string; topics: string[] }[];
  };
  repairs: { total: number; dispatched: number; onTime: number; open: number };
  notices: { text: string; deadline: string; completedAt: string; onTime: boolean | null; steps: { label: string; status: string }[] }[];
  moves: MoveRecord[];
  qa: { awaiting: number; reviewQueue: number; approved: number; rejected: number; aiApproved: number; humanDecided: number };
  api: { requests: number; errors: number; retries: number; rateLimited: number; timeouts: number };
  ai: { provider: string; calls: number; ok: number; failures: number; avgMs: number };
}

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : 'n/a');

export function buildReport(engine: Engine): DayReport {
  const s = engine.state;
  const now = engine.now();

  const arrived = [...s.bookings.values()].filter((b) => b.arrivedAt !== null);
  const served = arrived.filter((b) => b.checkedInAt !== null && b.checkedInAt - (b.arrivedAt ?? 0) <= 30);
  const ready = arrived.filter((b) => b.checkedInAt !== null && b.checkedInAt - (b.arrivedAt ?? 0) <= 2);
  const waits = arrived.filter((b) => b.checkedInAt !== null).map((b) => Math.max(0, (b.checkedInAt ?? 0) - (b.arrivedAt ?? 0)));

  const wishes = [...s.bookings.values()].filter((b) => b.commentReq?.affectsRoom && b.status !== 'cancelled' && (b.arrivedAt !== null || b.room));
  const commentDetails = wishes.map((b) => {
    const r = s.roomOfGuest(b) ?? (b.room ? s.rooms.get(b.room) : undefined);
    return {
      guest: who(b),
      wish: b.commentReq?.summary || b.comment,
      room: r?.id ?? null,
      ok: !!r && hardViolations(r, needOf(b), 0).length === 0,
    };
  });

  const finishedCleans = s.cleanings.filter((c) => c.finishedAt !== null);
  const within4h = finishedCleans.filter((c) => (c.finishedAt ?? 0) - (c.dirtySince ?? c.startedAt) <= 240);
  const dirtyDurations = finishedCleans.map((c) => (c.finishedAt ?? 0) - (c.dirtySince ?? c.startedAt));
  const overdueNow = [...s.rooms.values()]
    .filter((r) => !r.clean && !r.occupiedBy && (s.dirtySince.get(r.id) ?? now) + 240 < now)
    .map((r) => r.id);

  const msgs = [...s.messages.values()];
  const replied = msgs.filter((m) => m.status === 'replied' && m.repliedAt !== null);
  const withinSla = replied.filter((m) => (m.repliedAt ?? 0) - m.receivedAt <= (m.triage?.safety ? 30 : 120));
  const byTopic: Record<string, number> = {};
  for (const m of msgs) for (const t of m.triage?.topics ?? []) byTopic[t] = (byTopic[t] ?? 0) + 1;
  const escalations = msgs
    .filter((m) => m.triage?.escalate)
    .map((m) => ({ guest: who(m.bookingId ? s.bookings.get(m.bookingId) : undefined), text: m.text, topics: m.triage?.topics ?? [] }));

  const jobs = s.repairJobs;
  const dispatched = jobs.filter((j) => j.dispatchedAt !== null);

  const report: DayReport = {
    generatedAt: new Date().toISOString(),
    hotelTime: formatClock(now),
    headline: [],
    arrivals: {
      total: arrived.length,
      servedWithin30: served.length,
      readyOnArrival: ready.length,
      lost: arrived.filter((b) => b.lostAt !== null).length,
      avgWaitMin: waits.length ? Math.round((waits.reduce((a, b) => a + b, 0) / waits.length) * 10) / 10 : null,
    },
    comments: { withWishes: wishes.length, honoured: commentDetails.filter((d) => d.ok).length, details: commentDetails },
    cleaning: {
      dispatched: s.cleanings.length,
      finished: finishedCleans.length,
      within4h: within4h.length,
      overdueNow,
      longestDirtyMin: dirtyDurations.length ? Math.round(Math.max(...dirtyDurations)) : null,
    },
    messages: {
      total: msgs.length,
      replied: replied.length,
      withinSla: withinSla.length,
      escalated: msgs.filter((m) => m.triage?.escalate && m.status === 'replied').length,
      failed: msgs.filter((m) => m.status === 'failed').length,
      byTopic,
      escalations,
    },
    repairs: {
      total: jobs.length,
      dispatched: dispatched.length,
      onTime: dispatched.filter((j) => (j.dispatchedAt ?? 0) <= j.deadline).length,
      open: jobs.filter((j) => j.status === 'queued').length,
    },
    notices: s.notices.map((n) => ({
      text: n.text,
      deadline: formatClock(n.deadline),
      completedAt: formatClock(n.completedAt),
      onTime: n.completedAt === null ? null : n.deadline === null || n.completedAt <= n.deadline,
      steps: n.steps.map((st) => ({ label: st.label, status: st.status })),
    })),
    moves: s.moves,
    qa: engine.qa.summary(),
    api: {
      requests: engine.api.stats.requests,
      errors: engine.api.stats.errors,
      retries: engine.api.stats.retries,
      rateLimited: engine.api.stats.rateLimited,
      timeouts: engine.api.stats.timeouts,
    },
    ai: {
      provider: engine.ai.description,
      calls: engine.ai.stats.calls,
      ok: engine.ai.stats.ok,
      failures: engine.ai.stats.failures,
      avgMs: Math.round(engine.ai.stats.avgMs),
    },
  };
  report.headline = [
    `Arrivals: ${report.arrivals.servedWithin30}/${report.arrivals.total} got a room in time (${report.arrivals.readyOnArrival} instantly), ${report.arrivals.lost} left`,
    `Guest wishes: ${report.comments.honoured}/${report.comments.withWishes} honoured`,
    `Cleaning: ${report.cleaning.within4h}/${report.cleaning.finished} within 4h, ${report.cleaning.overdueNow.length} overdue now`,
    `Messages: ${report.messages.withinSla}/${report.messages.total} answered in time, ${report.messages.escalated} escalated`,
    `Repairs: ${report.repairs.onTime}/${report.repairs.total} visited within 2h`,
    `Notices: ${report.notices.filter((n) => n.onTime).length}/${report.notices.length} handled before the deadline`,
    `Moves: ${report.moves.length}`,
  ];
  return report;
}

export function reportMarkdown(r: DayReport): string {
  const lines: string[] = [];
  lines.push(`# Day report - hotel time ${r.hotelTime}`, '', `_Generated ${r.generatedAt}_`, '');
  lines.push('## Summary', '', ...r.headline.map((h) => `- ${h}`), '');
  lines.push('## Arrivals', '');
  lines.push(`| Arrived | Room within 30 min | Room ready on arrival | Left without room | Average wait |`, `|---|---|---|---|---|`);
  lines.push(
    `| ${r.arrivals.total} | ${r.arrivals.servedWithin30} (${pct(r.arrivals.servedWithin30, r.arrivals.total)}) | ${r.arrivals.readyOnArrival} | ${r.arrivals.lost} | ${r.arrivals.avgWaitMin ?? 'n/a'} min |`,
    '',
  );
  lines.push('## Guest wishes from booking comments', '');
  if (r.comments.details.length) {
    lines.push('| Guest | Wish | Room | Honoured |', '|---|---|---|---|');
    for (const d of r.comments.details) lines.push(`| ${d.guest} | ${d.wish} | ${d.room ?? '-'} | ${d.ok ? 'yes' : 'no'} |`);
  } else lines.push('No comments affected room choice.');
  lines.push('', '## Housekeeping', '');
  lines.push(
    `- Cleanings sent: ${r.cleaning.dispatched}, finished: ${r.cleaning.finished}, within 4 hours: ${r.cleaning.within4h} (${pct(r.cleaning.within4h, r.cleaning.finished)})`,
    `- Longest a room stayed dirty: ${r.cleaning.longestDirtyMin ?? 'n/a'} min`,
    `- Overdue right now: ${r.cleaning.overdueNow.join(', ') || 'none'}`,
    '',
  );
  lines.push('## Guest messages', '');
  lines.push(
    `- Received ${r.messages.total}, answered ${r.messages.replied}, inside the time limit ${r.messages.withinSla} (${pct(r.messages.withinSla, r.messages.total)}), failed ${r.messages.failed}`,
    `- Topics: ${Object.entries(r.messages.byTopic)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || 'none'}`,
    '',
  );
  if (r.messages.escalations.length) {
    lines.push('### For the duty manager (escalated)', '', '| Guest | Topics | Message |', '|---|---|---|');
    for (const e of r.messages.escalations) lines.push(`| ${e.guest} | ${e.topics.join(', ')} | ${e.text.replace(/\|/g, '/')} |`);
    lines.push('');
  }
  lines.push('## Repairs', '', `- Jobs ${r.repairs.total}, visited ${r.repairs.dispatched}, within 2 hours ${r.repairs.onTime}, still open ${r.repairs.open}`, '');
  lines.push('## Notices', '');
  if (!r.notices.length) lines.push('No notice today.');
  for (const n of r.notices) {
    lines.push(`> ${n.text}`, '', `Deadline ${n.deadline} - completed ${n.completedAt} - ${n.onTime === null ? 'NOT completed' : n.onTime ? 'on time' : 'late'}`, '');
    for (const st of n.steps) lines.push(`- [${st.status === 'done' ? 'x' : ' '}] ${st.label}`);
    lines.push('');
  }
  lines.push('## Guest moves', '');
  if (!r.moves.length) lines.push('No guest was moved.');
  for (const m of r.moves) lines.push(`- ${formatClock(m.at)} ${m.guest} (${m.bookingId}) ${m.from} → ${m.to}: ${m.reason}`);
  lines.push('', '## Photo checks (AI + supervisor)', '');
  lines.push(
    `- Approved ${r.qa.approved} (${r.qa.aiApproved} by AI), sent back ${r.qa.rejected}, waiting for a supervisor ${r.qa.reviewQueue}, waiting for a photo ${r.qa.awaiting}`,
    '',
  );
  lines.push('## System health', '');
  lines.push(
    `- Hotel API: ${r.api.requests} requests, ${r.api.errors} errors, ${r.api.retries} retries, ${r.api.rateLimited} rate-limited, ${r.api.timeouts} timeouts`,
    `- AI: ${r.ai.provider}, ${r.ai.calls} calls, ${r.ai.failures} failures, ${r.ai.avgMs} ms average`,
    '',
  );
  return lines.join('\n');
}

export function writeReport(engine: Engine): { file: string; report: DayReport } {
  const report = buildReport(engine);
  const dir = engine.cfg.dirs.reports;
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(dir, `day-${stamp}.md`);
  fs.writeFileSync(file, reportMarkdown(report));
  fs.writeFileSync(file.replace(/\.md$/, '.json'), JSON.stringify(report, null, 2));
  return { file, report };
}
