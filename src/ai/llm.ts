import { z } from 'zod';
import type { AiConfig } from '../config.js';
import { type AiFailureKind, explainAiFailure } from '../util/errors.js';

export interface LlmImage {
  mediaType: string;
  base64: string;
}

export interface LlmRequest<T> {
  label: string;
  system: string;
  user: string;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  images?: LlmImage[];
  vision?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmStats {
  calls: number;
  ok: number;
  failures: number;
  timeouts: number;
  avgMs: number;
  lastError: string | null;
  byLabel: Record<string, { n: number; ok: number }>;
}

export interface ProviderCheck {
  label: string;
  ok: boolean;
  model: string;
  visionModel: string | null;
  visionOk: boolean;
  ms: number;
  message: string;
}

export class AiError extends Error {
  constructor(
    message: string,
    readonly kind: AiFailureKind,
    readonly provider = '',
  ) {
    super(message);
    this.name = 'AiError';
  }
}

/** Pulls the first JSON object out of a model answer (handles ```json fences and chatter). */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    /* fall through */
  }
  const start = cleaned.indexOf('{');
  if (start < 0) throw new Error('no JSON object in model answer');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
    }
  }
  throw new Error('unbalanced JSON in model answer');
}

/** A 24x24 red square, used to check that a provider accepts photos. */
const TEST_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAALElEQVR4XmO8IyfHQA3ARA1DQGDUIMJgNIwIg9EwIgxGw4gwGA0jwmDwhREAJl4BSHKALLMAAAAASUVORK5CYII=';

const GROQ_TEXT = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'qwen/qwen3-32b',
  'llama-3.1-8b-instant',
];
const GROQ_VISION = ['meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct'];
const GEMINI_PROBE = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-001', 'gemini-2.0-flash'];

/** Newest stable "flash" model in a Gemini model list. */
export function pickGeminiModel(names: string[]): string | null {
  return (
    names
      .filter((n) => /^gemini-[\d.]+-flash(-lite)?(-preview[\w.-]*|-\d{3})?$|^gemini-flash-latest$/.test(n))
      .map((n) => {
        const v = n === 'gemini-flash-latest' ? 2.55 : Number(n.match(/gemini-([\d.]+)/)?.[1] ?? 0);
        return { n, score: v * 10 - (/lite/.test(n) ? 6 : 0) - (/preview|exp/.test(n) ? 3 : 0) - (/-\d{3}$/.test(n) ? 0.5 : 0) };
      })
      .sort((a, b) => b.score - a.score)[0]?.n ?? null
  );
}

interface HttpResult {
  ok: boolean;
  status: number;
  data: any;
  serverMessage: string | null;
  timedOut: boolean;
  networkError?: unknown;
}

/** One AI provider: Groq, Gemini, OpenAI, Anthropic, OpenRouter or a local Ollama. */
export class AiProvider {
  model: string;
  visionModel: string | null;
  disabled: string | null = null;
  coolUntil = 0;
  resolved = false;
  calls = 0;
  okCalls = 0;
  avgMs = 0;
  private geminiEndpoint: 'studio' | 'vertex' = 'studio';
  private compat = { jsonMode: true, maxTokensKey: 'max_tokens' as 'max_tokens' | 'max_completion_tokens', temperature: true, thinkingOff: true };

  constructor(
    readonly cfg: AiConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.model = cfg.model || 'auto';
    this.visionModel = cfg.visionModel || 'auto';
  }

  get label(): string {
    return this.cfg.label;
  }

  usable(): boolean {
    return !this.disabled && Date.now() >= this.coolUntil;
  }

