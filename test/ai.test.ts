import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractJson, LlmClient, pickGeminiModel, rankGeminiModels, suggestedModel } from '../src/ai/llm.js';
import { TriageSchema } from '../src/ai/prompts.js';
import { classifyMessageRules } from '../src/ai/rules.js';
import type { AiConfig } from '../src/config.js';
import { templateReply, triageFromAi } from '../src/engine/messages.js';

const provider = (label: 'Groq' | 'Gemini' | 'Anthropic' | 'OpenAI', model = 'm'): AiConfig => ({
  provider: label === 'Gemini' ? 'gemini' : label === 'Anthropic' ? 'anthropic' : 'openai',
  label,
  envName: `${label.toUpperCase()}_API_KEY`,
  apiKey: `key-${label}`,
  baseUrl: label === 'Anthropic' ? 'https://api.anthropic.com' : label === 'Groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1',
  model,
  visionModel: model,
  timeoutMs: 2000,
  maxConcurrent: 2,
  preferred: false,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const openaiAnswer = (content: string) => json({ choices: [{ message: { content } }] });

afterEach(() => vi.unstubAllGlobals());

describe('extractJson', () => {
  it('finds JSON inside fences and chatter', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a": {"b": "x}"}} hope that helps')).toEqual({ a: { b: 'x}' } });
  });
});

