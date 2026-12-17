import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../src/api/client.js';
import { type PageMemory, readAllPages } from '../src/api/pages.js';

const ALL = Array.from({ length: 29 }, (_, i) => ({ booking_id: `B${6380 + i}` }));
const answer = (data: unknown, status = 200): ApiResult => ({ ok: status === 200, status, data, error: null, ms: 1 });
const slice = (from: number) => ALL.slice(from, from + 8);
const run = async (server: (q: URLSearchParams) => ApiResult, memory: PageMemory = { style: null, quietUntil: 0 }) => {
  const asked: string[] = [];
  const get = async (p: string) => {
    asked.push(p);
    return server(new URL(p, 'http://x').searchParams);
  };
  const out = await readAllPages(get, '/bookings', ['bookings'], (r) => r.booking_id ?? null, memory);
  return { out, asked, memory };
};
const pageOf = (q: URLSearchParams) => (Number(q.get('page') ?? 1) - 1) * 8;
const after = (q: URLSearchParams, k: string) => ALL.findIndex((b) => b.booking_id === q.get(k)) + 1;

describe('reading every page of the booking report', () => {
  const servers: Record<string, (q: URLSearchParams) => ApiResult> = {
    'page number, no hint in the answer': (q) => answer({ bookings: slice(pageOf(q)) }),
    'page number with total': (q) => answer({ bookings: slice(pageOf(q)), total: 29 }),
    'next_page': (q) => answer({ bookings: slice(pageOf(q)), next_page: pageOf(q) + 8 < 29 ? pageOf(q) / 8 + 2 : null }),
    'pages inside "pagination"': (q) => answer({ bookings: slice(pageOf(q)), pagination: { page: pageOf(q) / 8 + 1, total_pages: 4 } }),
    'offset only': (q) => answer({ bookings: slice(Number(q.get('offset') ?? 0)) }),
    'after the last booking id': (q) => answer({ bookings: slice(after(q, 'after')) }),
    'next cursor': (q) => answer({ bookings: slice(Number(q.get('cursor')?.slice(1) ?? 0)), next_cursor: Number(q.get('cursor')?.slice(1) ?? 0) + 8 < 29 ? `c${Number(q.get('cursor')?.slice(1) ?? 0) + 8}` : null }),
    'bare "next" holding a booking id': (q) => answer({ bookings: slice(after(q, 'after')), next: slice(after(q, 'after')).at(-1)?.booking_id ?? null }),
    'a next link': (q) => answer({ bookings: slice(Number(q.get('from') ?? 0)), next: Number(q.get('from') ?? 0) + 8 < 29 ? `/bookings?from=${Number(q.get('from') ?? 0) + 8}` : null }),
    'unknown parameters refused': (q) => ([...q.keys()].some((k) => k !== 'offset') ? answer({ error: 'bad parameter' }, 400) : answer({ bookings: slice(Number(q.get('offset') ?? 0)), total: 29 })),
  };
  for (const [name, server] of Object.entries(servers)) {
    it(name, async () => {
      const { out, memory } = await run(server);
      expect(out.rows.map((r) => r.booking_id)).toEqual(ALL.map((b) => b.booking_id));
      expect(out).toMatchObject({ ok: true, pages: 4, complete: true });
      const again = await run(server, memory);
      expect(again.out.rows).toHaveLength(29);
      expect(again.asked.length).toBeLessThanOrEqual(5);
    });
  }

  it('stays cheap when there is only one page, and does not keep asking', async () => {
    const { out, memory } = await run(() => answer({ bookings: slice(0) }));
    expect(out).toMatchObject({ pages: 1, complete: true });
    expect((await run(() => answer({ bookings: slice(0) }), memory)).asked).toEqual(['/bookings']);
  });

  it('keeps what it has and says so when a later page fails', async () => {
    const { out } = await run((q) => (q.get('page') === '3' ? answer(null, 503) : answer({ bookings: slice(pageOf(q)), total: 29 })));
    expect(out.rows).toHaveLength(16);
    expect(out.complete).toBe(false);
  });
});
