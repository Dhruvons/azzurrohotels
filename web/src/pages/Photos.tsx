import { Camera, Check, ImageOff, Smartphone, X } from 'lucide-react';
import { useState } from 'react';
import { withToken } from '../api';
import { inspectionTone } from '../labels';
import { useHotel } from '../store';
import type { Inspection } from '../types';
import { Badge, Button, Card, Empty, Input, Stat, Tabs, useSubmit } from '../ui';

type Tab = 'review' | 'all';

export function Photos() {
  const { data } = useHotel();
  const [tab, setTab] = useState<Tab>('review');
  if (!data) return null;
  const q = data.qa.summary;
  const review = data.qa.inspections.filter((i) => i.status === 'needs_review');
  const list = tab === 'review' ? review : data.qa.inspections;
  const staffUrl = `${location.origin}${withToken('/staff')}`;

  return (
    <div className="stack">
      <div className="stats">
        <Stat label="Need your check" value={q.reviewQueue} tone={q.reviewQueue ? 'amber' : undefined} note="AI was not sure" />
        <Stat label="Approved" value={q.approved} note={`${q.aiApproved} by AI, ${q.humanDecided} by a person`} />
        <Stat label="Sent back to redo" value={q.rejected} tone={q.rejected ? 'red' : undefined} />
        <Stat label="Waiting for a photo" value={q.awaiting} note="Room finished, no photo yet" />
      </div>

      <Card title="How staff send photos" description="Staff open the staff chat on their phone, pick the room and take one photo when they finish.">
        <div className="howto">
          <Smartphone size={20} />
          <code className="url">{staffUrl}</code>
          <Button size="sm" onClick={() => navigator.clipboard?.writeText(staffUrl)}>
            Copy link
          </Button>
          <a className="btn btn-secondary btn-sm" href={withToken('/staff')} target="_blank" rel="noreferrer">
            <span>Open</span>
          </a>
        </div>
        <p className="field-hint">The phone must be on the same network as this computer; replace "localhost" with this computer's address.</p>
      </Card>

      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { value: 'review', label: 'Waiting for your check', count: review.length },
          { value: 'all', label: 'All photo checks', count: data.qa.inspections.length },
        ]}
      />
      {list.length ? (
        <div className="photo-grid">
          {list.map((i) => (
            <PhotoCard key={i.id} i={i} />
          ))}
        </div>
      ) : (
        <Card>
          <Empty icon={<Camera size={22} />} title={tab === 'review' ? 'No photos waiting for you' : 'No photos sent yet'}>
            {tab === 'review' ? 'Clear photos are approved or sent back by the AI on its own.' : 'Photo checks start when staff send their first photo.'}
          </Empty>
        </Card>
      )}
    </div>
  );
}

function PhotoCard({ i }: { i: Inspection }) {
  const { act } = useHotel();
  const [note, setNote] = useState('');
  const approve = useSubmit(() => act('qa_review', { id: i.id, approve: true, note }));
  const reject = useSubmit(() => act('qa_review', { id: i.id, approve: false, note }));
  const photo = i.photos[i.photos.length - 1];
  const t = inspectionTone(i);
  const v = i.verdict;

  return (
    <article className="photo-card">
      <div className="photo">{photo ? <img src={withToken(photo.url)} alt={`Room ${i.room} after ${i.kind}`} loading="lazy" /> : <ImageOff size={28} />}</div>
      <div className="photo-body">
        <div className="title-row">
          <strong>
            Room {i.room}, {i.kind === 'repair' ? 'repair' : 'cleaning'}
          </strong>
          <Badge tone={t.tone}>{t.label}</Badge>
        </div>
        <span className="cell-sub">
          {photo ? `Sent by ${photo.staff} at ${i.updatedAtLabel}` : `Since ${i.createdAtLabel}`}
          {photo?.caption ? `: "${photo.caption}"` : ''}
        </span>
        {v && (
          <div className="verdict">
            <p>
              <strong>AI says:</strong> {v.summary} <span className="muted small">({Math.round(v.confidence * 100)}% sure)</span>
            </p>
            {v.checklist.length > 0 && (
              <ul className="checklist">
                {v.checklist.map((c) => (
                  <li key={c.item} className={`ck-${c.status}`}>
                    {c.status === 'ok' ? <Check size={14} /> : <X size={14} />}
                    <span>
                      {c.item}
                      {c.note ? `: ${c.note}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {i.reviewNote && <p className="muted small">Note: {i.reviewNote}</p>}
        {i.status === 'needs_review' && (
          <div className="review">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for staff (optional)" aria-label="Note for staff" />
            <div className="review-buttons">
              <Button variant="danger" size="sm" icon={<X size={15} />} busy={reject.busy} onClick={() => reject.submit()}>
                Send back
              </Button>
              <Button variant="primary" size="sm" icon={<Check size={15} />} busy={approve.busy} onClick={() => approve.submit()}>
                Approve
              </Button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
