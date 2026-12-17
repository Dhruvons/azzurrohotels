import { describe, expect, it } from 'vitest';
import { explainAiFailure, explainHotelFailure } from '../src/util/errors.js';
import { redact, registerSecrets } from '../src/util/logger.js';

describe('plain-English errors', () => {
  it('explains hotel system failures with what to check', () => {
    expect(explainHotelFailure({ method: 'GET', path: '/status', status: 401 })).toMatch(/rejected the key .*HTTP 401 Unauthorized.*HOTEL_API_KEY/);
    expect(explainHotelFailure({ method: 'GET', path: '/eventz?after=0', status: 404 })).toMatch(/no address \/eventz .*HOTEL_API_BASE/);
    expect(explainHotelFailure({ method: 'POST', path: '/clean', status: 409, serverMessage: 'No cleaner is free right now' })).toBe(
      'the hotel system refused: "No cleaner is free right now" (HTTP 409 Conflict)',
    );
    expect(explainHotelFailure({ method: 'GET', path: '/rooms', status: 503 })).toMatch(/problem on its side .*503 Service Unavailable.*tried again/);
    expect(explainHotelFailure({ method: 'GET', path: '/rooms', status: 0, timeoutMs: 10000 })).toBe('the hotel system did not answer within 10 seconds');
    const dns = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    expect(explainHotelFailure({ method: 'GET', path: '/rooms', status: 0, networkError: dns })).toMatch(/could not connect .*address could not be found/);
  });

  it('explains AI failures and names the .env setting', () => {
    expect(explainAiFailure({ label: 'Groq', envName: 'GROQ_API_KEY', model: 'x', status: 401, serverMessage: 'Invalid API Key' })).toEqual({
      kind: 'auth',
      message: 'Groq rejected the API key (HTTP 401 Unauthorized: Invalid API Key) - check GROQ_API_KEY in .env',
    });
    expect(explainAiFailure({ label: 'Gemini', envName: 'GEMINI_API_KEY', model: 'x', status: 400, serverMessage: 'API key not valid. Please pass a valid API key.' }).kind).toBe('auth');
    expect(explainAiFailure({ label: 'Groq', envName: 'GROQ_API_KEY', model: 'llama-9', status: 404, serverMessage: 'model not found' }).message).toMatch(/does not offer the model "llama-9"/);
  });

  it('never prints a secret', () => {
    registerSecrets(['gsk_supersecretvalue123']);
    expect(redact('key gsk_supersecretvalue123 failed')).toBe('key gsk_…(hidden) failed');
  });
});
