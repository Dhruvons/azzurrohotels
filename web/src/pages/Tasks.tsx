import { BrushCleaning, UserCog, Wrench } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useHotel } from '../store';
import { Badge, Button, Card, Drawer, Empty, Field, Input, Select, Switch, Textarea, useSubmit } from '../ui';

const REPAIR_STATUS = {
  queued: { label: 'Waiting', tone: 'amber' },
  dispatched: { label: 'Repair person on the way', tone: 'blue' },
  done: { label: 'Fixed', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
} as const;

export function Tasks() {
  const { data, act } = useHotel();
  const [staffOpen, setStaffOpen] = useState(false);
  const [faultOpen, setFaultOpen] = useState(false);
  if (!data) return null;
  const st = data.staff;
  const cleanNow = data.rooms.filter((r) => r.cleanerInside).map((r) => r.id);
  const repairNow = data.rooms.filter((r) => r.repairing).map((r) => r.id);

  return (
    <div className="stack">
      <div className="grid-2">
        <Card
          title="Cleaners"
          description="Rooms must be cleaned within 4 hours of a guest leaving. Rooms needed for the next arrivals go first."
          actions={
            <Button size="sm" icon={<UserCog size={15} />} onClick={() => setStaffOpen(true)}>
              Change staff
            </Button>
          }
        >
          <div className="crew">
            {Array.from({ length: Math.max(st.cleaners, 1) }).map((_, i) => {
              const room = cleanNow[i];
              const off = i >= st.cleaners;
              return (
                <div key={i} className={`crew-member ${room ? 'busy' : ''} ${off ? 'off' : ''}`}>
                  <BrushCleaning size={18} />
                  <div>
                    <strong>Cleaner {i + 1}</strong>
                    <span>{off ? 'No cleaner on duty' : room ? `Cleaning room ${room}` : 'Free'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
        <Card
          title="Repair person"
          description="Safety problems first, then the fault that is due soonest."
          actions={
            <Button size="sm" variant="primary" icon={<Wrench size={15} />} onClick={() => setFaultOpen(true)}>
              Report a fault
            </Button>
          }
        >
          <div className="crew">
            {Array.from({ length: Math.max(st.repairStaff, 1) }).map((_, i) => {
              const room = repairNow[i];
              const off = i >= st.repairStaff;
              return (
                <div key={i} className={`crew-member ${room ? 'busy' : ''} ${off ? 'off' : ''}`}>
                  <Wrench size={18} />
                  <div>
                    <strong>Repair {st.repairStaff > 1 ? i + 1 : 'person'}</strong>
                    <span>{off ? `Not available${st.repairUntil ? ` until ${st.repairUntil}` : ''}` : room ? `Working in room ${room}` : 'Free'}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      <Card title="Cleaning plan" description="The order the autopilot will clean rooms in, with the latest time each clean can start and still be on time." flush>
        {data.cleaningPlan.length ? (
          <div className="table-wrap">
            <table className="table responsive">
              <thead>
                <tr>
                  <th>Room</th>
                  <th>Start by</th>
                  <th>Why it matters</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {data.cleaningPlan.map((p) => (
                  <tr key={p.room} className={p.late ? 'row-alert' : ''}>
                    <td data-label="Room" className="num strong">
                      {p.room}
                    </td>
                    <td data-label="Start by" className="num">
                      {p.latestStart} {p.late && <Badge tone="red">Late</Badge>}
                    </td>
                    <td data-label="Why" className="cell-wrap">
                      {p.reason}
                    </td>
                    <td className="cell-action">
                      <Button size="sm" onClick={() => act('clean', { room: p.room })}>
                        Clean now
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<BrushCleaning size={22} />} title="No rooms waiting to be cleaned" />
        )}
      </Card>

      <Card title="Repairs" description="Faults reported by guests, staff, notices or you." flush>
        {data.repairs.length ? (
          <div className="table-wrap">
            <table className="table responsive">
              <thead>
                <tr>
                  <th>Room</th>
                  <th>Problem</th>
                  <th>Reported</th>
                  <th>Fix by</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.repairs.map((j) => {
                  const s = REPAIR_STATUS[j.status];
                  return (
                    <tr key={j.id}>
                      <td data-label="Room" className="num strong">
                        {j.room}
                      </td>
                      <td data-label="Problem" className="cell-wrap">
                        {j.reason.replace(/^(operator|notice):\s*/i, '')} {j.urgent && <Badge tone="red">Urgent</Badge>}
                      </td>
                      <td data-label="Reported" className="num">
                        {j.createdAtLabel}
                      </td>
                      <td data-label="Fix by" className="num">
                        {j.deadlineLabel}
                      </td>
                      <td data-label="Status">
                        <Badge tone={s.tone}>{s.label}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<Wrench size={22} />} title="No repairs today" />
        )}
      </Card>

      <StaffDrawer open={staffOpen} onClose={() => setStaffOpen(false)} />
      <FaultDrawer open={faultOpen} onClose={() => setFaultOpen(false)} />
    </div>
  );
}

function StaffDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, act } = useHotel();
  const [cleaners, setCleaners] = useState(String(data?.staff.cleaners ?? 2));
  const [repair, setRepair] = useState(String(data?.staff.repairStaff ?? 1));
  const [until, setUntil] = useState('');
  useEffect(() => {
    if (!open || !data) return;
    setCleaners(String(data.staff.cleaners));
    setRepair(String(data.staff.repairStaff));
    setUntil('');
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const form = useSubmit(async () => {
    const a = await act('cleaners', { count: Number(cleaners) });
    const b = await act('repair_staff', { count: Number(repair), until: until || null });
    return { ok: a.ok && b.ok };
  }, onClose);
  return (
    <Drawer
      open={open}
      title="Staff on duty"
      subtitle="Use this when someone goes home or is called away. Notices usually change this for you."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={form.busy} onClick={() => form.submit()}>
            Save staff
          </Button>
        </>
      }
    >
      <form className="form" onSubmit={form.submit}>
        <Field label="Cleaners on duty">
          {(id) => (
            <Select id={id} value={cleaners} onChange={(e) => setCleaners(e.target.value)}>
              {[0, 1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Repair staff on duty">
          {(id) => (
            <Select id={id} value={repair} onChange={(e) => setRepair(e.target.value)}>
              {[0, 1, 2].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Repair staff change lasts until (hotel time)" hint="Leave empty if it lasts the rest of the day.">
          {(id) => <Input id={id} type="time" value={until} onChange={(e) => setUntil(e.target.value)} />}
        </Field>
      </form>
    </Drawer>
  );
}

function FaultDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, act } = useHotel();
  const [room, setRoom] = useState('');
  const [reason, setReason] = useState('');
  const [urgent, setUrgent] = useState(false);
  const form = useSubmit(
    () => act('repair', { room, reason, urgent }),
    () => {
      setRoom('');
      setReason('');
      setUrgent(false);
      onClose();
    },
  );
  return (
    <Drawer
      open={open}
      title="Report a fault"
      subtitle="The repair person is sent as soon as they are free."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={urgent ? 'danger' : 'primary'} busy={form.busy} disabled={!room || !reason.trim()} onClick={() => form.submit()}>
            Send repair request
          </Button>
        </>
      }
    >
      <form className="form" onSubmit={form.submit}>
        <Field label="Room">
          {(id) => (
            <Select id={id} value={room} onChange={(e) => setRoom(e.target.value)} required>
              <option value="">Choose a room</option>
              {data?.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.id}
                  {r.guest ? ` (${r.guest})` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="What is wrong?" hint="For example: air conditioning is not cooling">
          {(id) => <Textarea id={id} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required />}
        </Field>
        <Switch checked={urgent} onChange={setUrgent} label="Urgent safety problem" hint="Gas, water leak, electrics, a guest at risk." />
      </form>
    </Drawer>
  );
}
