import { Camera, Send, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getJson, postJson, withToken } from '../api';

interface ChatMessage {
  id: string;
  real: number;
  from: 'staff' | 'bot' | 'supervisor';
  author: string;
  text: string;
  image?: string;
  status?: string;
}

interface ChatState {
  messages: ChatMessage[];
  open: { room: string; kind: string; status: string }[];
  hotelTime: string;
  ai: boolean;
}

const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k) ?? '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};

/** Phone photos are large: shrink to 1600 px JPEG before sending. */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read that photo'));
    };
    img.src = url;
  });
}

const ROOMS = [1, 2, 3, 4].flatMap((f) => [1, 2, 3, 4, 5].map((n) => `${f}0${n}`));

/** Staff phone page: pick a room, take a photo, get an answer from the photo check. */
export function StaffChat() {
  const [name, setName] = useState(store.get('staffName'));
  const [room, setRoom] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [open, setOpen] = useState<ChatState['open']>([]);
  const [ai, setAi] = useState(true);
  const [offline, setOffline] = useState(false);
  const since = useRef(0);
  const feed = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = 'Staff photo chat | Azzurro';
    let stop = false;
    const poll = async () => {
      try {
        const d = await getJson<ChatState>(`/api/staff/chat?since=${since.current}`);
        if (stop) return;
        setOffline(false);
        setOpen(d.open);
        setAi(d.ai);
        if (d.messages.length) {
          since.current = Math.max(since.current, ...d.messages.map((m) => m.real));
          setChat((cur) => {
            const seen = new Set(cur.map((m) => m.id));
            return [...cur, ...d.messages.filter((m) => !seen.has(m.id))];
          });
        }
      } catch {
        if (!stop) setOffline(true);
      }
    };
    poll();
    const t = setInterval(poll, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: 'smooth' });
  }, [chat.length]);

  const pickFile = (f: File | null) => {
    setFile(f);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(f ? URL.createObjectURL(f) : null);
  };

  const send = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const staff = name.trim() || 'Staff';
    store.set('staffName', staff);
    const caption = [room, note.trim()].filter(Boolean).join(' ');
    if (!file && !caption) return;
    setBusy(true);
    try {
      if (file) await postJson('/api/staff/photo', { staff, room, caption, dataUrl: await shrink(file) });
      else await postJson('/api/staff/message', { staff, text: caption });
      pickFile(null);
      if (fileInput.current) fileInput.current.value = '';
      setNote('');
    } catch (err) {
      setChat((c) => [...c, { id: `err${Date.now()}`, real: Date.now(), from: 'bot', author: 'Staff chat', text: `Not sent: ${(err as Error).message}. Try again.` }]);
    } finally {
      setBusy(false);
    }
  };

  const me = name.trim() || 'Staff';

  return (
    <div className="staff">
      <header className="staff-head">
        <span className="brand-mark" aria-hidden>
          A
        </span>
        <div>
          <strong>Room photo check</strong>
          <span>{offline ? 'No connection, retrying…' : ai ? 'Send one photo when a room is finished. AI checks it in seconds.' : 'Send one photo when a room is finished. A supervisor checks it.'}</span>
        </div>
      </header>

      <div className="staff-tasks">
        {open.length ? (
          <>
            <span>Photo needed for:</span>
            {open.map((t) => (
              <button key={t.room + t.kind} className={`chip ${room === t.room ? 'active' : ''}`} onClick={() => setRoom(t.room)}>
                {t.room}
                {t.kind === 'repair' ? ' (repair)' : ''}
                {t.status === 'rejected' ? ', again' : ''}
              </button>
            ))}
          </>
        ) : (
          <span>No photos needed right now.</span>
        )}
      </div>

      <div className="staff-feed" ref={feed}>
        {chat.length === 0 && <p className="staff-empty">Messages and photo results appear here.</p>}
        {chat.map((m) => {
          const mine = m.from === 'staff' && m.author === me;
          return (
            <div key={m.id} className={`chat-msg ${mine ? 'mine' : ''} ${m.from} ${m.status ?? ''}`}>
              {!mine && <span className="chat-who">{m.author}</span>}
              {m.image && <img src={withToken(m.image)} alt={`Photo sent by ${m.author}`} />}
              <span>{m.text}</span>
              <time>{new Date(m.real).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
            </div>
          );
        })}
      </div>

      <form className="staff-form" onSubmit={send}>
        <div className="staff-row">
          <label className="staff-field">
            <span>Your name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => store.set('staffName', name.trim())} placeholder="e.g. Maria" />
          </label>
          <label className="staff-field">
            <span>Room</span>
            <select className="input" value={room} onChange={(e) => setRoom(e.target.value)}>
              <option value="">Choose</option>
              {ROOMS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
        </div>
        {preview && (
          <div className="staff-preview">
            <img src={preview} alt="Photo to send" />
            <button type="button" className="icon-btn" onClick={() => pickFile(null)} aria-label="Remove photo">
              <X size={16} />
            </button>
          </div>
        )}
        <div className="staff-send">
          <label className={`photo-btn ${file ? 'has' : ''}`}>
            <Camera size={20} />
            <span>{file ? 'Retake' : 'Photo'}</span>
            <input ref={fileInput} type="file" accept="image/*" capture="environment" onChange={(e) => pickFile(e.target.files?.[0] ?? null)} hidden />
          </label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" aria-label="Note" />
          <button className="btn btn-primary btn-md" type="submit" disabled={busy || (!file && !room && !note.trim())}>
            {busy ? <span className="spinner" /> : <Send size={16} />}
            <span>{busy ? 'Checking' : 'Send'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
