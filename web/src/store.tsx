import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { postAction, streamUrl, type ActionResult } from './api';
import type { Snapshot } from './types';

export type Connection = 'connecting' | 'live' | 'lost';

interface Toast {
  id: number;
  ok: boolean;
  text: string;
}

interface HotelContext {
  data: Snapshot | null;
  connection: Connection;
  act: (type: string, body?: Record<string, unknown>) => Promise<ActionResult>;
  toasts: Toast[];
  dismiss: (id: number) => void;
}

const Ctx = createContext<HotelContext | null>(null);

/** Keeps a live copy of the hotel (server-sent events) and runs manual actions with a toast. */
export function HotelProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [connection, setConnection] = useState<Connection>('connecting');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const open = () => {
      es = new EventSource(streamUrl());
      es.onopen = () => setConnection('live');
      es.onmessage = (e) => {
        try {
          setData(JSON.parse(e.data) as Snapshot);
          setConnection('live');
        } catch {
          /* ignore a half-written message */
        }
      };
      es.onerror = () => {
        setConnection('lost');
        es?.close();
        if (!closed) retry = setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }, []);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const act = useCallback(
    async (type: string, body: Record<string, unknown> = {}) => {
      const result = await postAction({ type, ...body });
      const id = ++seq.current;
      setToasts((t) => [...t.slice(-3), { id, ok: result.ok, text: result.message }]);
      setTimeout(() => dismiss(id), result.ok ? 3500 : 7000);
      return result;
    },
    [dismiss],
  );

  return <Ctx.Provider value={{ data, connection, act, toasts, dismiss }}>{children}</Ctx.Provider>;
}

export function useHotel(): HotelContext {
  const c = useContext(Ctx);
  if (!c) throw new Error('useHotel must be used inside HotelProvider');
  return c;
}