describe('AI providers', () => {
  it('calls Anthropic natively and validates the answer', async () => {
    const f = vi.fn(async () => json({ content: [{ type: 'text', text: '{"topics":["noise"],"reply":"Sorry"}' }] }));
    const ai = new LlmClient(provider('Anthropic'), [provider('Anthropic')], f as unknown as typeof fetch);
    const out = await ai.json({ label: 't', system: 's', user: 'u', schema: TriageSchema });
    expect(out.topics).toEqual(['noise']);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('key-Anthropic');
  });

  it('adapts when an OpenAI-compatible provider rejects a parameter', async () => {
    let call = 0;
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      call++;
      const body = JSON.parse(String(init.body));
      if (call === 1) return json({ error: { message: "Unsupported parameter: 'max_tokens'" } }, 400);
      expect(body.max_completion_tokens).toBeDefined();
      return openaiAnswer('{"topics":["question"]}');
    });
    const ai = new LlmClient(provider('OpenAI'), [provider('OpenAI')], f as unknown as typeof fetch);
    expect((await ai.json({ label: 't', system: 's', user: 'u', schema: TriageSchema })).topics).toEqual(['question']);
  });

  it('picks a Groq model the key really has', async () => {
    const f = vi.fn(async (url: string) => {
      if (url.endsWith('/models')) return json({ data: [{ id: 'whisper-large-v3' }, { id: 'llama-3.1-8b-instant' }, { id: 'llama-3.3-70b-versatile' }, { id: 'meta-llama/llama-4-scout-17b-16e-instruct' }] });
      return openaiAnswer('{"ok":true}');
    });
    const ai = new LlmClient(provider('Groq', 'auto'), [provider('Groq', 'auto')], f as unknown as typeof fetch);
    const [r] = await ai.check();
    expect(r.ok).toBe(true);
    expect(r.model).toBe('llama-3.3-70b-versatile');
    expect(r.visionModel).toBe('meta-llama/llama-4-scout-17b-16e-instruct');
  });

  it('falls back to the next provider when one hits its usage limit, and pauses it', async () => {
    const f = vi.fn(async (url: string) => {
      if (url.includes('groq')) return json({ error: { message: 'Rate limit reached. Please try again in 12.5s.' } }, 429);
      return json({ candidates: [{ content: { parts: [{ text: '{"topics":["noise"]}' }] } }] });
    });
    const warnings: string[] = [];
    const ai = new LlmClient(provider('Groq'), [provider('Groq'), provider('Gemini', 'gemini-2.5-flash')], f as unknown as typeof fetch);
    ai.onWarn = (m) => warnings.push(m);
    ai.providers[1].resolved = true;
    const out = await ai.json({ label: 'message', system: 's', user: 'u', schema: TriageSchema });
    expect(out.topics).toEqual(['noise']);
    expect(ai.providers[0].usable()).toBe(false);
    expect(warnings[0]).toMatch(/Groq usage limit reached/);
  });

  it('switches a provider off when its key is rejected, with a message that says what to fix', async () => {
    const f = vi.fn(async () => json({ error: { message: 'Invalid API Key' } }, 401));
    const warnings: string[] = [];
    const ai = new LlmClient(provider('Groq'), [provider('Groq')], f as unknown as typeof fetch);
    ai.onWarn = (m) => warnings.push(m);
    await expect(ai.json({ label: 'message', system: 's', user: 'u', schema: TriageSchema })).rejects.toThrow(/rejected the API key/);
    expect(ai.available).toBe(false);
    expect(warnings[0]).toMatch(/check GROQ_API_KEY in \.env/);
    expect(ai.description).toBe('Groq off');
  });

  it('sends Gemini requests natively with the key in a header, not in the URL', async () => {
    const f = vi.fn(async (url: string) => {
      if (url.includes('/models?')) return json({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] }] });
      return json({ candidates: [{ content: { parts: [{ text: '{"topics":["refund"],"wants_money_back":true}' }] } }] });
    });
    const ai = new LlmClient(provider('Gemini', 'auto'), [provider('Gemini', 'auto')], f as unknown as typeof fetch);
    const out = await ai.json({ label: 'notice', system: 'sys', user: 'hello', schema: TriageSchema });
    expect(out.wants_money_back).toBe(true);
    const [url, init] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(url).not.toContain('key=');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('key-Gemini');
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction.parts[0].text).toBe('sys');
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('uses Vertex AI for keys that AI Studio does not accept (keys starting "AQ.")', async () => {
    const f = vi.fn(async (url: string) => {
      if (url.includes('generativelanguage')) return json({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400);
      return json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
    });
    const ai = new LlmClient(provider('Gemini', 'auto'), [provider('Gemini', 'auto')], f as unknown as typeof fetch);
    const [r] = await ai.check();
    expect(r.ok).toBe(true);
    expect(r.model).toBe('gemini-3.5-flash-lite');
    expect(String(f.mock.calls.at(-1)?.[0])).toContain('aiplatform.googleapis.com');
  });

  it('prefers fast stable lite models, previews and "-latest" aliases last', () => {
    expect(pickGeminiModel(['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'])).toBe('gemini-2.5-flash-lite');
    expect(pickGeminiModel(['gemini-3-flash-preview', 'gemini-2.5-flash'])).toBe('gemini-2.5-flash');
    expect(rankGeminiModels(['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview'])).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-3-flash-preview',
      'gemini-flash-latest',
    ]);
  });

  it("follows Google's hint when a model is retired", async () => {
    const f = vi.fn(async (url: string) => {
      if (url.includes('/models?')) return json({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] });
      if (url.includes('gemini-2.5-flash:'))
        return json({ error: { message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features.' } }, 404);
      return json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
    });
    const ai = new LlmClient(provider('Gemini', 'auto'), [provider('Gemini', 'auto')], f as unknown as typeof fetch);
    const [r] = await ai.check();
    expect(r.ok).toBe(true);
    expect(r.model).toBe('gemini-3.5-flash-lite');
    expect(suggestedModel('Please update your code to use models/gemini-3.5-flash-lite for the latest features')).toBe('gemini-3.5-flash-lite');
    expect(suggestedModel('Please use models/gemini-3.5-flash-lite.')).toBe('gemini-3.5-flash-lite');
  });

  it('learns a per-minute limit from a 429 and spreads later calls out', async () => {
    let call = 0;
    const f = vi.fn(async (url: string) => {
      call++;
      if (url.includes('groq') && call === 1)
        return json({ error: { message: 'Rate limit reached for model `x` in organization `o` on tokens per minute (TPM): Limit 2000, Used 1900, Requested 900. Please try again in 2.5s.' } }, 429);
      if (url.includes('groq')) return openaiAnswer('{"topics":["noise"]}');
      return json({ candidates: [{ content: { parts: [{ text: '{"topics":["question"]}' }] } }] });
    });
    const ai = new LlmClient(provider('Groq'), [provider('Groq'), provider('Gemini', 'gemini-3.5-flash-lite')], f as unknown as typeof fetch);
    ai.providers[1].resolved = true;
    expect((await ai.json({ label: 'message', system: 's json', user: 'u', schema: TriageSchema })).topics).toEqual(['question']);
    expect(ai.providers[0].tpmLimit).toBe(2000);
    expect(ai.providers[0].coolUntil - Date.now()).toBeLessThanOrEqual(3000);
  });

  it('recovers when Groq rejects an answer as invalid JSON', async () => {
    let call = 0;
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      call++;
      const body = JSON.parse(String(init.body));
      if (call === 1) return json({ error: { message: 'Failed to validate JSON.', code: 'json_validate_failed', failed_generation: 'Here: {"topics": ["noise"]} thanks' } }, 400);
      if (call === 2) return json({ error: { message: 'Failed to validate JSON. Please adjust your prompt.', code: 'json_validate_failed' } }, 400);
      expect(body.response_format).toBeUndefined();
      return openaiAnswer('```json\n{"topics": ["question"]}\n```');
    });
    const ai = new LlmClient(provider('Groq'), [provider('Groq')], f as unknown as typeof fetch);
    expect((await ai.json({ label: 'message', system: 's json', user: 'u', schema: TriageSchema })).topics).toEqual(['noise']);
    expect((await ai.json({ label: 'message', system: 's json', user: 'u', schema: TriageSchema })).topics).toEqual(['question']);
  });

  it('gives reasoning models room to think and reads past their thinking', async () => {
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/models')) return json({ data: [{ id: 'openai/gpt-oss-120b' }] });
      const body = JSON.parse(String(init?.body));
      expect(body.max_tokens).toBeGreaterThanOrEqual(2500);
      expect(body.reasoning_effort).toBe('low');
      return openaiAnswer('<think>the user wants {"ok": false}?</think>{"ok": true}');
    });
    const ai = new LlmClient(provider('Groq', 'auto'), [provider('Groq', 'auto')], f as unknown as typeof fetch);
    const [r] = await ai.check();
    expect(r.ok).toBe(true);
    expect(r.model).toBe('openai/gpt-oss-120b');
  });

  it('tries the next model when the first one fails the check', async () => {
    const f = vi.fn(async (url: string) => {
      if (url.includes('/models?')) return json({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] }] });
      if (url.includes('gemini-2.5-flash-lite:')) return json({ error: { message: 'The model is overloaded.' } }, 503);
      return json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
    });
    const ai = new LlmClient(provider('Gemini', 'auto'), [provider('Gemini', 'auto')], f as unknown as typeof fetch);
    const [r] = await ai.check();
    expect(r.ok).toBe(true);
    expect(r.model).toBe('gemini-2.5-flash');
    expect(r.message).toMatch(/via Google AI Studio/);
  });
});

