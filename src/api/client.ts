import type { HotelClock } from '../domain/time.js';
import { explainHotelFailure, hotelAction } from '../util/errors.js';
import type { Logger } from '../util/logger.js';

export interface ApiResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
  ms: number;
}

/** 0 = guest-facing writes (assign, reply), 1 = staff writes, 2 = background polling. */
export type Priority = 0 | 1 | 2;

export interface ApiStats {
  requests: number;
  ok: number;
  errors: number;
  retries: number;
  rateLimited: number;
  timeouts: number;
  consecutiveFailures: number;
  lastError: string | null;
  lastErrorAt: number;
  latencyMs: number;
  byEndpoint: Record<string, { n: number; errors: number }>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WINDOW_MS = 1150;

export function looksAlreadyDone(error: string | null | undefined): boolean {
  return !!error && /already|duplicate|exists|twice|once/i.test(error);
}

/**
 * Careful client for the old hotel system:
 *  - never more than N requests in any rolling second (the limit is 5, default 4), with a small
 *    gap between requests so bursts are smoothed out;
 *  - guest-facing writes jump the queue ahead of polling;
 *  - retries with backoff on timeouts, 429 and 5xx; pauses everything when told to slow down;
 *  - reads hotel_time from every answer to keep the hotel clock in sync.
 */
export class HotelApi {
  readonly stats: ApiStats = {
    requests: 0,
    ok: 0,
    errors: 0,
    retries: 0,
    rateLimited: 0,
    timeouts: 0,
    consecutiveFailures: 0,
    lastError: null,
    lastErrorAt: 0,
    latencyMs: 0,
    byEndpoint: {},
  };
  private waiters: { priority: Priority; seq: number; resolve: () => void }[] = [];
  private starts: number[] = [];
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pausedUntil = 0;
  private lastStart = 0;

  constructor(
    private readonly opts: {
      baseUrl: string;
      apiKey: string;
      maxPerSecond: number;
      timeoutMs: number;
      clock: HotelClock;
      log: Logger;
      dryRun?: boolean;
      minGapMs?: number;
    },
  ) {}

  get recentRps(): number {
    const now = Date.now();
    return this.starts.filter((t) => now - t < 1000).length;
  }

  get queueLength(): number {
    return this.waiters.length;
  }

  get(path: string, priority: Priority = 2): Promise<ApiResult> {
    return this.request('GET', path, undefined, { priority });
  }

  post(path: string, body: unknown, priority: Priority = 0): Promise<ApiResult> {
    return this.request('POST', path, body, { priority });
  }

  async request<T = any>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    o: { priority?: Priority; attempts?: number } = {},
  ): Promise<ApiResult<T>> {
    const attempts = o.attempts ?? (method === 'GET' ? 4 : 3);
    let result: ApiResult<T> = { ok: false, status: 0, data: null, error: 'not sent', ms: 0 };
    for (let attempt = 1; attempt <= attempts; attempt++) {
      await this.acquire(o.priority ?? (method === 'GET' ? 2 : 0));
      result = await this.once<T>(method, path, body);
      if (result.ok) return result;
      const retryable = result.status === 0 || result.status === 429 || result.status >= 500;
      if (!retryable || attempt === attempts) break;
      if (method === 'POST' && looksAlreadyDone(result.error)) break;
      this.stats.retries++;
      const wait = result.status === 429 ? 1100 : Math.min(4000, 300 * 2 ** (attempt - 1)) + Math.random() * 250;
      await sleep(wait);
    }
    return result;
  }

  private acquire(priority: Priority): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push({ priority, seq: this.seq++, resolve });
      this.waiters.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
      this.schedule(0);
    });
  }

  private schedule(delay: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, Math.max(0, delay));
  }

  private pump(): void {
    if (!this.waiters.length) return;
    const now = Date.now();
    // The window is a little longer than a second: network delay can bunch requests together by
    // the time they reach the server, and the server is the one counting.
    this.starts = this.starts.filter((t) => now - t < WINDOW_MS);
    if (now < this.pausedUntil) return this.schedule(this.pausedUntil - now);
    if (this.starts.length >= this.opts.maxPerSecond) return this.schedule(WINDOW_MS - (now - this.starts[0]) + 5);
    const gap = this.opts.minGapMs ?? 120;
    const sinceLast = now - this.lastStart;
    if (sinceLast < gap) return this.schedule(gap - sinceLast);
    const w = this.waiters.shift()!;
    this.lastStart = now;
    this.starts.push(now);
    w.resolve();
    if (this.waiters.length) this.schedule(gap);
  }

  private async once<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<ApiResult<T>> {
    if (method === 'POST' && this.opts.dryRun) {
      this.opts.log.info(`[dry-run] POST ${path} ${JSON.stringify(body)}`);
      return { ok: true, status: 200, data: { dry_run: true } as T, error: null, ms: 0 };
    }
    const key = `${method} ${path.split('?')[0]}`;
    const ep = (this.stats.byEndpoint[key] ??= { n: 0, errors: 0 });
    ep.n++;
    this.stats.requests++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
    const started = Date.now();
    try {
      const res = await fetch(this.opts.baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      const ms = Date.now() - started;
      this.stats.latencyMs = this.stats.latencyMs ? this.stats.latencyMs * 0.8 + ms * 0.2 : ms;
      let data: any = null;
      let parseFailed = false;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          parseFailed = true;
        }
      }
      if (data && typeof data === 'object' && 'hotel_time' in data) this.opts.clock.observe(data.hotel_time);
      if (res.status === 429) {
        this.stats.rateLimited++;
        const ra = Number(res.headers.get('retry-after'));
        this.pausedUntil = Date.now() + (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 10) * 1000 : 1000);
      }
      // The answer may carry its own reason ({"error": "..."}) even with a 200 status.
      let serverMessage: string | null = null;
      let refusedIn200 = false;
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const e = data.error ?? (data.ok === false || data.success === false ? (data.message ?? data.detail ?? 'refused') : null);
        if (e) {
          serverMessage = typeof e === 'string' ? e : (e.message ?? JSON.stringify(e));
          refusedIn200 = res.ok;
        } else if (!res.ok) {
          const m = data.message ?? data.detail;
          if (m) serverMessage = typeof m === 'string' ? m : JSON.stringify(m);
        }
      } else if (!res.ok && text && !data) {
        serverMessage = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || null;
      }
      let error: string | null = null;
      if (refusedIn200) error = `the hotel system refused: "${serverMessage}"`;
      else if (!res.ok || parseFailed) {
        error = explainHotelFailure({ method, path, status: res.status, serverMessage, invalidJson: res.ok && parseFailed });
      }
      const ok = res.ok && !error;
      if (ok) {
        this.stats.ok++;
        this.stats.consecutiveFailures = 0;
      } else {
        this.recordError(ep, `${hotelAction(method, path)} failed: ${error}`);
      }
      return { ok, status: parseFailed && res.ok ? 502 : res.status, data, error, ms };
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      if (aborted) this.stats.timeouts++;
      const error = aborted
        ? explainHotelFailure({ method, path, status: 0, timeoutMs: this.opts.timeoutMs })
        : explainHotelFailure({ method, path, status: 0, networkError: e });
      this.recordError(ep, `${hotelAction(method, path)} failed: ${error}`);
      return { ok: false, status: 0, data: null, error, ms: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  }

  private recordError(ep: { errors: number }, message: string): void {
    ep.errors++;
    this.stats.errors++;
    this.stats.consecutiveFailures++;
    this.stats.lastError = message;
    this.stats.lastErrorAt = Date.now();
    this.opts.log.debug(message);
  }
}
