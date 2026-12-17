import crypto from 'node:crypto';
import type { Engine } from '../engine/engine.js';
import { httpLabel } from '../util/errors.js';

/**
 * Optional WhatsApp channel for staff (Meta WhatsApp Cloud API). Off unless WHATSAPP_ENABLED=true.
 *
 * Staff send a photo with the room number as caption to the hotel's WhatsApp number. Meta calls
 * our webhook; we check the signature, download the photo, run the same AI photo check as the
 * web staff chat, and answer the sender on WhatsApp with the result. Only numbers listed in
 * WHATSAPP_STAFF_NUMBERS are accepted. The webhook must be reachable from the internet
 * (for a local PC use a tunnel such as ngrok or cloudflared).
 */
export class WhatsAppAdapter {
  constructor(
    private readonly engine: Engine,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private get cfg() {
    return this.engine.cfg.whatsapp;
  }

  get enabled(): boolean {
    return this.cfg.enabled && !!this.cfg.accessToken && !!this.cfg.phoneNumberId;
  }

  /** GET verification handshake from Meta. */
  verify(q: URLSearchParams): { status: number; body: string } {
    if (!this.cfg.enabled || !this.cfg.verifyToken) return { status: 404, body: 'WhatsApp is not enabled' };
    if (q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === this.cfg.verifyToken) {
      return { status: 200, body: q.get('hub.challenge') ?? '' };
    }
    return { status: 403, body: 'verification failed' };
  }

  signatureValid(raw: Buffer, header: string | undefined): boolean {
    if (!this.cfg.appSecret) return true;
    if (!header || !header.startsWith('sha256=')) return false;
    const expected = crypto.createHmac('sha256', this.cfg.appSecret).update(raw).digest('hex');
    const given = header.slice(7);
    if (given.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'));
  }

  /** POST from Meta. Answers 200 at once (Meta expects a quick answer) and works in the background. */
  receive(raw: Buffer, signature: string | undefined): { status: number; body: unknown } {
    if (!this.enabled) return { status: 404, body: { error: 'WhatsApp is not enabled' } };
    if (!this.signatureValid(raw, signature)) return { status: 401, body: { error: 'bad signature' } };
    let payload: any;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'bad JSON' } };
    }
    void this.process(payload).catch((e: Error) => this.engine.log.warn(`A staff WhatsApp message could not be handled: ${e.message}`));
    return { status: 200, body: { ok: true } };
  }

  async process(payload: any): Promise<void> {
    for (const entry of payload?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value ?? {};
        for (const msg of value.messages ?? []) {
          const from = String(msg.from ?? '').replace(/[^\d]/g, '');
          if (!from) continue;
          if (this.cfg.staffNumbers.length && !this.cfg.staffNumbers.includes(from)) {
            await this.send(from, 'This number is not registered as hotel staff.');
            continue;
          }
          const name = value.contacts?.find((c: any) => c.wa_id === msg.from)?.profile?.name ?? `+${from}`;
          if (msg.type === 'image' && msg.image?.id) {
            const media = await this.download(String(msg.image.id));
            const out = await this.engine.qa.submitPhoto({
              caption: String(msg.image.caption ?? ''),
              mediaType: media.mediaType,
              base64: media.base64,
              staff: name,
              channel: 'whatsapp',
            });
            await this.send(from, out.reply);
          } else if (msg.type === 'text') {
            const text = String(msg.text?.body ?? '').trim().toLowerCase();
            if (/^(tasks|status|list|rooms)/.test(text)) {
              const open = this.engine.qa.inspections.filter((i) => i.status === 'awaiting_photo' || i.status === 'rejected');
              await this.send(from, open.length ? `Photos needed for: ${open.map((i) => `${i.room} (${i.kind})`).join(', ')}` : 'No photos needed right now. Thank you!');
            } else {
              await this.send(from, 'Send a photo of the finished room with the room number as caption, for example "204". Type "tasks" to see which rooms need a photo.');
            }
          }
        }
      }
    }
  }

  private graph(pathPart: string): string {
    return `https://graph.facebook.com/${this.cfg.graphVersion}/${pathPart}`;
  }

  async download(mediaId: string): Promise<{ base64: string; mediaType: string }> {
    const auth = { authorization: `Bearer ${this.cfg.accessToken}` };
    const meta = await this.fetchImpl(this.graph(encodeURIComponent(mediaId)), { headers: auth });
    if (!meta.ok) throw new Error(`WhatsApp would not give the photo (${httpLabel(meta.status)})${meta.status === 401 ? ' - check WHATSAPP_ACCESS_TOKEN in .env' : ''}`);
    const info = (await meta.json()) as { url?: string; mime_type?: string };
    if (!info.url) throw new Error('WhatsApp did not say where to download the photo');
    const file = await this.fetchImpl(info.url, { headers: auth });
    if (!file.ok) throw new Error(`the photo could not be downloaded from WhatsApp (${httpLabel(file.status)})`);
    const buf = Buffer.from(await file.arrayBuffer());
    return { base64: buf.toString('base64'), mediaType: (info.mime_type ?? 'image/jpeg').split(';')[0] };
  }

  async send(to: string, text: string): Promise<boolean> {
    if (!this.enabled) return false;
    const res = await this.fetchImpl(this.graph(`${this.cfg.phoneNumberId}/messages`), {
      method: 'POST',
      headers: { authorization: `Bearer ${this.cfg.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text.slice(0, 4000) } }),
    });
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? ' - check WHATSAPP_ACCESS_TOKEN in .env' : res.status === 400 ? ' - the number may be outside the 24-hour reply window' : '';
      this.engine.log.warn(`Could not send the WhatsApp reply to +${to} (${httpLabel(res.status)})${hint}`);
    }
    return res.ok;
  }
}
