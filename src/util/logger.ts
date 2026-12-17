import fs from 'node:fs';
import path from 'node:path';

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

type Level = 'debug' | 'info' | 'warn' | 'error';

const KIND_COLOR: Record<string, string> = {
  assign: C.green,
  move: C.yellow,
  clean: C.cyan,
  repair: C.magenta,
  reply: C.blue,
  notice: C.red + C.bold,
  qa: C.magenta,
  manual: C.yellow,
  warn: C.yellow,
  error: C.red,
  info: '',
};

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

let SECRETS: string[] = [];

/** Registers secret values (API keys, tokens) that must never appear in logs or on screen. */
export function registerSecrets(values: string[]): void {
  SECRETS = [...new Set(values.filter((v) => v && v.length >= 8))].sort((a, b) => b.length - a.length);
}

export function redact(text: string): string {
  let out = text;
  for (const s of SECRETS) if (out.includes(s)) out = out.split(s).join(`${s.slice(0, 4)}…(hidden)`);
  return out;
}

/** Console + JSON-lines audit log. Every decision the autopilot makes is written to logs/. */
export class Logger {
  private stream: fs.WriteStream | null = null;
  private clockLabel: () => string = () => '';
  readonly file: string | null = null;
  private readonly debugToConsole = process.env.DEBUG === 'true' || process.env.DEBUG === '1';

  constructor(private readonly opts: { dir?: string; name?: string; quiet?: boolean } = {}) {
    if (opts.dir) {
      fs.mkdirSync(opts.dir, { recursive: true });
      this.file = path.join(opts.dir, `${opts.name ?? 'autopilot'}-${stamp()}.jsonl`);
      this.stream = fs.createWriteStream(this.file, { flags: 'a' });
    }
  }

  setClockLabel(fn: () => string): void {
    this.clockLabel = fn;
  }

  private write(level: Level, kind: string, rawMsg: string, data?: unknown): void {
    const hotel = this.clockLabel();
    const msg = redact(rawMsg);
    if (this.stream) {
      const line: Record<string, unknown> = { t: new Date().toISOString(), hotel, level, kind, msg };
      if (data !== undefined) line.data = data;
      this.stream.write(redact(JSON.stringify(line)) + '\n');
    }
    if (level === 'debug' && !this.debugToConsole) return;
    if (this.opts.quiet && level !== 'error' && level !== 'warn') return;
    const color = level === 'error' ? C.red : level === 'warn' ? C.yellow : (KIND_COLOR[kind] ?? '');
    const tag = kind.toUpperCase().padEnd(7);
    const prefix = hotel ? `${C.dim}[${hotel}]${C.reset} ` : '';
    console.log(`${prefix}${color}${tag}${C.reset} ${msg}`);
  }

  debug(msg: string, data?: unknown): void {
    this.write('debug', 'debug', msg, data);
  }
  info(msg: string, data?: unknown): void {
    this.write('info', 'info', msg, data);
  }
  warn(msg: string, data?: unknown): void {
    this.write('warn', 'warn', msg, data);
  }
  error(msg: string, data?: unknown): void {
    this.write('error', 'error', msg, data);
  }
  /** A business event (assign, clean, reply...) shown in colour. */
  event(kind: string, msg: string, data?: unknown): void {
    this.write(kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : 'info', kind, msg, data);
  }

  close(): void {
    this.stream?.end();
  }
}

export const silentLogger = new Logger({ quiet: true });
