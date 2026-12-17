import { CircleCheck, Circle, CircleAlert, Hand, Megaphone, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useHotel } from '../store';
import type { Notice } from '../types';
import { Badge, Button, Card, Drawer, Empty, Field, Input, Textarea, useSubmit } from '../ui';

/** Step details are partly internal markers; show them in plain words. */
function stepDetail(detail: string): string {
  if (!detail) return '';
  if (detail === 'evacuate') return 'Guests in these rooms are moved to other suitable rooms.';
  const m = detail.match(/^clean at notice: (.+)$/);
  if (m) return `Already clean when the notice arrived: ${m[1].split(',').join(', ')}.`;
  return detail;
}

const STATUS = {
  interpreting: { label: 'Reading the notice', tone: 'blue' },
  active: { label: 'In progress', tone: 'amber' },
  done: { label: 'Done', tone: 'green' },
  needs_operator: { label: 'Needs your decision', tone: 'red' },
} as const;

export function Notices() {
  const { data } = useHotel();
  const [adding, setAdding] = useState(false);
  if (!data) return null;
  const list = [...data.notices].reverse();

  return (
    <div className="stack">
      <div className="toolbar">
        <p className="muted">When a notice arrives, the autopilot turns it into steps (close rooms, move guests, clean, change staff) and works through them before the deadline.</p>
        <Button icon={<Plus size={15} />} onClick={() => setAdding(true)}>
          Enter a notice
        </Button>
      </div>
      {list.length ? (
        list.map((n) => <NoticeCard key={n.id} n={n} />)
      ) : (
        <Card>
          <Empty icon={<Megaphone size={22} />} title="No notices today">
            Notices from management appear here with their plan and deadline.
          </Empty>
        </Card>
      )}
      <AddNotice open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

function NoticeCard({ n }: { n: Notice }) {
  const { act } = useHotel();
  const [instruction, setInstruction] = useState('');
  const replan = useSubmit(() => act('notice_replan', { notice_id: n.id, instruction }), () => setInstruction(''));
  const s = STATUS[n.status];
  const done = n.steps.filter((x) => x.status === 'done').length;
  const due =
    n.status === 'done'
      ? `Finished at ${n.completedAt}`
      : n.minutesLeft === null
        ? 'No deadline given'
        : n.minutesLeft >= 0
          ? `Due ${n.deadline}, ${n.minutesLeft} hotel min left${n.realSecondsLeft !== null ? ` (about ${Math.max(0, Math.round(n.realSecondsLeft))} s real time)` : ''}`
          : `Deadline ${n.deadline} has passed`;

  return (
    <Card
      title={
        <span className="title-row">
          Notice received {n.receivedAt} <Badge tone={s.tone}>{s.label}</Badge>
        </span>
      }
      description={due}
    >
      <blockquote className="notice-text">{n.text}</blockquote>
      {n.summary && (
        <p className="muted">
          <strong>Plan:</strong> {/^rules reading/i.test(n.summary) ? `${n.steps.length} step(s), listed below.` : n.summary} {n.planSource && <span className="small">({n.planSource === 'ai' ? 'planned by AI, checked by rules' : n.planSource === 'operator' ? 'changed on your instruction' : 'planned by built-in rules'})</span>}
        </p>
      )}

      {n.steps.length > 0 && (
        <>
          <div className="progress-head">
            <h3 className="section-label">Steps</h3>
            <span className="muted small">
              {done} of {n.steps.length} done
            </span>
          </div>
          <div className="progress">
            <div style={{ width: `${(done / n.steps.length) * 100}%` }} />
          </div>
          <ol className="steps">
            {n.steps.map((st) => (
              <li key={st.id} className={`step step-${st.status}`}>
                {st.status === 'done' ? <CircleCheck size={18} /> : st.status === 'failed' ? <CircleAlert size={18} /> : st.status === 'manual' ? <Hand size={18} /> : <Circle size={18} />}
                <div>
                  <span className="step-label">{st.label}</span>
                  {stepDetail(st.detail) && <span className="cell-sub">{stepDetail(st.detail)}</span>}
                  {st.status === 'manual' && <span className="cell-sub">The autopilot cannot do this by itself. Do it, then mark it done.</span>}
                </div>
                {st.status !== 'done' && n.status !== 'done' && (
                  <Button size="sm" variant="ghost" onClick={() => act('notice_step_done', { notice_id: n.id, step_id: st.id })}>
                    Mark done
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </>
      )}

      {n.status !== 'done' && (
        <form className="inline-form" onSubmit={replan.submit}>
          <Field label="Plan looks wrong? Tell the autopilot what to change" hint='For example: "only rooms 203 and 204, not the whole floor"'>
            {(id) => (
              <div className="input-row">
                <Input id={id} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Optional instruction" />
                <Button type="submit" icon={<RefreshCw size={15} />} busy={replan.busy}>
                  Plan again
                </Button>
              </div>
            )}
          </Field>
        </form>
      )}
    </Card>
  );
}

function AddNotice({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { act } = useHotel();
  const [text, setText] = useState('');
  const form = useSubmit(
    () => act('notice_add', { text }),
    () => {
      setText('');
      onClose();
    },
  );
  return (
    <Drawer
      open={open}
      title="Enter a notice"
      subtitle="For instructions that reach you another way, such as a phone call from management."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={form.busy} disabled={!text.trim()} onClick={() => form.submit()}>
            Add and plan
          </Button>
        </>
      }
    >
      <form className="form" onSubmit={form.submit}>
        <Field label="Notice text" hint="Write it as management said it, including any times and room numbers.">
          {(id) => <Textarea id={id} rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Rooms 301 and 302 must be empty by 15:00 for a pipe repair." />}
        </Field>
      </form>
    </Drawer>
  );
}
