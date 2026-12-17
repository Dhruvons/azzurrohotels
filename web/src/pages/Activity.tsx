import { ScrollText, Search } from 'lucide-react';
import { useState } from 'react';
import { ACTIVITY_KINDS, kindOf } from '../labels';
import { useHotel } from '../store';
import { Badge, Card, Empty } from '../ui';

export function Activity() {
  const { data } = useHotel();
  const [kind, setKind] = useState('all');
  const [q, setQ] = useState('');
  if (!data) return null;
  const counts: Record<string, number> = {};
  for (const a of data.activity) counts[a.kind] = (counts[a.kind] ?? 0) + 1;
  const needle = q.trim().toLowerCase();
  const list = data.activity.filter((a) => (kind === 'all' || a.kind === kind) && (!needle || a.text.toLowerCase().includes(needle)));

  return (
    <div className="stack">
      <div className="toolbar">
        <div className="chips" role="group" aria-label="Filter by type">
          <button className={`chip ${kind === 'all' ? 'active' : ''}`} onClick={() => setKind('all')}>
            Everything <span className="chip-count">{data.activity.length}</span>
          </button>
          {ACTIVITY_KINDS.filter((k) => counts[k.key]).map((k) => (
            <button key={k.key} className={`chip ${kind === k.key ? 'active' : ''}`} onClick={() => setKind(k.key)}>
              <span className={`chip-dot tone-${k.tone}`} />
              {k.label} <span className="chip-count">{counts[k.key]}</span>
            </button>
          ))}
        </div>
        <label className="search">
          <Search size={16} aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, e.g. a room or a name" aria-label="Search the log" />
        </label>
      </div>
      <Card flush>
        {list.length ? (
          <ul className="log">
            {list.map((a, i) => {
              const k = kindOf(a.kind);
              return (
                <li key={i}>
                  <span className="num muted">{a.at}</span>
                  <Badge tone={k.tone}>{k.label}</Badge>
                  <span className="log-text">{a.text}</span>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty icon={<ScrollText size={22} />} title="Nothing matches" />
        )}
      </Card>
      <p className="muted small">The dashboard shows the latest 150 entries. The full log, with every request to the hotel system, is saved in the logs folder.</p>
    </div>
  );
}
