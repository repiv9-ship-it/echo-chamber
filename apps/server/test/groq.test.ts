import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config.ts', () => ({
  config: { groq: { apiKey: 'test-key', model: 'main-model', fallbackModels: ['backup-a', 'backup-b'], baseUrl: 'https://groq.test/v1' } }
}));

const { groqChat, aiModelStatus } = await import('../src/ai/groq.ts');

function reply(model: string) {
  return new Response(JSON.stringify({ model, choices: [{ message: { role: 'assistant', content: `hi from ${model}` }, finish_reason: 'stop' }] }), { status: 200 });
}
function limited(retryAfter: number, daily = false) {
  const body = { error: { message: daily ? 'Rate limit reached on tokens per day (TPD)' : 'Rate limit reached on requests per minute', code: 'rate_limit_exceeded' } };
  return new Response(JSON.stringify(body), { status: 429, headers: { 'retry-after': String(retryAfter) } });
}

afterEach(() => vi.unstubAllGlobals());

describe('AI model fallback', () => {
  it('switches to the next model when the main one hits its quota, then keeps using it', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model as string;
      asked.push(model);
      return model === 'main-model' ? limited(3600, true) : reply(model);
    }));
    const first = await groqChat([{ role: 'user', content: 'hello' }]);
    expect(first.model).toBe('backup-a');
    expect(asked).toEqual(['main-model', 'backup-a']);

    // The main model rests until its quota resets: the next question goes straight to the backup.
    const second = await groqChat([{ role: 'user', content: 'again' }]);
    expect(second.model).toBe('backup-a');
    expect(asked).toEqual(['main-model', 'backup-a', 'backup-a']);

    const st = aiModelStatus();
    expect(st.active).toBe('backup-a');
    expect(st.lastSwitch).toMatchObject({ from: 'main-model', to: 'backup-a', reason: 'used up its daily quota' });
    expect(st.models.find(m => m.model === 'main-model')!.availableInS).toBeGreaterThan(3000);
  });

  it('skips a model that no longer exists and reports when every model is limited', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model as string;
      if (model === 'backup-a') return new Response('{"error":{"code":"model_decommissioned"}}', { status: 400 });
      return limited(600);
    }));
    await expect(groqChat([{ role: 'user', content: 'hello' }])).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/All AI models/) });
    expect(aiModelStatus().active).toBeNull();
  });
});

describe('compactForModel', () => {
  it('turns lists into tables, shortens timestamps and caps the size', async () => {
    const { compactForModel } = await import('../src/routes/ai.ts');
    const rows = Array.from({ length: 4 }, (_, i) => ({ device: `D${i}`, avg: i, last: '2026-12-11T21:05:04.045+00:00' }));
    const out = JSON.parse(compactForModel({ sensors: rows }));
    expect(out.sensors.columns).toEqual(['device', 'avg', 'last']);
    expect(out.sensors.rows[0]).toEqual(['D0', 0, '2026-12-11 21:05Z']);
    expect(compactForModel({ big: 'x'.repeat(20_000) }).length).toBeLessThan(9100);
  });
});