  private async http(url: string, init: RequestInit, timeoutMs: number): Promise<HttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      const text = await res.text();
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      let serverMessage: string | null = null;
      if (!res.ok) {
        const e = Array.isArray(data) ? data[0]?.error : data?.error;
        serverMessage = (typeof e === 'string' ? e : (e?.message ?? data?.message)) ?? (text ? text.slice(0, 200) : null);
      }
      return { ok: res.ok, status: res.status, data, serverMessage, timedOut: false };
    } catch (e) {
      const timedOut = (e as Error).name === 'AbortError';
      return { ok: false, status: 0, data: null, serverMessage: null, timedOut, networkError: timedOut ? undefined : e };
    } finally {
      clearTimeout(timer);
    }
  }

  private failure(r: HttpResult, model: string, timeoutMs: number): AiError {
    const { message, kind } = explainAiFailure({
      label: this.label,
      envName: this.cfg.envName,
      model,
      status: r.status,
      serverMessage: r.serverMessage,
      timeoutMs: r.timedOut ? timeoutMs : undefined,
      networkError: r.networkError,
    });
    return new AiError(message, kind, this.label);
  }

  /** Picks a model the key really has (so model renames never break the run). */
  async resolve(): Promise<void> {
    if (this.resolved) return;
    if (this.cfg.provider === 'gemini') await this.resolveGemini();
    else if (this.label === 'Groq' && (this.model === 'auto' || this.visionModel === 'auto')) await this.resolveFromList(GROQ_TEXT, GROQ_VISION);
    else if (this.model === 'auto') throw new AiError(`${this.label} needs a model name - set it in .env`, 'model', this.label);
    if (this.visionModel === 'auto') this.visionModel = this.model;
    this.resolved = true;
  }

  private async resolveFromList(textPref: string[], visionPref: string[]): Promise<void> {
    const r = await this.http(`${this.cfg.baseUrl.replace(/\/+$/, '')}/models`, { headers: { authorization: `Bearer ${this.cfg.apiKey}` } }, 10000);
    if (!r.ok) throw this.failure(r, this.model, 10000);
    const ids: string[] = (r.data?.data ?? []).map((m: { id: string }) => String(m.id));
    const usable = ids.filter((id) => !/whisper|tts|guard|playai|distil|compound|orpheus|prompt|safeguard/i.test(id));
    if (this.model === 'auto') this.model = textPref.find((m) => ids.includes(m)) ?? usable[0] ?? textPref[0];
    if (this.visionModel === 'auto') this.visionModel = visionPref.find((m) => ids.includes(m)) ?? usable.find((id) => /vision|llama-4/i.test(id)) ?? null;
  }

  private async resolveGemini(): Promise<void> {
    // 1. Google AI Studio keys ("AIza...") can list their models.
    const list = await this.http('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': this.cfg.apiKey ?? '' } }, 10000);
    if (list.ok) {
      const names: string[] = (list.data?.models ?? [])
        .filter((m: { supportedGenerationMethods?: string[] }) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
        .map((m: { name: string }) => String(m.name).replace(/^models\//, ''));
      this.geminiEndpoint = 'studio';
      if (this.model === 'auto') this.model = pickGeminiModel(names) ?? 'gemini-2.5-flash';
      return;
    }
    if (list.networkError !== undefined || list.timedOut) throw this.failure(list, 'model list', 10000);
    // 2. Vertex AI express-mode keys ("AQ...") work on Vertex AI; find a model that answers.
    let last: AiError | null = null;
    for (const m of this.model === 'auto' ? GEMINI_PROBE : [this.model]) {
      try {
        this.geminiEndpoint = 'vertex';
        await this.gemini(m, { label: 'check', system: 'Answer with JSON only.', user: 'Return {"ok": true}', schema: z.any(), maxTokens: 40, timeoutMs: 15000 });
        this.model = m;
        return;
      } catch (e) {
        last = e as AiError;
        if (last.kind === 'auth' || last.kind === 'network') break;
      }
    }
    const studio = this.failure(list, this.model, 10000).message;
    throw new AiError(
      `${studio}; Vertex AI did not accept it either (${last?.message ?? 'no answer'}). Check ${this.cfg.envName} in .env - a Google AI Studio key starts with "AIza" (create one at aistudio.google.com/apikey)`,
      last?.kind === 'network' ? 'network' : 'auth',
      this.label,
    );
  }

  async complete<T>(req: LlmRequest<T>): Promise<string> {
    const model = req.vision ? (this.visionModel ?? this.model) : this.model;
    if (this.cfg.provider === 'gemini') return this.gemini(model, req);
    if (this.cfg.provider === 'anthropic') return this.anthropic(model, req);
    return this.openai(model, req);
  }

  private timeout<T>(req: LlmRequest<T>): number {
    return req.timeoutMs ?? this.cfg.timeoutMs;
  }

  private async gemini<T>(model: string, req: LlmRequest<T>): Promise<string> {
    const timeoutMs = this.timeout(req);
    const url =
      this.geminiEndpoint === 'studio'
        ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
        : `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const generationConfig: Record<string, unknown> = {
        temperature: 0,
        maxOutputTokens: Math.max(req.maxTokens ?? 900, 256),
        responseMimeType: 'application/json',
      };
      if (this.compat.thinkingOff && /2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
      const body = {
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [
          {
            role: 'user',
            parts: [...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.base64 } })), { text: req.user }],
          },
        ],
        generationConfig,
      };
      const r = await this.http(
        url,
        { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': this.cfg.apiKey ?? '' }, body: JSON.stringify(body) },
        timeoutMs,
      );
      if (!r.ok) {
        if (r.status === 400 && this.compat.thinkingOff && /thinking/i.test(r.serverMessage ?? '')) {
          this.compat.thinkingOff = false;
          continue;
        }
        throw this.failure(r, model, timeoutMs);
      }
      const cand = r.data?.candidates?.[0];
      const text = (cand?.content?.parts ?? [])
        .filter((p: { thought?: boolean }) => !p.thought)
        .map((p: { text?: string }) => p.text ?? '')
        .join('');
      if (!text) {
        const why = cand?.finishReason ?? r.data?.promptFeedback?.blockReason ?? 'empty answer';
        throw new AiError(`${this.label} gave no text (${why})`, 'format', this.label);
      }
      return text;
    }
    throw new AiError(`${this.label} kept refusing the request`, 'bad_request', this.label);
  }

  private async anthropic<T>(model: string, req: LlmRequest<T>): Promise<string> {
    const timeoutMs = this.timeout(req);
    const content: unknown[] = (req.images ?? []).map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } }));
    content.push({ type: 'text', text: req.user });
    const r = await this.http(
      `${this.cfg.baseUrl.replace(/\/+$/, '')}/v1/messages`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.cfg.apiKey ?? '', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: req.maxTokens ?? 900, temperature: 0, system: req.system, messages: [{ role: 'user', content }] }),
      },
      timeoutMs,
    );
    if (!r.ok) throw this.failure(r, model, timeoutMs);
    return (r.data?.content ?? [])
      .filter((c: { type: string }) => c.type === 'text')
      .map((c: { text: string }) => c.text)
      .join('\n');
  }

  private async openai<T>(model: string, req: LlmRequest<T>): Promise<string> {
    const timeoutMs = this.timeout(req);
    const userContent = req.images?.length
      ? [
          { type: 'text', text: req.user },
          ...req.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mediaType};base64,${img.base64}` } })),
        ]
      : req.user;
    // Providers accept slightly different parameters; adapt once and remember.
    for (let attempt = 0; attempt < 4; attempt++) {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: userContent },
        ],
        [this.compat.maxTokensKey]: req.maxTokens ?? 900,
      };
      if (this.compat.temperature) body.temperature = 0;
      if (this.compat.jsonMode) body.response_format = { type: 'json_object' };
      const r = await this.http(
        `${this.cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` }, body: JSON.stringify(body) },
        timeoutMs,
      );
      if (r.ok) return r.data?.choices?.[0]?.message?.content ?? '';
      const msg = r.serverMessage ?? '';
      if (r.status === 400) {
        if (/response_format|json_object|json mode/i.test(msg) && this.compat.jsonMode) {
          this.compat.jsonMode = false;
          continue;
        }
        if (/max_tokens/i.test(msg) && this.compat.maxTokensKey === 'max_tokens') {
          this.compat.maxTokensKey = 'max_completion_tokens';
          continue;
        }
        if (/temperature/i.test(msg) && this.compat.temperature) {
          this.compat.temperature = false;
          continue;
        }
      }
      throw this.failure(r, model, timeoutMs);
    }
    throw new AiError(`${this.label} kept refusing the request`, 'bad_request', this.label);
  }
}

