import {
  Activity,
  BedDouble,
  Camera,
  CircleCheck,
  CircleX,
  LayoutDashboard,
  Megaphone,
  Menu,
  MessageSquare,
  Pause,
  Play,
  Settings2,
  Smartphone,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { withToken } from './api';
import { PHASE_LABEL } from './labels';
import { useHotel } from './store';
import type { Snapshot } from './types';
import { Button } from './ui';

export interface PageInfo {
  path: string;
  title: string;
  nav: string;
  about: string;
  icon: ReactNode;
  badge?: (d: Snapshot) => { n: number; urgent?: boolean } | null;
}

export const PAGES: PageInfo[] = [
  {
    path: '/',
    nav: 'Overview',
    title: 'Overview',
    about: 'How the hotel is doing right now, and anything that needs you.',
    icon: <LayoutDashboard size={18} />,
  },
  {
    path: '/rooms',
    nav: 'Rooms',
    title: 'Rooms',
    about: 'All 20 rooms by floor. Click a room to see details, send a cleaner, report a fault, create a new door code or close it.',
    icon: <BedDouble size={18} />,
    badge: (d) => {
      const n = d.rooms.filter((r) => !r.clean && !r.occupiedBy && !r.cleanerInside).length;
      return n ? { n, urgent: d.rooms.some((r) => r.overdue) } : null;
    },
  },
  {
    path: '/guests',
    nav: 'Arrivals & guests',
    title: 'Arrivals & guests',
    about: 'Who is arriving today, which room each guest gets and why, and who is staying.',
    icon: <Users size={18} />,
    badge: (d) => {
      const n = d.arrivals.filter((a) => a.state === 'waiting').length;
      return n ? { n, urgent: true } : null;
    },
  },
  {
    path: '/messages',
    nav: 'Guest messages',
    title: 'Guest messages',
    about: 'Every message from guests, the reply that was sent, and whether the manager was told.',
    icon: <MessageSquare size={18} />,
    badge: (d) => {
      const n = d.messages.filter((m) => m.status !== 'replied').length;
      return n ? { n, urgent: true } : null;
    },
  },
  {
    path: '/tasks',
    nav: 'Cleaning & repairs',
    title: 'Cleaning & repairs',
    about: 'What the cleaners and the repair person are doing, what comes next, and who is on duty.',
    icon: <Sparkles size={18} />,
    badge: (d) => {
      const n = d.repairs.filter((j) => j.status === 'queued').length;
      return n ? { n } : null;
    },
  },
  {
    path: '/notices',
    nav: 'Notices',
    title: 'Management notices',
    about: 'Special instructions from management (an inspection, a closed floor, fewer staff) and the plan to meet each one.',
    icon: <Megaphone size={18} />,
    badge: (d) => {
      const n = d.notices.filter((x) => x.status !== 'done').length;
      return n ? { n, urgent: true } : null;
    },
  },
  {
    path: '/photos',
    nav: 'Photo checks',
    title: 'Photo checks',
    about: 'Staff send a photo when a room is cleaned or fixed. AI checks it; photos it is unsure about wait here for you.',
    icon: <Camera size={18} />,
    badge: (d) => (d.qa.summary.reviewQueue ? { n: d.qa.summary.reviewQueue, urgent: true } : null),
  },
  {
    path: '/activity',
    nav: 'Activity log',
    title: 'Activity log',
    about: 'Everything the autopilot did today, newest first, with the reason for each decision.',
    icon: <Activity size={18} />,
  },
  {
    path: '/system',
    nav: 'System',
    title: 'System',
    about: 'Connection to the hotel system, the AI services in use, and the end-of-day report.',
    icon: <Settings2 size={18} />,
  },
];

function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, act } = useHotel();
  const [busy, setBusy] = useState(false);
  const paused = data?.paused ?? false;
  const toggle = async () => {
    setBusy(true);
    await act('pause', { paused: !paused });
    setBusy(false);
  };
  return (
    <>
      <div className={`sidebar-backdrop ${open ? 'show' : ''}`} onClick={onClose} />
      <nav className={`sidebar ${open ? 'open' : ''}`} aria-label="Main">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            A
          </span>
          <div>
            <strong>Azzurro Autopilot</strong>
            <span>Hotel operations</span>
          </div>
          <button className="icon-btn sidebar-close" onClick={onClose} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>

        <ul className="nav">
          {PAGES.map((p) => {
            const b = data && p.badge ? p.badge(data) : null;
            return (
              <li key={p.path}>
                <NavLink to={p.path} end={p.path === '/'} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} onClick={onClose}>
                  {p.icon}
                  <span className="nav-text">{p.nav}</span>
                  {b && <span className={`nav-badge ${b.urgent ? 'urgent' : ''}`}>{b.n}</span>}
                </NavLink>
              </li>
            );
          })}
        </ul>

        <div className="sidebar-foot">
          <div className="pilot">
            <div className="pilot-row">
              <span className={`pilot-dot ${!data ? '' : paused ? 'paused' : 'on'}`} />
              <div>
                <strong>{!data ? 'Not connected' : paused ? 'Autopilot paused' : data.dryRun ? 'Autopilot (dry run)' : 'Autopilot on'}</strong>
                <span>{paused ? 'Messages are still answered. Rooms, cleaning and repairs wait for you.' : 'Rooms, cleaning, repairs and replies run on their own.'}</span>
              </div>
            </div>
            <Button variant={paused ? 'primary' : 'secondary'} size="sm" icon={paused ? <Play size={15} /> : <Pause size={15} />} busy={busy} disabled={!data} onClick={toggle}>
              {paused ? 'Resume autopilot' : 'Pause autopilot'}
            </Button>
          </div>
          <a className="staff-link" href={withToken('/staff')} target="_blank" rel="noreferrer">
            <Smartphone size={16} />
            <span>Open staff photo chat</span>
          </a>
        </div>
      </nav>
    </>
  );
}

