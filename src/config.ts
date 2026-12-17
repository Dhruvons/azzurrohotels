import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal .env loader (no dependency). Real environment variables win over the file. */
export function loadDotEnv(file = path.join(ROOT, '.env')): void {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

const env = (key: string): string | undefined => {
  const v = process.env[key];
  return v === undefined || v.trim() === '' ? undefined : v.trim();
};
const num = (key: string, fallback: number): number => {
  const v = env(key);
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (key: string, fallback: boolean): boolean => {
  const v = env(key);
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
};

export type AiProviderKind = 'none' | 'anthropic' | 'openai' | 'gemini';

export interface AiConfig {
  provider: AiProviderKind;
  label: string;
  /** The .env setting that holds the key, named in error messages. */
  envName: string;
  apiKey: string | null;
  baseUrl: string;
  /** 'auto' = pick a model the key really has. */
  model: string;
  visionModel: string;
  timeoutMs: number;
  maxConcurrent: number;
  /** True when AI_PROVIDER names this provider: it is then tried first for every job. */
  preferred: boolean;
}

/**
 * Every AI key found in the environment becomes a provider. All keys live in .env only.
 * Groq, OpenAI, OpenRouter and Ollama use the OpenAI-compatible API; Gemini and Anthropic are
 * called natively. AI_PROVIDER (optional) puts one provider first for every job.
 */
function detectAiProviders(): AiConfig[] {
  const timeoutMs = num('AI_TIMEOUT_MS', 9000);
  const maxConcurrent = num('AI_MAX_CONCURRENT', 3);
  const explicit = (env('AI_PROVIDER') ?? '').toLowerCase();
  if (explicit === 'none' || explicit === 'off' || explicit === 'rules') return [];
  const base = { timeoutMs, maxConcurrent, preferred: false };
  const list: AiConfig[] = [];
  const add = (name: string, c: Omit<AiConfig, 'timeoutMs' | 'maxConcurrent' | 'preferred'>) => {
    if (!c.apiKey) return;
    list.push({ ...base, ...c, preferred: explicit === name });
  };
  add('groq', {
    provider: 'openai',
    label: 'Groq',
    envName: 'GROQ_API_KEY',
    apiKey: env('GROQ_API_KEY') ?? null,
    baseUrl: 'https://api.groq.com/openai/v1',
    model: env('GROQ_MODEL') ?? 'auto',
    visionModel: env('GROQ_VISION_MODEL') ?? 'auto',
  });
  add('gemini', {
    provider: 'gemini',
    label: 'Gemini',
    envName: 'GEMINI_API_KEY',
    apiKey: env('GEMINI_API_KEY') ?? env('GOOGLE_API_KEY') ?? null,
    baseUrl: '',
    model: env('GEMINI_MODEL') ?? 'auto',
    visionModel: env('GEMINI_MODEL') ?? 'auto',
  });
  add('openai', {
    provider: 'openai',
    label: 'OpenAI',
    envName: 'OPENAI_API_KEY',
    apiKey: env('OPENAI_API_KEY') ?? null,
    baseUrl: env('OPENAI_BASE_URL') ?? 'https://api.openai.com/v1',
    model: env('OPENAI_MODEL') ?? 'gpt-4.1-mini',
    visionModel: env('OPENAI_MODEL') ?? 'gpt-4.1-mini',
  });
  add('anthropic', {
    provider: 'anthropic',
    label: 'Anthropic',
    envName: 'ANTHROPIC_API_KEY',
    apiKey: env('ANTHROPIC_API_KEY') ?? null,
    baseUrl: 'https://api.anthropic.com',
    model: env('ANTHROPIC_MODEL') ?? 'claude-haiku-5-5',
    visionModel: env('ANTHROPIC_MODEL') ?? 'claude-haiku-5-5',
  });
  add('openrouter', {
    provider: 'openai',
    label: 'OpenRouter',
    envName: 'OPENROUTER_API_KEY',
    apiKey: env('OPENROUTER_API_KEY') ?? null,
    baseUrl: 'https://openrouter.ai/api/v1',
    model: env('OPENROUTER_MODEL') ?? 'openai/gpt-4.1-mini',
    visionModel: env('OPENROUTER_MODEL') ?? 'openai/gpt-4.1-mini',
  });
  if (explicit === 'ollama') {
    add('ollama', {
      provider: 'openai',
      label: 'Ollama',
      envName: 'AI_PROVIDER',
      apiKey: 'ollama',
      baseUrl: env('OLLAMA_BASE_URL') ?? 'http://localhost:11434/v1',
      model: env('OLLAMA_MODEL') ?? 'llama3.1',
      visionModel: env('OLLAMA_MODEL') ?? 'llama3.1',
    });
  }
  list.sort((a, b) => Number(b.preferred) - Number(a.preferred));
  return list;
}

const NO_AI: AiConfig = {
  provider: 'none',
  label: 'Rules only (no AI key)',
  envName: '',
  apiKey: null,
  baseUrl: '',
  model: '',
  visionModel: '',
  timeoutMs: 9000,
  maxConcurrent: 3,
  preferred: false,
};

export interface Config {
  apiBase: string;
  apiKey: string;
  maxRequestsPerSecond: number;
  requestTimeoutMs: number;
  dryRun: boolean;
  pollEventsMs: number;
  pollRoomsMs: number;
  pollBookingsMs: number;
  pollStatusMs: number;
  plannerMs: number;
  preassignHorizonMin: number;
  cleaners: number;
  repairStaff: number;
  autopilot: boolean;
  /** First AI provider (timeouts etc.); all providers are in aiProviders. */
  ai: AiConfig;
  aiProviders: AiConfig[];
  dashboard: { enabled: boolean; host: string; port: number; token: string | null; open: boolean };
  qa: { gateRooms: boolean; autoReclean: boolean; approveThreshold: number; rejectThreshold: number; maxPhotoBytes: number };
  whatsapp: {
    enabled: boolean;
    verifyToken: string | null;
    accessToken: string | null;
    phoneNumberId: string | null;
    appSecret: string | null;
    graphVersion: string;
    staffNumbers: string[];
  };
  dirs: { data: string; logs: string; reports: string };
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const cfg: Config = {
    apiBase: (env('HOTEL_API_BASE') ?? 'https://ai-interview.azzurrohotels.com/api/hotel/v1').replace(/\/+$/, ''),
    apiKey: env('HOTEL_API_KEY') ?? '',
    maxRequestsPerSecond: Math.min(5, num('API_MAX_RPS', 4)),
    requestTimeoutMs: num('API_TIMEOUT_MS', 10000),
    dryRun: bool('DRY_RUN', false),
    pollEventsMs: num('POLL_EVENTS_MS', 1000),
    pollRoomsMs: num('POLL_ROOMS_MS', 2500),
    pollBookingsMs: num('POLL_BOOKINGS_MS', 15000),
    pollStatusMs: num('POLL_STATUS_MS', 8000),
    plannerMs: num('PLANNER_MS', 1000),
    preassignHorizonMin: num('PREASSIGN_HORIZON_MIN', 75),
    cleaners: num('CLEANERS', 2),
    repairStaff: num('REPAIR_STAFF', 1),
    autopilot: bool('AUTOPILOT', true),
    ai: NO_AI,
    aiProviders: [],
    dashboard: {
      enabled: bool('DASHBOARD', true),
      host: env('DASHBOARD_HOST') ?? '127.0.0.1',
      port: num('DASHBOARD_PORT', 4000),
      token: env('DASHBOARD_TOKEN') ?? null,
      open: bool('OPEN_DASHBOARD', true),
    },
    qa: {
      gateRooms: bool('QA_GATE_ROOMS', false),
      autoReclean: bool('QA_AUTO_RECLEAN', false),
      approveThreshold: num('QA_APPROVE_THRESHOLD', 0.8),
      rejectThreshold: num('QA_REJECT_THRESHOLD', 0.8),
      maxPhotoBytes: num('QA_MAX_PHOTO_BYTES', 6 * 1024 * 1024),
    },
    whatsapp: {
      enabled: bool('WHATSAPP_ENABLED', false),
      verifyToken: env('WHATSAPP_VERIFY_TOKEN') ?? null,
      accessToken: env('WHATSAPP_ACCESS_TOKEN') ?? null,
      phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID') ?? null,
      appSecret: env('WHATSAPP_APP_SECRET') ?? null,
      graphVersion: env('WHATSAPP_GRAPH_VERSION') ?? 'v21.0',
      staffNumbers: (env('WHATSAPP_STAFF_NUMBERS') ?? '')
        .split(',')
        .map((s) => s.replace(/[^\d]/g, ''))
        .filter(Boolean),
    },
    dirs: {
      data: path.join(ROOT, 'data'),
      logs: path.join(ROOT, 'logs'),
      reports: path.join(ROOT, 'reports'),
    },
  };
  cfg.aiProviders = detectAiProviders();
  cfg.ai = cfg.aiProviders[0] ? { ...cfg.aiProviders[0] } : { ...NO_AI, timeoutMs: num('AI_TIMEOUT_MS', 9000) };
  return { ...cfg, ...overrides };
}

/** Every secret value in the configuration, so logs can blank them out. */
export function secretsOf(cfg: Config): string[] {
  return [cfg.apiKey, cfg.dashboard.token, cfg.whatsapp.accessToken, cfg.whatsapp.appSecret, cfg.whatsapp.verifyToken, ...cfg.aiProviders.map((p) => p.apiKey)].filter(
    (x): x is string => !!x && x.length >= 8 && x !== 'ollama',
  );
}
