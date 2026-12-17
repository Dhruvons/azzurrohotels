import { Accessibility, Ban, BrushCleaning, KeyRound, Lock, LockOpen, Wrench } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cleanReason, roomStatus, TYPE_LABEL, type RoomStatus } from '../labels';
import { useHotel } from '../store';
import type { Room } from '../types';
import { Badge, Button, Drawer, Field, Input, Select, Switch, Textarea, useSubmit } from '../ui';

const LEGEND: { key: RoomStatus['key'] | 'all'; label: string }[] = [
  { key: 'all', label: 'All rooms' },
  { key: 'ready', label: 'Ready' },
  { key: 'held', label: 'Kept for a guest' },
  { key: 'occupied', label: 'Guest staying' },
  { key: 'dirty', label: 'Needs cleaning' },
  { key: 'cleaning', label: 'Being cleaned' },
  { key: 'repair', label: 'Being repaired' },
  { key: 'closed', label: 'Closed' },
];

/** Small colour key, used above the room board and the room list. */
export function Legend() {
  const items: [string, string][] = [
    ['green', 'Ready'],
    ['violet', 'Kept for guest'],
    ['blue', 'Guest staying'],
    ['amber', 'Needs cleaning'],
    ['teal', 'Being cleaned'],
    ['red', 'Repair or overdue'],
    ['grey', 'Closed'],
  ];
  return (
    <ul className="legend" aria-label="Colour key">
      {items.map(([tone, label]) => (
        <li key={label}>
          <span className={`legend-dot tone-${tone}`} />
          {label}
        </li>
      ))}
    </ul>
  );
}

export function RoomTile({ room, compact, medium, onClick }: { room: Room; compact?: boolean; medium?: boolean; onClick?: () => void }) {
  const st = roomStatus(room);
  if (medium)
    return (
      <button className={`room room-medium tone-${st.tone}`} onClick={onClick} title={`Room ${room.id}: ${st.label}. ${st.detail}`}>
        <span className="room-strip" />
        <span className="room-no">{room.id}</span>
        <span className="room-status">{st.label}</span>
        <span className="room-detail">{room.occupiedBy ? room.guest : room.heldFor ? room.heldFor.guest || room.heldFor.id : st.key === 'dirty' && room.cleanBy ? `By ${room.cleanBy}` : TYPE_LABEL[room.type]}</span>
      </button>
    );
  return (
    <button className={`room ${compact ? 'room-compact' : ''} tone-${st.tone}`} onClick={onClick} title={`Room ${room.id}: ${st.label}. ${st.detail}`}>
      <span className="room-strip" />
      <span className="room-top">
        <span className="room-no">{room.id}</span>
        {!compact && (
          <span className="room-type">
            {TYPE_LABEL[room.type]}
            {room.floor === 1 && <Accessibility size={13} aria-label="Step-free" />}
          </span>
        )}
      </span>
      {!compact && (
        <>
          <span className="room-status">{st.label}</span>
          <span className="room-detail">{st.detail}</span>
          {(room.repairQueued || room.qa === 'needs_review' || room.qa === 'rejected') && (
            <span className="room-flags">
              {room.repairQueued && <Badge tone="red">Repair waiting</Badge>}
              {room.qa === 'needs_review' && <Badge tone="amber">Photo to check</Badge>}
              {room.qa === 'rejected' && <Badge tone="red">Redo cleaning</Badge>}
            </span>
          )}
        </>
      )}
    </button>
  );
}

export function Rooms() {
  const { data } = useHotel();
  const [filter, setFilter] = useState<(typeof LEGEND)[number]['key']>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const rooms = data?.rooms ?? [];
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rooms.length };
    for (const r of rooms) c[roomStatus(r).key] = (c[roomStatus(r).key] ?? 0) + 1;
    return c;
  }, [rooms]);
  if (!data) return null;
  const floors = [...new Set(rooms.map((r) => r.floor))].sort((a, b) => b - a);
  const shown = (r: Room) => filter === 'all' || roomStatus(r).key === filter;
  const open = rooms.find((r) => r.id === openId) ?? null;

  return (
    <div className="stack">
      <div className="chips" role="group" aria-label="Filter rooms">
        {LEGEND.map((l) => (
          <button key={l.key} className={`chip ${filter === l.key ? 'active' : ''}`} onClick={() => setFilter(l.key)} disabled={l.key !== 'all' && !counts[l.key]}>
            {l.key !== 'all' && <span className={`chip-dot tone-${roomStatus(sample(l.key)).tone}`} />}
            {l.label}
            <span className="chip-count">{counts[l.key] ?? 0}</span>
          </button>
        ))}
      </div>
      <Legend />

      {floors.map((f) => {
        const list = rooms.filter((r) => r.floor === f && shown(r));
        if (!list.length) return null;
        return (
          <section key={f} className="floor">
            <h2 className="floor-title">
              Floor {f}
              {f === 1 && <span className="muted small">Step-free, for guests who cannot use stairs</span>}
            </h2>
            <div className="room-grid">
              {list.map((r) => (
                <RoomTile key={r.id} room={r} onClick={() => setOpenId(r.id)} />
              ))}
            </div>
          </section>
        );
      })}

      <RoomDrawer room={open} onClose={() => setOpenId(null)} />
    </div>
  );
}

