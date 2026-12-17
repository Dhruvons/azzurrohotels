import { asArray } from './normalize.js';
import type { ApiResult } from './client.js';

/**
 * The hotel system sends its booking report in pages of 8 and does not document how to ask for
 * the next page. This reads every page: it follows whatever paging fields the answer carries, and
 * otherwise tries the usual parameters, keeping the first one that brings new rows.
 */

export interface PageMemory {
  /** The parameter that worked, e.g. "page". */
  style: string | null;
  /** No parameter brought a second page; do not try again before this time. */
  quietUntil: number;
}

export interface PagedResult {
  /** False only when the first page could not be read. */
  ok: boolean;
  rows: any[];
  /** The first answer without its rows (report time and so on). */
  meta: Record<string, any>;
  pages: number;
  /** False when the answers say there is more than could be read. */
  complete: boolean;
}

const MAX_PAGES = 40;
const NEXT_KEYS = ['next', 'next_page', 'next_cursor', 'next_url', 'next_page_url', 'next_offset', 'next_after', 'next_page_token'];
const PARAM_OF: Record<string, string[]> = {
  next_page: ['page'],
  next_cursor: ['cursor', 'after'],
  next_offset: ['offset'],
  next_after: ['after'],
  next_page_token: ['page_token'],
  next: ['page', 'after', 'cursor', 'offset'],
};

/** Paging fields sit at the top level or inside "pagination", "meta", "links" and so on. */
function pagingFields(data: unknown): Record<string, any> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out: Record<string, any> = {};
  const o = data as Record<string, any>;
  for (const k of ['links', '_links', 'meta', 'page_info', 'paging', 'pagination']) {
    if (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k])) Object.assign(out, o[k]);
  }
  for (const [k, v] of Object.entries(o)) if (!Array.isArray(v) && (v === null || typeof v !== 'object')) out[k] = v;
  return out;
}

const firstNumber = (m: Record<string, any>, keys: string[]): number | null => {
  for (const k of keys) if (m[k] !== undefined && m[k] !== null && m[k] !== '' && Number.isFinite(Number(m[k]))) return Number(m[k]);
  return null;
};

type More = 'yes' | 'no' | 'unknown';

function moreToRead(m: Record<string, any>, seen: number, pageNo: number): More {
  const flag = m.has_more ?? m.has_next ?? m.more;
  if (typeof flag === 'boolean') return flag ? 'yes' : 'no';
  const present = NEXT_KEYS.filter((k) => k in m);
  if (present.length) return present.some((k) => m[k] !== null && m[k] !== '' && m[k] !== false) ? 'yes' : 'no';
  const total = firstNumber(m, ['total', 'total_count', 'total_bookings', 'total_items', 'total_results']);
  if (total !== null) return seen < total ? 'yes' : 'no';
  const last = firstNumber(m, ['total_pages', 'pages', 'page_count', 'last_page']);
  if (last !== null) return pageNo < last ? 'yes' : 'no';
  return 'unknown';
}

function candidates(m: Record<string, any>, at: { seen: number; pageNo: number; lastId: string }, style: string | null): { style: string; query: string }[] {
  const out: { style: string; query: string }[] = [];
  const add = (s: string, v: unknown) => {
    const query = `${s}=${encodeURIComponent(String(v))}`;
    if (!out.some((c) => c.query === query)) out.push({ style: s, query });
  };
  for (const k of NEXT_KEYS) {
    const v = m[k] && typeof m[k] === 'object' ? (m[k].href ?? m[k].url) : m[k];
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') continue;
    if (String(v).includes('?')) out.push({ style: 'link', query: String(v).slice(String(v).indexOf('?') + 1) });
    else for (const p of PARAM_OF[k] ?? []) add(p, v);
  }
  add('page', at.pageNo + 1);
  add('offset', at.seen);
  add('after', at.lastId);
  add('cursor', at.lastId);
  add('skip', at.seen);
  add('start', at.seen);
  return style ? [...out.filter((c) => c.style === style), ...out.filter((c) => c.style !== style)] : out;
}

export async function readAllPages(
  get: (path: string) => Promise<ApiResult>,
  path: string,
  listKeys: string[],
  idOf: (row: any) => string | null,
  memory: PageMemory,
): Promise<PagedResult> {
  const first = await get(path);
  if (!first.ok) return { ok: false, rows: [], meta: {}, pages: 0, complete: false };
  const byId = new Map<string, any>();
  const take = (data: unknown): number => {
    let added = 0;
    for (const r of asArray(data, ...listKeys)) {
      const id = r && typeof r === 'object' ? idOf(r) : null;
      if (id === null) continue;
      if (!byId.has(id)) added++;
      byId.set(id, r);
    }
    return added;
  };
  const meta = pagingFields(first.data);
  const size = take(first.data);
  let m = meta;
  let pageNo = firstNumber(meta, ['page', 'current_page', 'page_number']) ?? 1;
  let lastAdded = size;
  let pages = 1;
  let complete = true;

  while (size > 0 && pages < MAX_PAGES) {
    const more = moreToRead(m, byId.size, pageNo);
    if (more === 'no') break;
    if (more === 'unknown') {
      if (memory.style && lastAdded < size) break; // a short page is the last one
      if (!memory.style && Date.now() < memory.quietUntil) break;
    }
    const lastId = [...byId.keys()].pop()!;
    let found = false;
    let failed = false;
    let ended = false;
    for (const c of candidates(m, { seen: byId.size, pageNo, lastId }, memory.style)) {
      const res = await get(`${path}?${c.query}`);
      if (!res.ok) {
        // 4xx = this system does not know the parameter. Anything else is a real failure.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) continue;
        failed = true;
        break;
      }
      const added = take(res.data);
      if (added > 0) {
        memory.style = c.style;
        m = pagingFields(res.data);
        lastAdded = added;
        pageNo++;
        pages++;
        found = true;
        break;
      }
      // The known way of asking brought nothing new: the end (some systems still send a "next" then).
      if (memory.style === c.style && pages > 1) {
        ended = true;
        break;
      }
      if (more === 'unknown' && memory.style === c.style) break;
    }
    if (found) continue;
    const total = firstNumber(m, ['total', 'total_count', 'total_bookings', 'total_items', 'total_results']);
    complete = !failed && (more !== 'yes' || (ended && (total === null || byId.size >= total)));
    if (!memory.style && !failed) memory.quietUntil = Date.now() + 60_000;
    break;
  }
  return { ok: true, rows: [...byId.values()], meta, pages, complete };
}