function Topbar({ page, onMenu }: { page: PageInfo; onMenu: () => void }) {
  const { data, connection } = useHotel();
  return (
    <header className="topbar">
      <button className="icon-btn menu-btn" onClick={onMenu} aria-label="Open menu">
        <Menu size={20} />
      </button>
      <div className="topbar-title">
        <h1>{page.title}</h1>
        <p>{page.about}</p>
      </div>
      <div className="clock" title={data ? `About ${data.clockRate} hotel minutes pass every real second` : undefined}>
        <span className={`conn conn-${connection}`}>
          {connection === 'live' ? <CircleCheck size={14} /> : <CircleX size={14} />}
          {connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}
        </span>
        <div className="clock-time">
          <strong>{data?.hotelTime || '--:--'}</strong>
          <span>{data ? `${PHASE_LABEL[data.phase] ?? data.phase}${data.day ? `, day ${data.day}` : ''}` : 'Hotel time'}</span>
        </div>
      </div>
    </header>
  );
}

function Toasts() {
  const { toasts, dismiss } = useHotel();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.ok ? 'ok' : 'fail'}`}>
          {t.ok ? <CircleCheck size={18} /> : <CircleX size={18} />}
          <span>{t.text}</span>
          <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function Shell() {
  const [menu, setMenu] = useState(false);
  const loc = useLocation();
  const page = PAGES.find((p) => p.path === loc.pathname) ?? PAGES[0];
  const { data, connection } = useHotel();
  useEffect(() => {
    document.title = `${page.title} | Azzurro Autopilot`;
    window.scrollTo(0, 0);
  }, [page]);
  return (
    <div className="app">
      <Sidebar open={menu} onClose={() => setMenu(false)} />
      <div className="main">
        <Topbar page={page} onMenu={() => setMenu(true)} />
        {connection === 'lost' && (
          <div className="banner banner-red">The dashboard lost contact with the autopilot. Check that npm start is still running; it reconnects by itself.</div>
        )}
        <main className="content">{data ? <Outlet /> : <Loading />}</main>
      </div>
      <Toasts />
    </div>
  );
}

function Loading() {
  return (
    <div className="loading">
      <span className="spinner big" />
      <p>Connecting to the autopilot…</p>
    </div>
  );
}