/** A representative room for each status, only used to colour the filter dots. */
function sample(key: string): Room {
  const base: Room = { id: '', floor: 2, type: 'double', occupiedBy: null, guest: null, bookingId: null, checkoutDue: null, clean: true, cleanerInside: false, dirtySince: null, cleanBy: null, overdue: false, blocked: null, reserved: null, heldFor: null, repairing: false, repairQueued: false, qa: null, door: null };
  switch (key) {
    case 'closed':
      return { ...base, blocked: { reason: '', evacuate: false, until: null } };
    case 'repair':
      return { ...base, repairing: true };
    case 'occupied':
      return { ...base, occupiedBy: 'x' };
    case 'cleaning':
      return { ...base, cleanerInside: true };
    case 'dirty':
      return { ...base, clean: false };
    case 'held':
      return { ...base, heldFor: { id: '', guest: '', arrival: '' } };
    default:
      return base;
  }
}

type Mode = null | 'repair' | 'close' | 'keep' | 'door';

function RoomDrawer({ room, onClose }: { room: Room | null; onClose: () => void }) {
  const { act } = useHotel();
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [until, setUntil] = useState('');
  const [evacuate, setEvacuate] = useState(false);
  const [doorReason, setDoorReason] = useState('lost');
  const [shown, setShown] = useState<{ code: string; version: number } | null>(null);

  const reset = () => {
    setMode(null);
    setReason('');
    setUrgent(false);
    setUntil('');
    setEvacuate(false);
    setDoorReason('lost');
  };
  const close = () => {
    reset();
    setShown(null);
    onClose();
  };
  const clean = useSubmit(() => act('clean', { room: room?.id }));
  const reopen = useSubmit(() => act('unblock', { rooms: [room?.id] }));
  const showCode = useSubmit(async () => {
    const r = await act('show_door_code', { room: room?.id });
    if (r.door) setShown(r.door);
    return r;
  });
  const newCode = useSubmit(async () => {
    const r = await act('new_door_code', { room: room?.id, reason: doorReason });
    if (r.door) setShown(r.door);
    return r;
  }, reset);
  const form = useSubmit(() => {
    if (mode === 'repair') return act('repair', { room: room?.id, reason, urgent });
    if (mode === 'close') return act('block', { rooms: [room?.id], reason, until: until || null, evacuate });
    return act('reserve', { rooms: room?.id, reason, until: until || null });
  }, reset);

  if (!room) return <Drawer open={false} title="" onClose={close} children={null} />;
  const st = roomStatus(room);
  const rows: [string, string][] = [
    ['Room type', `${TYPE_LABEL[room.type]}, floor ${room.floor}${room.floor === 1 ? ' (step-free)' : ''}`],
    ['Status', `${st.label}. ${st.detail}`],
  ];
  if (room.occupiedBy) rows.push(['Guest', `${room.guest ?? room.occupiedBy}${room.bookingId ? ` (booking ${room.bookingId})` : ''}`]);
  if (room.checkoutDue) rows.push(['Check-out', room.checkoutDue]);
  if (room.dirtySince) rows.push(['Dirty since', `${room.dirtySince}, must be clean by ${room.cleanBy}`]);
  if (room.heldFor) rows.push(['Kept for', `${room.heldFor.guest || room.heldFor.id}, arriving ${room.heldFor.arrival}`]);
  if (room.blocked) rows.push(['Closed because', cleanReason(room.blocked.reason) + (room.blocked.until ? `, until ${room.blocked.until}` : '')]);
  if (room.reserved) rows.push(['Kept free because', cleanReason(room.reserved)]);

  // Hide a code that is no longer the latest one (for example changed on another screen).
  const visibleCode = shown && room.door && shown.version >= room.door.version ? shown.code : null;
  const canClean = !room.occupiedBy && !room.cleanerInside && !room.repairing;
  const formTitle = mode === 'repair' ? 'Report a fault' : mode === 'close' ? 'Close this room' : 'Keep this room free';

  return (
    <Drawer open title={`Room ${room.id}`} subtitle={<Badge tone={st.tone}>{st.label}</Badge>} onClose={close}>
      <dl className="details">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>

      {room.door && mode !== 'door' && (
        <div className="door-code">
          <div>
            <span className="field-label">Door code</span>
            <strong className="door-digits">{visibleCode ?? '••••'}</strong>
            <p className="field-hint">
              Created {room.door.createdAt}, {room.door.reason}. The old key no longer works.
            </p>
          </div>
          <Button size="sm" onClick={() => (visibleCode ? setShown(null) : showCode.submit())} busy={showCode.busy}>
            {visibleCode ? 'Hide' : 'Show code'}
          </Button>
        </div>
      )}

      {!mode && (
        <div className="action-list">
          <h3 className="section-label">What do you want to do?</h3>
          <Button icon={<BrushCleaning size={16} />} onClick={() => clean.submit()} busy={clean.busy} disabled={!canClean}>
            Send a cleaner now
          </Button>
          {!canClean && <p className="field-hint">A cleaner can only go in when the room is empty and nobody else is working in it.</p>}
          <Button icon={<Wrench size={16} />} onClick={() => setMode('repair')}>
            Report a fault
          </Button>
          <Button icon={<KeyRound size={16} />} onClick={() => setMode('door')}>
            New door code
          </Button>
          {room.blocked || room.reserved ? (
            <Button icon={<LockOpen size={16} />} onClick={() => reopen.submit()} busy={reopen.busy}>
              Reopen room
            </Button>
          ) : (
            <>
              <Button icon={<Lock size={16} />} onClick={() => setMode('close')}>
                Close room
              </Button>
              <Button icon={<Ban size={16} />} onClick={() => setMode('keep')}>
                Keep room free (no new guests)
              </Button>
            </>
          )}
        </div>
      )}

      {mode === 'door' && (
        <form className="form" onSubmit={newCode.submit}>
          <h3 className="section-label">New door code</h3>
          <p>
            This resets the lock of room {room.id}. The old key and code stop working, and the room gets a new 4-digit code.
            {room.occupiedBy && ' Check that the person is the guest of this room before you give them the code.'}
          </p>
          <Field label="Why is it needed?" hint={doorReason === 'not_opening' ? 'If the new code does not open the door either, use "Report a fault".' : 'Shown in the activity log. The code itself is not.'}>
            {(id) => (
              <Select id={id} value={doorReason} onChange={(e) => setDoorReason(e.target.value)}>
                <option value="lost">Guest lost the key</option>
                <option value="not_opening">Door is not opening</option>
                <option value="safety">Other safety reason</option>
              </Select>
            )}
          </Field>
          <div className="form-actions">
            <Button type="button" variant="ghost" onClick={reset}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={newCode.busy}>
              Reset lock and create code
            </Button>
          </div>
        </form>
      )}

      {mode && mode !== 'door' && (
        <form className="form" onSubmit={form.submit}>
          <h3 className="section-label">{formTitle}</h3>
          <Field label={mode === 'repair' ? 'What is wrong?' : 'Reason'} hint={mode === 'repair' ? 'For example: shower has no hot water' : 'Shown in the activity log'}>
            {(id) => <Textarea id={id} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required placeholder={mode === 'repair' ? 'Describe the fault' : 'Why?'} />}
          </Field>
          {mode === 'repair' && <Switch checked={urgent} onChange={setUrgent} label="Urgent safety problem" hint="Urgent faults go before everything else (gas, water leak, electrics)." />}
          {mode !== 'repair' && (
            <Field label="Until (hotel time)" hint="Leave empty to keep it until you reopen it.">
              {(id) => <Input id={id} type="time" value={until} onChange={(e) => setUntil(e.target.value)} />}
            </Field>
          )}
          {mode === 'close' && room.occupiedBy && <Switch checked={evacuate} onChange={setEvacuate} label="Move the guest out" hint="The autopilot finds the guest a suitable room and moves them." />}
          <div className="form-actions">
            <Button type="button" variant="ghost" onClick={reset}>
              Cancel
            </Button>
            <Button type="submit" variant={mode === 'repair' && urgent ? 'danger' : 'primary'} busy={form.busy}>
              {mode === 'repair' ? 'Send repair request' : mode === 'close' ? 'Close room' : 'Keep free'}
            </Button>
          </div>
        </form>
      )}
    </Drawer>
  );
}