/** Which provider each job prefers; the others are the fallback. */
const ROUTES: Record<string, string[]> = {
  notice: ['Gemini', 'Anthropic', 'OpenAI', 'OpenRouter', 'Groq', 'Ollama'],
  photo: ['Gemini', 'Anthropic', 'OpenAI', 'OpenRouter', 'Groq', 'Ollama'],
  default: ['Groq', 'Gemini', 'OpenAI', 'Anthropic', 'OpenRouter', 'Ollama'],
};

/**
 * The AI gateway used by the autopilot. Each job goes to the provider that suits it (fast Groq for
 * guest messages and comments, stronger Gemini for the notice and photos). If one fails, the next
 * one is tried, and the caller still has its rules fallback. A rejected key switches that provider
 * off with a clear message; a usage limit pauses it for a while.
 */
export class LlmClient {
  readonly stats: LlmStats = { calls: 0, ok: 0, failures: 0, timeouts: 0, avgMs: 0, lastError: null, byLabel: {} };
  readonly providers: AiProvider[];
  lastUsed = '';
  onWarn: (message: string) => void = () => {};
  private active = 0;
  private waiting: (() => void)[] = [];
  private warned = new Set<string>();

  constructor(
    readonly cfg: AiConfig,
    providers?: AiConfig[],
    fetchImpl: typeof fetch = fetch,
  ) {
    const list = providers ?? (cfg.provider !== 'none' && cfg.apiKey ? [cfg] : []);
    this.providers = list.filter((p) => p.provider !== 'none' && p.apiKey).map((p) => new AiProvider(p, fetchImpl));
  }

