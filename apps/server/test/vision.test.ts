import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const config = { groq: { apiKey: 'groq-key', model: 'chat', fallbackModels: [], visionModels: ['qwen3-eyes'], baseUrl: 'https://groq.test/v1' },
  gemini: { apiKey: 'google-key', visionModels: ['gemini-a', 'gemini-b'], baseUrl: 'https://google.test/v1' } };
vi.mock('../src/config.ts', () => ({ config }));

type Call = { url: string; key: string; body: Record<string, unknown> };
let calls: Call[], answer: Record<string, () => Response>, vision: typeof import('../src/ai/groq.ts');
const ok = (model: string) => new Response(JSON.stringify({ model, choices: [{ message: { role: 'assistant', content: `{"by":"${model}"}` } }] }));
const daily = () => new Response('{"error":{"message":"Rate limit reached on tokens per day (TPD)"}}', { status: 429, headers: { 'retry-after': '892' } });
const models = () => calls.map(c => c.body.model);
const read = () => vision.readPicture('look', 'data:image/jpeg;base64,AAAA', 1500);

beforeEach(async () => {
  calls = []; config.gemini.apiKey = 'google-key';
  answer = { 'qwen3-eyes': () => ok('qwen3-eyes'), 'gemini-a': () => ok('gemini-a'), 'gemini-b': () => ok('gemini-b') };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, key: (init.headers as Record<string, string>).Authorization, body });
    return answer[body.model]();
  }));
  vi.resetModules();                                    // forget which models are resting
  vision = await import('../src/ai/groq.ts');
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('photo model switching', () => {
  it('moves to the second provider when Groq is used up, with that provider\'s own key, and stays there', async () => {
    answer['qwen3-eyes'] = daily;
    expect((await read()).text).toBe('{"by":"gemini-a"}');
    expect((await read()).model).toBe('gemini-a');
    expect(models()).toEqual(['qwen3-eyes', 'gemini-a', 'gemini-a']);
    expect(calls.map(c => [c.url, c.key])).toEqual([['https://groq.test/v1/chat/completions', 'Bearer groq-key'], ...Array(2).fill(['https://google.test/v1/chat/completions', 'Bearer google-key'])]);
    expect(calls[1].body).toMatchObject({ reasoning_effort: 'low', response_format: { type: 'json_object' } });
    expect(calls[1].body).not.toHaveProperty('reasoning_format');
  });
  it('goes on when a model is gone, refuses the key or breaks', async () => {
    answer['qwen3-eyes'] = () => new Response('{"error":{"code":"model_not_found"}}', { status: 404 });
    answer['gemini-a'] = () => new Response('{"error":{"message":"API key not valid"}}', { status: 400 });
    expect((await read()).model).toBe('gemini-b');
  });
  it('says when to come back once every model is used up', async () => {
    for (const m of Object.keys(answer)) answer[m] = daily;
    await expect(read()).rejects.toMatchObject({ status: 429, code: 'ai_rate_limited', message: expect.stringMatching(/Try again in about 15 minutes/) });
    expect(models()).toEqual(['qwen3-eyes', 'gemini-a', 'gemini-b']);
  });
  it('never contacts Google without a key', async () => {
    config.gemini.apiKey = '';
    answer['qwen3-eyes'] = daily;
    expect(vision.visionProviders()).toEqual(['Groq']);
    await expect(read()).rejects.toMatchObject({ status: 429 });
    expect(models()).toEqual(['qwen3-eyes']);
  });
});
