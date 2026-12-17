import { Download, FileText } from 'lucide-react';
import { withToken } from '../api';
import { PHASE_LABEL } from '../labels';
import { useHotel } from '../store';
import { Badge, Card } from '../ui';

const COUNTERS: [string, string][] = [
  ['arrivalAssignments', 'Rooms given on arrival'],
  ['preassignments', 'Rooms prepared ahead'],
  ['moves', 'Guests moved'],
  ['cleans', 'Cleans started'],
  ['repairs', 'Repairs sent'],
  ['replies', 'Replies sent'],
  ['escalations', 'Passed to manager'],
  ['failedActions', 'Actions the hotel refused'],
];

export function System() {
  const { data } = useHotel();
  if (!data) return null;
  const api = data.api;
  const healthy = api.requests === 0 || api.errors / Math.max(1, api.requests) < 0.1;

  return (
    <div className="stack">
      <div className="grid-2">
        <Card title="Hotel system" description="The autopilot reads and changes the hotel only through this connection.">
          <dl className="details">
            <div>
              <dt>Status</dt>
              <dd>
                <Badge tone={healthy ? 'green' : 'red'}>{healthy ? 'Working' : 'Having problems'}</Badge> {PHASE_LABEL[data.phase]}
                {data.statusText ? `. ${data.statusText}` : ''}
              </dd>
            </div>
            <div>
              <dt>Address</dt>
              <dd className="break">{api.base}</dd>
            </div>
            <div>
              <dt>Requests</dt>
              <dd>
                {api.requests} sent, {api.errors} failed, {api.retries} retried. Speed {api.rps.toFixed(1)} per second (the limit is 5).
              </dd>
            </div>
            <div>
              <dt>Response time</dt>
              <dd>{Math.round(api.latencyMs)} ms on average</dd>
            </div>
            {api.lastError && (
              <div>
                <dt>Last problem</dt>
                <dd className="text-red">{api.lastError}</dd>
              </div>
            )}
          </dl>
        </Card>

        <Card title="AI services" description="Used to read booking comments, guest messages, notices and staff photos. If all are unavailable, built-in rules take over.">
          {data.ai.providers.length ? (
            <ul className="providers">
              {data.ai.providers.map((p) => {
                const state = p.off ? { label: 'Not working', tone: 'red' as const } : p.pausedSeconds > 0 ? { label: `Resting ${p.pausedSeconds} s`, tone: 'amber' as const } : { label: 'Ready', tone: 'green' as const };
                return (
                  <li key={p.label}>
                    <div>
                      <strong>{p.label}</strong>
                      <span className="cell-sub">{p.model && p.model !== 'auto' ? p.model : 'Choosing a model…'}</span>
                    </div>
                    <span className="muted small">
                      {p.ok} of {p.calls} answered
                    </span>
                    <Badge tone={state.tone}>{state.label}</Badge>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">No AI key is set, so built-in rules read everything. Add GROQ_API_KEY or GEMINI_API_KEY to .env to use AI.</p>
          )}
          {data.ai.lastError && <p className="field-hint">Last AI problem: {data.ai.lastError}</p>}
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Today in numbers">
          <dl className="numbers">
            {COUNTERS.map(([k, label]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd>{data.counters[k] ?? 0}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title="End-of-day report" description="A written summary of the day: every guest, room, message, repair and notice, with what went well and what did not.">
          {data.report && (
            <p className="note note-green">
              <FileText size={16} /> {data.report.headline}
            </p>
          )}
          <div className="form-actions start">
            <a className="btn btn-primary btn-md" href={withToken('/api/report')} target="_blank" rel="noreferrer">
              <Download size={16} />
              <span>Open today's report</span>
            </a>
          </div>
          <p className="field-hint">It is also saved in the reports folder when the day ends.</p>
        </Card>
      </div>
    </div>
  );
}