describe('triage merge', () => {
  const booked = { roomType: 'double' as const, children: 0 };
  it('keeps a strong safety signal even if the AI misses it, and escalates', () => {
    const text = 'There is smoke coming from the kettle';
    const t = triageFromAi(TriageSchema.parse({ topics: ['room_problem'], needs_repair: true }), classifyMessageRules(text), text, booked);
    expect(t.topics).toContain('safety');
    expect(t.escalate).toBe(true);
  });

  it('escalates exactly for money and safety', () => {
    const text = 'What time is breakfast?';
    expect(triageFromAi(TriageSchema.parse({ topics: ['question'] }), classifyMessageRules(text), text, booked).escalate).toBe(false);
    const text2 = 'The TV is broken, I want a refund';
    const t2 = triageFromAi(TriageSchema.parse({ topics: ['room_problem', 'refund'], wants_money_back: true, needs_repair: true }), classifyMessageRules(text2), text2, booked);
    expect(t2.escalate).toBe(true);
  });

  it('template replies never mention money', () => {
    const text = 'I want my money back';
    const t = triageFromAi(TriageSchema.parse({ topics: ['refund'], wants_money_back: true }), classifyMessageRules(text), text, booked);
    const reply = templateReply(t, undefined, null);
    expect(reply).toMatch(/duty manager/);
    expect(reply).not.toMatch(/refund|money|compensat/i);
  });
});