  get available(): boolean {
    return this.providers.some((p) => !p.disabled);
  }

  get description(): string {
    if (!this.providers.length) return 'Rules only (no AI key)';
    return this.providers
      .map((p) => (p.disabled ? `${p.label} off` : `${p.label}${p.resolved ? ` ${p.model}` : ''}`))
      .join(' + ');
  }

  private route(label: string): AiProvider[] {
    const pref = ROUTES[label] ?? ROUTES.default;
    const rank = (p: AiProvider) => {
      const i = pref.indexOf(p.label);
      return i < 0 ? 99 : i;
    };
    const primary = this.providers[0];
    return [...this.providers].sort((a, b) => {
      if (this.cfg.preferred && a === primary) return -1;
      if (this.cfg.preferred && b === primary) return 1;
      return rank(a) - rank(b);
    });
  }

  private slot(): Promise<void> {
    if (this.active < this.cfg.maxConcurrent) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve) =>
      this.waiting.push(() => {
        this.active++;
        resolve();
      }),
    );
  }

  private note(p: AiProvider, err: AiError): void {
    switch (err.kind) {
      case 'auth':
        p.disabled = err.message;
        break;
      case 'model':
        if (!p.cfg.model || p.cfg.model === 'auto') {
          p.resolved = false;
          p.model = 'auto';
          p.visionModel = p.cfg.visionModel || 'auto';
          p.coolUntil = Date.now() + 5000;
        } else p.disabled = `${err.message} - change the model name in .env`;
        break;
      case 'quota': {
        const m = err.message.match(/(?:try again|retry) in (?:(\d+)m)?\s*([\d.]+)s/i) ?? err.message.match(/retry(?:Delay)?\D{0,5}([\d.]+)s/i);
        const secs = m ? (m.length > 2 ? Number(m[1] ?? 0) * 60 + Number(m[2]) : Number(m[1])) : 30;
        p.coolUntil = Date.now() + Math.min(120, Math.max(5, secs)) * 1000;
        break;
      }
      case 'timeout':
        this.stats.timeouts++;
        p.coolUntil = Date.now() + 8000;
        break;
      case 'network':
      case 'server':
        p.coolUntil = Date.now() + 10000;
        break;
      default:
        break;
    }
    const key = `${p.label}:${err.kind}`;
    if (!this.warned.has(key) || err.kind === 'quota') {
      this.warned.add(key);
      const after = p.disabled ? `${p.label} is switched off until the program restarts.` : p.coolUntil > Date.now() ? `Using the other provider or the rules meanwhile.` : '';
      this.onWarn(`AI: ${err.message}. ${after}`.trim());
    }
  }

  async json<T>(req: LlmRequest<T>): Promise<T> {
    const order = this.route(req.label).filter((p) => p.usable());
    if (!order.length) throw new AiError(this.providers.length ? 'every AI provider is paused or switched off right now' : 'no AI key is set', 'unavailable');
    await this.slot();
    this.stats.calls++;
    const lbl = (this.stats.byLabel[req.label] ??= { n: 0, ok: 0 });
    lbl.n++;
    const failures: string[] = [];
    try {
      for (const p of order) {
        const started = Date.now();
        p.calls++;
        try {
          await p.resolve();
          if (req.vision && !p.visionModel) {
            failures.push(`${p.label} has no model that can look at photos`);
            continue;
          }
          const text = await p.complete(req);
          let raw: unknown;
          try {
            raw = extractJson(text);
          } catch {
            throw new AiError(`${p.label} answered, but not with the JSON that was asked for`, 'format', p.label);
          }
          const parsed = req.schema.safeParse(raw);
          if (!parsed.success) {
            const issue = parsed.error.issues[0];
            throw new AiError(`${p.label} answered with JSON in the wrong shape (${issue?.path.join('.') || 'top level'}: ${issue?.message})`, 'format', p.label);
          }
          const ms = Date.now() - started;
          p.okCalls++;
          p.avgMs = p.avgMs ? p.avgMs * 0.8 + ms * 0.2 : ms;
          this.stats.ok++;
          lbl.ok++;
          this.stats.avgMs = this.stats.avgMs ? this.stats.avgMs * 0.8 + ms * 0.2 : ms;
          this.lastUsed = `${p.label} ${req.vision ? p.visionModel : p.model}`;
          return parsed.data;
        } catch (e) {
          const err = e instanceof AiError ? e : new AiError(`${p.label}: ${(e as Error).message}`, 'server', p.label);
          this.note(p, err);
          failures.push(err.message);
        }
      }
      this.stats.failures++;
      const message = failures.join('; ') || 'no AI provider could take the job';
      this.stats.lastError = `${req.label}: ${message}`.slice(0, 400);
      throw new AiError(message, 'unavailable');
    } finally {
      this.active--;
      const next = this.waiting.shift();
      if (next) next();
    }
  }

  /** Tries every configured key with a tiny request (and a tiny photo) and says in plain words what works. */
  async check(): Promise<ProviderCheck[]> {
    const ok = z.object({ ok: z.boolean() });
    const colour = z.object({}).passthrough();
    const out: ProviderCheck[] = [];
    for (const p of this.providers) {
      const started = Date.now();
      try {
        await p.resolve();
        const text = await p.complete({ label: 'check', system: 'You answer with JSON only.', user: 'Return exactly this JSON: {"ok": true}', schema: ok, maxTokens: 60, timeoutMs: 20000 });
        if (!ok.safeParse(extractJson(text)).success) throw new AiError(`${p.label} answered, but not with valid JSON`, 'format', p.label);
        const ms = Date.now() - started;
        let visionOk = false;
        let photo = 'no model that can look at photos (photo checks go to the supervisor)';
        if (p.visionModel) {
          try {
            const t = await p.complete({
              label: 'check',
              system: 'You answer with JSON only.',
              user: 'What is the main colour of this picture? Answer as JSON: {"colour": "..."}',
              images: [{ mediaType: 'image/png', base64: TEST_PNG }],
              vision: true,
              schema: colour,
              maxTokens: 60,
              timeoutMs: 25000,
            });
            extractJson(t);
            visionOk = true;
            photo = `photo checks work (${p.visionModel})`;
          } catch (e) {
            photo = `photo checks do not work: ${(e as Error).message}`;
          }
        }
        out.push({ label: p.label, ok: true, model: p.model, visionModel: p.visionModel, visionOk, ms, message: `${p.label} works: ${p.model} answered in ${ms} ms; ${photo}` });
      } catch (e) {
        const err = e instanceof AiError ? e : new AiError((e as Error).message, 'server', p.label);
        if (err.kind === 'auth') p.disabled = err.message;
        out.push({ label: p.label, ok: false, model: p.model, visionModel: p.visionModel, visionOk: false, ms: 0, message: `${p.label} does not work: ${err.message}` });
      }
    }
    return out;
  }
}
