import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { WhatsAppAdapter } from '../src/qa/whatsapp.js';
import { silentLogger } from '../src/util/logger.js';

function fakeEngine() {
  const submitted: unknown[] = [];
  return {
    submitted,
    engine: {
      cfg: { whatsapp: { enabled: true, verifyToken: 'vt', accessToken: 'at', phoneNumberId: '123', appSecret: 'secret', graphVersion: 'v21.0', staffNumbers: ['6591234567'] } },
      log: silentLogger,
      qa: {
        inspections: [],
        submitPhoto: async (p: unknown) => {
          submitted.push(p);
          return { inspection: null, reply: '✅ Room 204 approved' };
        },
      },
    } as any,
  };
}

describe('WhatsApp staff channel', () => {
  it('answers the Meta verification handshake', () => {
    const { engine } = fakeEngine();
    const wa = new WhatsAppAdapter(engine);
    expect(wa.verify(new URLSearchParams('hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42'))).toEqual({ status: 200, body: '42' });
    expect(wa.verify(new URLSearchParams('hub.mode=subscribe&hub.verify_token=no&hub.challenge=42')).status).toBe(403);
  });

  it('rejects a webhook call with a wrong signature', () => {
    const { engine } = fakeEngine();
    const wa = new WhatsAppAdapter(engine);
    const raw = Buffer.from('{}');
    expect(wa.receive(raw, 'sha256=00').status).toBe(401);
    const good = 'sha256=' + crypto.createHmac('sha256', 'secret').update(raw).digest('hex');
    expect(wa.receive(raw, good).status).toBe(200);
  });

  it('downloads a staff photo, checks it and replies to the sender', async () => {
    const { engine, submitted } = fakeEngine();
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/media-1')) return new Response(JSON.stringify({ url: 'https://cdn.test/file', mime_type: 'image/jpeg' }));
      if (url === 'https://cdn.test/file') return new Response(Buffer.from([1, 2, 3]));
      return new Response('{}');
    });
    const wa = new WhatsAppAdapter(engine, fetchMock as unknown as typeof fetch);
    await wa.process({
      entry: [{ changes: [{ value: { contacts: [{ wa_id: '6591234567', profile: { name: 'Priya' } }], messages: [{ from: '6591234567', type: 'image', image: { id: 'media-1', caption: '204 done' } }] } }] }],
    });
    expect(submitted[0]).toMatchObject({ caption: '204 done', staff: 'Priya', channel: 'whatsapp', mediaType: 'image/jpeg' });
    expect(calls.at(-1)).toBe('POST https://graph.facebook.com/v21.0/123/messages');
  });

  it('ignores numbers that are not staff', async () => {
    const { engine, submitted } = fakeEngine();
    const fetchMock = vi.fn(async () => new Response('{}'));
    const wa = new WhatsAppAdapter(engine, fetchMock as unknown as typeof fetch);
    await wa.process({ entry: [{ changes: [{ value: { messages: [{ from: '15550000000', type: 'image', image: { id: 'x' } }] } }] }] });
    expect(submitted).toHaveLength(0);
  });
});
