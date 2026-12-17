import { ArrowUpRight, BellRing, CircleCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { arrivalTone, kindOf, roomStatus, TYPE_LABEL, type Tone } from '../labels';
import { useHotel } from '../store';
import { Badge, Card, Empty, Stat } from '../ui';
import { Legend, RoomTile } from './Rooms';

interface Attention {
  tone: Tone;
  text: string;
  at?: string;
  to: string;
  action: string;
}

export function Overview() {
  const { data } = useHotel();
  const go = useNavigate();
  if (!data) return null;

  const waiting = data.arrivals.filter((a) => a.state === 'waiting');
  const ready = data.rooms.filter((r) => roomStatus(r).key === 'ready' || roomStatus(r).key === 'held').length;
  const unanswered = data.messages.filter((m) => m.status !== 'replied');
  const openRepairs = data.repairs.filter((j) => j.status === 'queued' || j.status === 'dispatched');
  const left = data.arrivals.filter((a) => a.state === 'left').length;

  // Things a person should look at, most urgent first.
  const attention: Attention[] = [];
  for (const a of waiting)
    attention.push({ tone: (a.waitedMin ?? 0) >= 15 ? 'red' : 'amber', text: `${a.guest || a.id} is waiting for a room (${a.waitedMin ?? 0} min). Guests leave after 30 minutes.`, to: '/guests', action: 'Choose a room' });
  for (const n of data.notices.filter((x) => x.status === 'needs_operator'))
    attention.push({ tone: 'red', text: `A notice needs a decision: "${n.text.slice(0, 110)}${n.text.length > 110 ? '…' : ''}"`, at: n.receivedAt, to: '/notices', action: 'Open notice' });
  for (const n of data.notices.filter((x) => x.status === 'active' && x.minutesLeft !== null && x.minutesLeft < 30))
    attention.push({ tone: 'amber', text: `Notice deadline ${n.deadline}: ${n.steps.filter((s) => s.status !== 'done').length} step(s) still open.`, to: '/notices', action: 'See plan' });
  if (data.qa.summary.reviewQueue)
    attention.push({ tone: 'amber', text: `${data.qa.summary.reviewQueue} staff photo(s) need your check. AI was not sure the work is done.`, to: '/photos', action: 'Review photos' });
  for (const m of unanswered.filter((x) => x.error))
    attention.push({ tone: 'red', text: `Reply to ${m.guest} failed: ${m.error}`, at: m.receivedAt, to: '/messages', action: 'Reply yourself' });
  // Critical alerts stay in the log; here only the last half hour, so handled ones drop off.
  const minutes = (hhmm: string) => {
    const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : -Infinity;
  };
  for (const al of data.alerts.filter((x) => x.level === 'critical' && data.hotelMinutes - minutes(x.atLabel) <= 30).slice(0, 4))
    attention.push({ tone: 'red', text: al.text, at: al.atLabel, to: '/activity', action: 'See log' });

  const next = data.arrivals.filter((a) => a.state !== 'checked in' && a.state !== 'left').slice(0, 6);
  const floors = [...new Set(data.rooms.map((r) => r.floor))].sort((a, b) => b - a);

  return (
    <div className="stack">
      <div className="stats">
        <Stat label="Guests waiting for a room" value={waiting.length} tone={waiting.length ? 'red' : 'green'} note={left ? `${left} left without a room today` : 'Nobody has left without a room'} onClick={() => go('/guests')} />
        <Stat label="Rooms ready now" value={`${ready} of ${data.rooms.length}`} note={`${data.rooms.filter((r) => !r.clean && !r.occupiedBy).length} empty rooms need cleaning`} onClick={() => go('/rooms')} />
        <Stat label="Messages without a reply" value={unanswered.length} tone={unanswered.length ? 'amber' : undefined} note={`${data.messages.length} received today`} onClick={() => go('/messages')} />
        <Stat label="Open repairs" value={openRepairs.length} tone={openRepairs.some((j) => j.urgent) ? 'red' : undefined} note={`${data.staff.repairBusy} of ${data.staff.repairStaff} repair staff busy`} onClick={() => go('/tasks')} />
      </div>

      <Card
          title="Room board"
          description={<Legend />}
          actions={
            <button className="link-btn" onClick={() => go('/rooms')}>
              Open rooms <ArrowUpRight size={14} />
            </button>
          }
        >
          <div className="mini-board">
            {floors.map((f) => (
              <div className="mini-floor" key={f}>
                <span className="mini-floor-label">Floor {f}</span>
                <div className="mini-rooms">
                  {data.rooms
                    .filter((r) => r.floor === f)
                    .map((r) => (
                      <RoomTile key={r.id} room={r} medium onClick={() => go('/rooms')} />
                    ))}
                </div>
              </div>
            ))}
          </div>
        </Card>

      <div className="grid-2">
        <Card title="Needs your attention" description="The autopilot handles the rest by itself." flush>
          {attention.length ? (
            <ul className="attention">
              {attention.slice(0, 8).map((a, i) => (
                <li key={i}>
                  <span className={`attention-bar tone-${a.tone}`} />
                  <div>
                    <p>{a.text}</p>
                    {a.at && <span className="muted small">{a.at}</span>}
                  </div>
                  <button className="link-btn" onClick={() => go(a.to)}>
                    {a.action}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<CircleCheck size={22} />} title="Nothing needs you right now">
              Every guest has a room or a plan, and no message is waiting.
            </Empty>
          )}
        </Card>

        <Card
          title="Next arrivals"
          description="Rooms are prepared about an hour before guests arrive."
          actions={
            <button className="link-btn" onClick={() => go('/guests')}>
              All arrivals <ArrowUpRight size={14} />
            </button>
          }
          flush
        >
          {next.length ? (
            <table className="table compact responsive">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Guest</th>
                  <th>Room</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {next.map((a) => {
                  const t = arrivalTone(a);
                  return (
                    <tr key={a.id}>
                      <td data-label="Time" className="num">
                        {a.arrival}
                      </td>
                      <td data-label="Guest">
                        <div className="cell-main">{a.guest || a.id}</div>
                        <div className="cell-sub">{TYPE_LABEL[a.type]} room{a.wish && a.wish !== 'no room impact' ? `, ${a.wish}` : ''}</div>
                      </td>
                      <td data-label="Room" className="num">
                        {a.room ?? '–'}
                      </td>
                      <td data-label="Status">
                        <Badge tone={t.tone}>{t.label}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <Empty title="No more arrivals expected" />
          )}
        </Card>
      </div>


      <div>
        <Card
          title="Latest activity"
          actions={
            <button className="link-btn" onClick={() => go('/activity')}>
              Full log <ArrowUpRight size={14} />
            </button>
          }
          flush
        >
          {data.activity.length ? (
            <ul className="feed">
              {data.activity.slice(0, 9).map((a, i) => {
                const k = kindOf(a.kind);
                return (
                  <li key={i}>
                    <span className="feed-time">{a.at}</span>
                    <span className={`feed-dot tone-${k.tone}`} />
                    <span className="feed-text">{a.text}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty icon={<BellRing size={22} />} title="Nothing has happened yet" />
          )}
        </Card>
      </div>
    </div>
  );
}
