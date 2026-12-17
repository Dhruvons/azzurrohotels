import { ArrowLeft, Inbox, Send, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { messageTone, TOPIC_LABEL } from '../labels';
import { useHotel } from '../store';
import type { Message } from '../types';
import { Badge, Button, Card, Empty, Field, Switch, Tabs, Textarea, useSubmit } from '../ui';

type Filter = 'all' | 'open' | 'manager';

export function Messages() {
  const { data } = useHotel();
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  if (!data) return null;
  const all = data.messages;
  const list = all.filter((m) => (filter === 'open' ? m.status !== 'replied' : filter === 'manager' ? m.escalate : true));
  const current = all.find((m) => m.id === openId) ?? null;

  return (
    <div className="stack">
      <Tabs
        value={filter}
        onChange={setFilter}
        items={[
          { value: 'all', label: 'All messages', count: all.length },
          { value: 'open', label: 'Waiting for reply', count: all.filter((m) => m.status !== 'replied').length },
          { value: 'manager', label: 'Passed to manager', count: all.filter((m) => m.escalate).length },
        ]}
      />
      <div className={`split ${current ? 'has-detail' : ''}`}>
        <Card flush className="split-list">
          {list.length ? (
            <ul className="msg-list">
              {list.map((m) => {
                const t = messageTone(m);
                return (
                  <li key={m.id}>
                    <button className={`msg-item ${openId === m.id ? 'active' : ''}`} onClick={() => setOpenId(m.id)}>
                      <span className="msg-head">
                        <strong>{m.guest}</strong>
                        <span className="muted small num">{m.receivedAt}</span>
                      </span>
                      <span className="msg-snippet">{m.text}</span>
                      <span className="msg-tags">
                        <Badge tone={t.tone} dot>
                          {t.label}
                        </Badge>
                        {m.topics.includes('safety') && <Badge tone="red">Safety</Badge>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty icon={<Inbox size={22} />} title={filter === 'all' ? 'No guest messages yet' : 'Nothing here'}>
              {filter === 'all' ? 'Messages are answered automatically within minutes. Safety messages are answered first.' : undefined}
            </Empty>
          )}
        </Card>
        <div className="split-detail">{current ? <MessageDetail m={current} onBack={() => setOpenId(null)} /> : <Card><Empty title="Select a message" >Pick a message on the left to see the full text and the reply.</Empty></Card>}</div>
      </div>
    </div>
  );
}

function MessageDetail({ m, onBack }: { m: Message; onBack: () => void }) {
  const { act } = useHotel();
  const [text, setText] = useState('');
  const [topics, setTopics] = useState<string[]>([]);
  const [escalate, setEscalate] = useState(false);
  useEffect(() => {
    setText('');
    setTopics(m.topics.length ? m.topics : ['question']);
    setEscalate(m.escalate);
  }, [m.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const form = useSubmit(() => act('reply', { message_id: m.id, text, topics, escalate }));
  const t = messageTone(m);

  return (
    <Card
      title={m.guest}
      description={`Received ${m.receivedAt}. Must be answered within ${m.limitMin} minutes.`}
      actions={
        <button className="link-btn back-btn" onClick={onBack}>
          <ArrowLeft size={15} /> Back
        </button>
      }
    >
      <div className="bubble guest">{m.text}</div>
      <div className="meta-row">
        <Badge tone={t.tone}>{t.label}</Badge>
        {m.topics.map((x) => (
          <Badge key={x} tone={x === 'safety' || x === 'refund' ? 'red' : 'grey'}>
            {TOPIC_LABEL[x] ?? x}
          </Badge>
        ))}
        {m.source && <span className="muted small">Read by {m.source === 'ai' ? 'AI' : 'built-in rules'}</span>}
      </div>
      {m.escalate && (
        <p className="note note-violet">
          <ShieldAlert size={16} /> Passed to the duty manager (refund or safety). The guest was not promised anything the manager has not approved.
        </p>
      )}

      {m.status === 'replied' ? (
        <>
          <h3 className="section-label">Reply sent at {m.repliedAt}</h3>
          <div className="bubble hotel">{m.reply}</div>
        </>
      ) : (
        <form className="form" onSubmit={form.submit}>
          <h3 className="section-label">Reply yourself</h3>
          {m.error && <p className="note note-red">The automatic reply failed: {m.error}</p>}
          <Field label="Reply to the guest" hint="Each message can be answered once. Sign it from the front desk.">
            {(id) => <Textarea id={id} rows={4} value={text} onChange={(e) => setText(e.target.value)} required placeholder="Write a short, friendly reply" />}
          </Field>
          <fieldset className="field">
            <legend className="field-label">What is the message about?</legend>
            <div className="check-grid">
              {Object.entries(TOPIC_LABEL).map(([key, label]) => (
                <label key={key} className="check">
                  <input type="checkbox" checked={topics.includes(key)} onChange={(e) => setTopics((cur) => (e.target.checked ? [...cur, key] : cur.filter((x) => x !== key)))} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <Switch checked={escalate} onChange={setEscalate} label="Tell the duty manager" hint="Needed for refund requests and anything about safety." />
          <div className="form-actions">
            <Button type="submit" variant="primary" icon={<Send size={15} />} busy={form.busy} disabled={!text.trim() || !topics.length}>
              Send reply
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
