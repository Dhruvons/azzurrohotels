import fs from 'node:fs';
import path from 'node:path';
import type { RepairJob } from '../domain/types.js';
import type { DoorCode } from './locks.js';

interface StoreData {
  fingerprint: string;
  replied: string[];
  repairs: RepairJob[];
  doorCodes?: DoorCode[];
  savedAt: string;
}

/**
 * Crash safety. If the program is restarted in the middle of a day (for example after a code
 * change), it replays the day's events; this file stops it from answering a message twice or
 * forgetting a queued repair or a door code. The day is recognised by its first event.
 */
export class RuntimeStore {
  private readonly file: string;
  private data: StoreData = { fingerprint: '', replied: [], repairs: [], savedAt: '' };
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'runtime-state.json');
  }

  get bound(): boolean {
    return !!this.data.fingerprint;
  }

  bind(fingerprint: string): { replied: Set<string>; repairs: RepairJob[]; doorCodes: DoorCode[]; resumed: boolean } {
    let loaded: StoreData | null = null;
    try {
      loaded = JSON.parse(fs.readFileSync(this.file, 'utf8')) as StoreData;
    } catch {
      loaded = null;
    }
    // Only resume a run saved in the last 2 hours: a practice day is 12 minutes, the final run 30.
    const fresh = !!loaded?.savedAt && Date.now() - Date.parse(loaded.savedAt) < 2 * 60 * 60 * 1000;
    const resumed = !!loaded && fresh && !!fingerprint && loaded.fingerprint === fingerprint;
    this.data = resumed ? loaded! : { fingerprint, replied: [], repairs: [], savedAt: '' };
    return { replied: new Set(this.data.replied), repairs: this.data.repairs ?? [], doorCodes: this.data.doorCodes ?? [], resumed };
  }

  markReplied(id: string): void {
    if (!this.data.replied.includes(id)) this.data.replied.push(id);
    this.schedule();
  }

  saveRepairs(jobs: RepairJob[]): void {
    this.data.repairs = jobs.map((j) => ({ ...j }));
    this.schedule();
  }

  saveDoorCodes(codes: Iterable<DoorCode>): void {
    this.data.doorCodes = [...codes].map((d) => ({ ...d }));
    this.schedule();
  }

  reset(): void {
    this.data = { fingerprint: '', replied: [], repairs: [], savedAt: '' };
  }

  private schedule(): void {
    if (!this.data.fingerprint || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 300);
  }

  flush(): void {
    if (!this.data.fingerprint) return;
    try {
      this.data.savedAt = new Date().toISOString();
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 1));
    } catch {
      /* best effort */
    }
  }
}
