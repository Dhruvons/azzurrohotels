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
  /** How long the provider asked us to wait (from a usage-limit answer), in seconds. */
  retryAfter: number | null = null;
  constructor(
    message: string,
    readonly kind: AiFailureKind,
    readonly provider = '',
  ) {
    super(message);
    this.name = 'AiError';
  }
}

function retrySeconds(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = text.match(/(?:try again|retry) in (?:(\d+)m)?\s*([\d.]+)\s*s/i) ?? text.match(/retry(?:Delay)?\D{0,6}([\d.]+)\s*s/i);
  if (!m) return null;
  return m.length > 2 ? Number(m[1] ?? 0) * 60 + Number(m[2]) : Number(m[1]);
}

/** Pulls the first JSON object out of a model answer (handles ```json fences and chatter). */
export function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .trim();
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

/** Fast models that answer straight away come first; "reasoning" models think before answering and are slower. */
const GROQ_TEXT = [
  'llama-3.3-70b-versatile',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'moonshotai/kimi-k2-instruct-0905',
  'moonshotai/kimi-k2-instruct',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
];
const GROQ_VISION = ['meta-llama/llama-4-scout-17b-16e-instruct', 'meta-llama/llama-4-maverick-17b-128e-instruct'];
const GEMINI_FAST = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.0-flash-001'];

export const isReasoningModel = (id: string) => /gpt-oss|qwen3|qwq|deepseek-r1|r1-distill|thinking|magistral|reason/i.test(id);

/**
 * Gemini models in the order to try. "Lite" models answer fastest and are plenty for this work, so
 * the newest stable lite model comes first, then the newest stable flash, then previews; the
 * "-latest" aliases come last because they can point at slow thinking models.
 */
export function rankGeminiModels(names: string[]): string[] {
  const flash = names.filter((n) => /^gemini-[\d.]+-flash(-lite)?(-preview[\w.-]*|-\d{3})?$|^gemini-flash(-lite)?-latest$/.test(n));
  const score = (n: string) => {
    if (/latest/.test(n)) return -100 + (/lite/.test(n) ? 1 : 0);
    const v = Number(n.match(/gemini-([\d.]+)/)?.[1] ?? 0);
    return v * 10 + (/lite/.test(n) ? 5 : 0) - (/preview|exp/.test(n) ? 40 : 0) - (/-\d{3}$/.test(n) ? 0.5 : 0);
  };
  return [...flash].sort((a, b) => score(b) - score(a));
}

/** Google's 404 often names the model to use instead ("use models/gemini-3.5-flash-lite"). */
export function suggestedModel(message: string | null | undefined): string | null {
  // Dots only between letters/digits, so "use models/gemini-3.5-flash-lite." gives gemini-3.5-flash-lite.
  return message?.match(/use (?:the )?(?:models\/)?((?:gemini|gemma)-[\w-]+(?:\.[\w-]+)*)/i)?.[1] ?? null;
}

