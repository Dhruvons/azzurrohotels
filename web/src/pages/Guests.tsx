import { Accessibility, Baby, DoorOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getJson } from '../api';
import { arrivalTone, TYPE_LABEL } from '../labels';
import { useHotel } from '../store';
import type { Arrival } from '../types';
import { Badge, Button, Card, Drawer, Empty, Field, Input, Tabs, useSubmit } from '../ui';

type Tab = 'arriving' | 'staying' | 'moves';

export function Guests() {
  const { data } = useHotel();
  const [tab, setTab] = useState<Tab>('arriving');
  const [pick, setPick] = useState<Arrival | null>(null);
  if (!data) return null;
  const arriving = data.arrivals;

  return (
    <div className="stack">
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { value: 'arriving', label: 'Arriving today', count: arriving.filter((a) => a.state !== 'checked in').length },
          { value: 'staying', label: 'Staying now', count: data.inHouse.length },
          { value: 'moves', label: 'Room moves', count: data.moves.length },
        ]}
      />

      {tab === 'arriving' && (
        <Card flush>
          {arriving.length ? (
            <div className="table-wrap">
              <table className="table responsive">
                <thead>
                  <tr>
                    <th>Arrives</th>
                    <th>Guest</th>
                    <th>Booked</th>
                    <th>What the guest needs</th>
                    <th>Room</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {arriving.map((a) => {
                    const t = arrivalTone(a);
                    const canPick = a.state !== 'checked in' && a.state !== 'left';
                    return (
                      <tr key={a.id} className={a.state === 'waiting' ? 'row-alert' : ''}>
                        <td data-label="Arrives" className="num">
                          {a.arrival}
                          {a.arrival !== a.arrivalPlanned && <div className="cell-sub">booked {a.arrivalPlanned}</div>}
                        </td>
                        <td data-label="Guest">
                          <div className="cell-main">{a.guest || 'Guest'}</div>
                          <div className="cell-sub">{a.id}</div>
                        </td>
                        <td data-label="Booked">
                          <span className="inline-icons">
                            {TYPE_LABEL[a.type]}
                            {a.stepFree && <Accessibility size={14} aria-label="Needs step-free access" />}
                            {a.children > 0 && (
                              <span className="muted small">
                                <Baby size={14} aria-hidden /> {a.children}
                              </span>
                            )}
                          </span>
                        </td>
                        <td data-label="Needs" className="cell-wrap">
                          {a.comment ? (
                            <>
                              <div className="quote">"{a.comment}"</div>
                              <div className="cell-sub">{a.wish === 'no room impact' ? 'No effect on the room' : a.wish}</div>
                            </>
                          ) : (
                            <span className="muted">No comment</span>
                          )}
                        </td>
                        <td data-label="Room" className="num strong">
                          {a.room ?? '–'}
                        </td>
                        <td data-label="Status">
                          <Badge tone={t.tone}>{t.label}</Badge>
                        </td>
                        <td className="cell-action">
                          {canPick && (
                            <Button size="sm" variant={a.state === 'waiting' ? 'primary' : 'secondary'} onClick={() => setPick(a)}>
                              {a.room ? 'Change room' : 'Choose room'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon={<DoorOpen size={22} />} title="No arrivals to show">
              Bookings appear here as soon as the hotel system sends them.
            </Empty>
          )}
        </Card>
      )}

      {tab === 'staying' && (
        <Card flush>
          {data.inHouse.length ? (
            <div className="table-wrap">
              <table className="table responsive">
                <thead>
                  <tr>
                    <th>Room</th>
                    <th>Guest</th>
                    <th>Room type</th>
                    <th>Leaves at</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.inHouse]
                    .sort((a, b) => Number(a.room) - Number(b.room))
                    .map((g) => (
                      <tr key={g.id}>
                        <td data-label="Room" className="num strong">
                          {g.room}
                        </td>
                        <td data-label="Guest">
                          <div className="cell-main">{g.guest || 'Guest'}</div>
                          <div className="cell-sub">{g.id}</div>
                        </td>
                        <td data-label="Room type">
                          <span className="inline-icons">
                            {TYPE_LABEL[g.type]}
                            {g.stepFree && <Accessibility size={14} aria-label="Needs step-free access" />}
                          </span>
                        </td>
                        <td data-label="Leaves at" className="num">
                          {g.checkoutDue}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="No guests are staying right now" />
          )}
        </Card>
      )}

      {tab === 'moves' && (
        <Card flush>
          {data.moves.length ? (
            <ul className="list">
              {[...data.moves].reverse().map((m, i) => (
                <li key={i} className="list-row">
                  <span className="num muted">{m.atLabel}</span>
                  <div>
                    <div className="cell-main">
                      {m.guest || m.bookingId}: room {m.from} to {m.to}
                    </div>
                    <div className="cell-sub">{m.reason.replace(/^(operator|notice):\s*/i, '')}</div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No guest has been moved today">Guests are only moved when a notice or a problem in their room makes it necessary.</Empty>
          )}
        </Card>
      )}

      <ChooseRoom arrival={pick} onClose={() => setPick(null)} />
    </div>
  );
}

const FIT: Record<number, { label: string; tone: 'green' | 'amber' | 'red' }> = {
  0: { label: 'Fits the booking and all wishes', tone: 'green' },
  1: { label: 'Fits the booking, misses a wish', tone: 'amber' },
  2: { label: 'Compromise', tone: 'red' },
};

function ChooseRoom({ arrival, onClose }: { arrival: Arrival | null; onClose: () => void }) {
  const { act, data } = useHotel();
  const [options, setOptions] = useState<{ room: string; relax: number }[] | null>(null);
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    setOptions(null);
    setChoice('');
    setReason('');
    if (!arrival) return;
    getJson<{ room: string; relax: number }[]>(`/api/suggest?booking=${encodeURIComponent(arrival.id)}`)
      .then((o) => {
        setOptions(o);
        if (o[0]) setChoice(o[0].room);
      })
      .catch(() => setOptions([]));
  }, [arrival]);
  const form = useSubmit(() => act('assign', { booking_id: arrival?.id, room: choice, reason: reason || 'chosen on the dashboard' }), onClose);
  if (!arrival) return null;

  return (
    <Drawer
      open
      title={`Room for ${arrival.guest || arrival.id}`}
      subtitle={`${TYPE_LABEL[arrival.type]} room, arriving ${arrival.arrival}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={form.busy} disabled={!choice} onClick={() => form.submit()}>
            Give room {choice}
          </Button>
        </>
      }
    >
      <dl className="details">
        <div>
          <dt>Needs</dt>
          <dd>{arrival.need || 'Nothing special'}</dd>
        </div>
        {arrival.comment && (
          <div>
            <dt>Comment</dt>
            <dd>"{arrival.comment}"</dd>
          </div>
        )}
      </dl>
      <h3 className="section-label">Rooms that work, best first</h3>
      {options === null ? (
        <p className="muted">Finding rooms…</p>
      ) : options.length ? (
        <div className="options" role="radiogroup">
          {options.map((o) => {
            const r = data?.rooms.find((x) => x.id === o.room);
            const fit = FIT[o.relax] ?? FIT[2];
            return (
              <label key={o.room} className={`option ${choice === o.room ? 'selected' : ''}`}>
                <input type="radio" name="room" value={o.room} checked={choice === o.room} onChange={() => setChoice(o.room)} />
                <span className="option-no">{o.room}</span>
                <span className="option-body">
                  <span>
                    {r ? `${TYPE_LABEL[r.type]}, floor ${r.floor}` : ''}
                    {r && !r.clean ? ', needs cleaning first' : ''}
                  </span>
                  <Badge tone={fit.tone}>{fit.label}</Badge>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <p className="muted">No free room fits this booking right now. A room becomes free when a guest leaves or a cleaner finishes.</p>
      )}
      <Field label="Note for the log (optional)">{(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this room?" />}</Field>
    </Drawer>
  );
}