export function pickGeminiModel(names: string[]): string | null {
  return rankGeminiModels(names)[0] ?? null;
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
  /** Failures in a row; three in a row switch to the next model or pause the provider. */
  strikes = 0;
  /** Tokens-per-minute limit learned from a usage-limit answer, and what we spent recently. */
  tpmLimit: number | null = null;
  private spent: { at: number; tokens: number }[] = [];

  /** Rough token count of a request (about 4 characters per token, plus the answer). */
  static estimate<T>(req: LlmRequest<T>): number {
    return Math.ceil((req.system.length + req.user.length) / 4) + (req.maxTokens ?? 900) / 2 + (req.images?.length ?? 0) * 600;
  }

  /** Seconds to wait before this request fits in the learned per-minute limit (0 = go now). */
  waitFor(tokens: number): number {
    if (!this.tpmLimit) return 0;
    const now = Date.now();
    this.spent = this.spent.filter((x) => now - x.at < 60_000);
    let used = this.spent.reduce((a, x) => a + x.tokens, 0);
    if (used + tokens <= this.tpmLimit * 0.9) return 0;
    for (const x of this.spent) {
      used -= x.tokens;
      if (used + tokens <= this.tpmLimit * 0.9) return Math.max(0, (x.at + 60_000 - now) / 1000);
    }
    return 60;
  }

  record(tokens: number): void {
    this.spent.push({ at: Date.now(), tokens });
  }
  /** Models this key can use, best first (filled when the model is picked automatically). */
  textCandidates: string[] = [];
  visionCandidates: string[] = [];
  endpoint = '';
  private geminiEndpoint: 'studio' | 'vertex' = 'studio';
  private compat = {
    jsonMode: true,
    maxTokensKey: 'max_tokens' as 'max_tokens' | 'max_completion_tokens',
    temperature: true,
    thinkingOff: true,
    thinkingLevel: 'minimal' as 'minimal' | 'low' | null,
    reasoningEffort: true,
  };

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
    const hint = r.status === 404 ? suggestedModel(r.serverMessage) : null;
    const { message, kind } = explainAiFailure({
      label: this.label,
      envName: this.cfg.envName,
      model,
      status: r.status,
      serverMessage: r.serverMessage,
      timeoutMs: r.timedOut ? timeoutMs : undefined,
      networkError: r.networkError,
    });
    const err = new AiError(hint ? `${message} - Google suggests ${hint}` : message, kind, this.label);
    err.retryAfter = r.status === 429 ? retrySeconds(r.serverMessage) : null;
    return err;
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
    const usable = ids.filter((id) => !/whisper|tts|guard|playai|distil|compound|orpheus|prompt|safeguard|allam/i.test(id));
    this.endpoint = this.cfg.baseUrl;
    this.textCandidates = [...textPref.filter((m) => ids.includes(m)), ...usable.filter((m) => !textPref.includes(m) && !isReasoningModel(m)), ...usable.filter((m) => !textPref.includes(m) && isReasoningModel(m))];
    this.visionCandidates = [...visionPref.filter((m) => ids.includes(m)), ...usable.filter((id) => /vision|llama-4/i.test(id) && !visionPref.includes(id))];
    if (this.model === 'auto') this.model = this.textCandidates[0] ?? textPref[0];
    if (this.visionModel === 'auto') this.visionModel = this.visionCandidates[0] ?? null;
  }

  private async resolveGemini(): Promise<void> {
    // 1. Google AI Studio keys ("AIza...") can list their models.
    const list = await this.http('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': this.cfg.apiKey ?? '' } }, 10000);
    if (list.ok) {
      const names: string[] = (list.data?.models ?? [])
        .filter((m: { supportedGenerationMethods?: string[] }) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
        .map((m: { name: string }) => String(m.name).replace(/^models\//, ''));
      this.geminiEndpoint = 'studio';
      this.endpoint = 'Google AI Studio';
      this.textCandidates = rankGeminiModels(names);
      this.visionCandidates = [...this.textCandidates];
      if (this.model === 'auto') this.model = this.textCandidates[0] ?? 'gemini-2.5-flash';
      return;
    }
    if (list.networkError !== undefined || list.timedOut) throw this.failure(list, 'model list', 10000);
    // 2. Vertex AI express-mode keys ("AQ...") work on Vertex AI; find a model that answers.
    let last: AiError | null = null;
    for (const m of this.model === 'auto' ? GEMINI_FAST.filter((x) => !/latest/.test(x)) : [this.model]) {
      try {
        this.geminiEndpoint = 'vertex';
        this.endpoint = 'Vertex AI';
        await this.gemini(m, { label: 'check', system: 'Answer with JSON only.', user: 'Return {"ok": true}', schema: z.any(), maxTokens: 200, timeoutMs: 15000 });
        this.model = m;
        this.textCandidates = [m];
        this.visionCandidates = [m];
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
    for (let attempt = 0; attempt < 4; attempt++) {
      const url =
        this.geminiEndpoint === 'studio'
          ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`
          : `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
      const generationConfig: Record<string, unknown> = {
        temperature: 0,
        maxOutputTokens: Math.max(req.maxTokens ?? 900, 512),
        responseMimeType: 'application/json',
      };
      // Thinking makes answers slow; we need quick, simple JSON.
      if (this.compat.thinkingOff && /2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
      else if (this.compat.thinkingLevel && /gemini-([3-9]|flash-latest|flash-lite-latest)/.test(model)) generationConfig.thinkingConfig = { thinkingLevel: this.compat.thinkingLevel };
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
        if (r.status === 400 && /thinking/i.test(r.serverMessage ?? '')) {
          if (/2\.5/.test(model) && this.compat.thinkingOff) this.compat.thinkingOff = false;
          else if (this.compat.thinkingLevel === 'minimal') this.compat.thinkingLevel = 'low';
          else this.compat.thinkingLevel = null;
          continue;
        }
        const hint = r.status === 404 ? suggestedModel(r.serverMessage) : null;
        if (hint && hint !== model && (!this.cfg.model || this.cfg.model === 'auto')) {
          model = hint;
          this.model = hint;
          if (!this.cfg.visionModel || this.cfg.visionModel === 'auto') this.visionModel = hint;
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
    const reasoning = isReasoningModel(model);
    let jsonMode = this.compat.jsonMode;
    for (let attempt = 0; attempt < 5; attempt++) {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: userContent },
        ],
        // Reasoning models spend tokens thinking before they answer; give them room.
        [this.compat.maxTokensKey]: reasoning ? Math.max(req.maxTokens ?? 900, 2500) : (req.maxTokens ?? 900),
      };
      if (this.compat.temperature) body.temperature = 0;
      if (jsonMode) body.response_format = { type: 'json_object' };
      if (reasoning && this.compat.reasoningEffort) body.reasoning_effort = 'low';
      const r = await this.http(
        `${this.cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` }, body: JSON.stringify(body) },
        timeoutMs,
      );
      if (r.ok) return r.data?.choices?.[0]?.message?.content ?? '';
      const msg = r.serverMessage ?? '';
      if (r.status === 400) {
        // Groq checks JSON-mode answers itself and rejects anything that is not perfect JSON. The
        // rejected text is often usable (we extract the JSON ourselves); otherwise ask again
        // without JSON mode.
        const err = r.data?.error;
        if (err?.code === 'json_validate_failed' || /failed to validate json|failed_generation/i.test(msg)) {
          if (typeof err?.failed_generation === 'string' && err.failed_generation.includes('{')) return err.failed_generation;
          jsonMode = false;
          continue;
        }
        if (/reasoning_effort/i.test(msg) && this.compat.reasoningEffort) {
          this.compat.reasoningEffort = false;
          continue;
        }
        if (/response_format|json_object|json mode/i.test(msg) && this.compat.jsonMode) {
          this.compat.jsonMode = false;
          jsonMode = false;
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
    p.strikes++;
    if (p.strikes >= 3 && ['format', 'bad_request', 'timeout', 'server'].includes(err.kind)) {
      p.strikes = 0;
      const auto = !p.cfg.model || p.cfg.model === 'auto';
      const next = auto ? p.textCandidates[p.textCandidates.indexOf(p.model) + 1] : undefined;
      if (next) {
        this.onWarn(`AI: ${p.label} model ${p.model} failed three times in a row (${err.message}) - switching to ${next}.`);
        p.model = next;
      } else {
        p.coolUntil = Date.now() + 60_000;
        this.onWarn(`AI: ${p.label} failed three times in a row (${err.message}) - pausing it for a minute; the other provider or the rules answer meanwhile.`);
      }
      return;
    }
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
        const limit = err.message.match(/\(TPM\): Limit (\d+)/i);
        if (limit) p.tpmLimit = Number(limit[1]);
        const secs = err.retryAfter ?? (p.tpmLimit ? 12 : 30);
        p.coolUntil = Date.now() + Math.min(120, Math.max(3, secs)) * 1000;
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
      const tokens = AiProvider.estimate(req);
      for (const p of order) {
        // Respect a learned per-minute limit: wait a little if it frees up soon, else let the next one answer.
        const wait = p.waitFor(tokens);
        if (wait > 0 && wait <= 4) await new Promise((r) => setTimeout(r, wait * 1000));
        else if (wait > 4) {
          failures.push(`${p.label} is at its per-minute usage limit`);
          continue;
        }
        const started = Date.now();
        p.calls++;
        p.record(tokens);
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
          p.strikes = 0;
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

  /**
   * Tries every configured key with a tiny request (and a tiny photo) and says in plain words what
   * works. When the model was picked automatically, up to three models are tried and the first
   * that answers properly is kept.
   */
  async check(): Promise<ProviderCheck[]> {
    const ok = z.object({ ok: z.boolean() });
    const colour = z.object({}).passthrough();
    const out: ProviderCheck[] = [];
    for (const p of this.providers) {
      try {
        await p.resolve();
      } catch (e) {
        const err = e instanceof AiError ? e : new AiError((e as Error).message, 'server', p.label);
        if (err.kind === 'auth') p.disabled = err.message;
        out.push({ label: p.label, ok: false, model: p.model, visionModel: p.visionModel, visionOk: false, ms: 0, message: `${p.label} does not work: ${err.message}` });
        continue;
      }
      const auto = !p.cfg.model || p.cfg.model === 'auto';
      const models = auto && p.textCandidates.length ? p.textCandidates.slice(0, 3) : [p.model];
      let passed: { model: string; ms: number } | null = null;
      const problems: string[] = [];
      for (const m of models) {
        const started = Date.now();
        try {
          p.model = m;
          const text = await p.complete({ label: 'check', system: 'You answer with JSON only.', user: 'Return exactly this JSON: {"ok": true}', schema: ok, maxTokens: 300, timeoutMs: 25000 });
          if (!ok.safeParse(extractJson(text)).success) throw new AiError(`${m} answered, but not with valid JSON`, 'format', p.label);
          passed = { model: m, ms: Date.now() - started };
          break;
        } catch (e) {
          const err = e instanceof AiError ? e : new AiError((e as Error).message, 'server', p.label);
          problems.push(`${m}: ${err.message}`);
          if (err.kind === 'auth' || err.kind === 'network') break;
        }
      }
      if (!passed) {
        if (problems.some((x) => /rejected the API key/.test(x))) p.disabled = problems[0];
        else p.coolUntil = Date.now() + 60_000;
        p.model = models[0];
        out.push({
          label: p.label,
          ok: false,
          model: p.model,
          visionModel: p.visionModel,
          visionOk: false,
          ms: 0,
          message: `${p.label} does not work${p.endpoint ? ` (via ${p.endpoint})` : ''} - tried ${problems.join(' | ')}`,
        });
        continue;
      }
      p.model = passed.model;
      if (p.cfg.provider === 'gemini' && (!p.cfg.visionModel || p.cfg.visionModel === 'auto')) p.visionModel = passed.model;
      let visionOk = false;
      let photo = 'no model that can look at photos (photo checks go to the supervisor)';
      const visionModels = p.cfg.provider === 'gemini' ? [p.visionModel].filter((x): x is string => !!x) : p.visionCandidates.length ? p.visionCandidates.slice(0, 2) : p.visionModel ? [p.visionModel] : [];
      for (const vm of visionModels) {
        try {
          p.visionModel = vm;
          const t = await p.complete({
            label: 'check',
            system: 'You answer with JSON only.',
            user: 'What is the main colour of this picture? Answer as JSON: {"colour": "..."}',
            images: [{ mediaType: 'image/png', base64: TEST_PNG }],
            vision: true,
            schema: colour,
            maxTokens: 300,
            timeoutMs: 25000,
          });
          extractJson(t);
          visionOk = true;
          photo = `photo checks work (${vm})`;
          break;
        } catch (e) {
          photo = `photo checks do not work (${vm}: ${(e as Error).message})`;
        }
      }
      if (!visionOk && visionModels.length) p.visionModel = null;
      out.push({
        label: p.label,
        ok: true,
        model: p.model,
        visionModel: p.visionModel,
        visionOk,
        ms: passed.ms,
        message: `${p.label} works${p.endpoint ? ` (via ${p.endpoint})` : ''}: ${p.model} answered in ${passed.ms} ms; ${photo}`,
      });
    }
    return out;
  }
}
