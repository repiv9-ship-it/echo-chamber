import { config } from '../config.ts';
import { HttpError } from '../auth.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
export interface ToolDef { type: 'function'; function: { name: string; description: string; parameters: object } }

export const aiConfigured = () => Boolean(config.groq.apiKey);

/**
 * Models to use, in order: GROQ_MODEL first, then GROQ_FALLBACK_MODELS. Groq limits each model separately (requests
 * and tokens per minute and per day), so when one model's quota is used up the next one usually still answers.
 */
export function modelChain(): string[] {
  return [...new Set([config.groq.model, ...config.groq.fallbackModels].map(m => m.trim()).filter(Boolean))];
}

/** Model → time (ms) until which it is skipped (quota used up or model unavailable). */
const coolingUntil = new Map<string, number>();
let lastSwitch: { from: string; to: string; reason: string; at: number } | null = null;

/** Which model answers now and which ones are resting, for the status endpoint and the UI. */
export function aiModelStatus() {
  const now = Date.now();
  const chain = modelChain();
  return {
    models: chain.map(m => ({ model: m, availableInS: Math.max(0, Math.ceil(((coolingUntil.get(m) ?? 0) - now) / 1000)) })),
    active: chain.find(m => (coolingUntil.get(m) ?? 0) <= now) ?? null,
    lastSwitch
  };
}

function rest(model: string, seconds: number, reason: string) {
  coolingUntil.set(model, Date.now() + seconds * 1000);
  const next = modelChain().find(m => (coolingUntil.get(m) ?? 0) <= Date.now());
  if (next) {
    lastSwitch = { from: model, to: next, reason, at: Date.now() };
    console.warn(`[ai] ${model} ${reason}; switching to ${next} for ${Math.ceil(seconds)} s`);
  }
}

/** One chat-completions call to Groq (OpenAI-compatible), switching model when one is rate-limited. Errors become HttpError. */
export async function groqChat(messages: ChatMessage[], opts: { tools?: ToolDef[]; json?: boolean; maxTokens?: number; reasoning?: 'low' | 'medium' | 'high' } = {}) {
  if (!aiConfigured()) throw new HttpError(503, 'AI is not configured: set GROQ_API_KEY in the server .env.', 'ai_unconfigured');
  // Groq's free limits are per minute: when every model is resting, waiting a little beats failing.
  // Budget: 45 s of waiting per call, well inside the tunnel's 100 s request limit.
  let waitBudget = 45_000;
  for (;;) {
    const now = Date.now();
    const model = modelChain().find(m => (coolingUntil.get(m) ?? 0) <= now);
    if (!model) {
      // Every model is resting: wait once if the first one is back within 20 s, otherwise tell the user when.
      const soonest = Math.min(...modelChain().map(m => coolingUntil.get(m) ?? 0)) - now;
      if (soonest <= waitBudget) { const ms = Math.max(500, soonest); waitBudget -= ms; await new Promise(r => setTimeout(r, ms)); continue; }
      throw new HttpError(429, `All AI models have reached their usage limit. Try again in ${Math.ceil(soonest / 1000)} s.`, 'ai_rate_limited');
    }
    // The model occasionally generates a tool call Groq rejects (tool_use_failed) or runs out of tokens in JSON mode
    // (json_validate_failed): sampling differs per attempt, so retry the same model up to 3 times.
    for (let toolFailures = 0; ; toolFailures++) {
      try {
        return await groqOnce(model, messages, opts);
      } catch (err) {
        if (err instanceof ToolUseFailed && toolFailures < 2) continue;
        if (err instanceof ToolUseFailed) throw new HttpError(503, 'The AI produced an invalid data request three times. Try rephrasing the question.', 'ai_failed');
        if (err instanceof RateLimited) { rest(model, Math.max(10, err.retryAfterS), err.daily ? 'used up its daily quota' : 'hit its rate limit'); break; }
        if (err instanceof ModelUnavailable) { rest(model, 3600, 'is not available'); break; }
        throw err;
      }
    }
  }
}

interface Provider { name: string; baseUrl: string; apiKey: string }
const groq = (): Provider => ({ name: 'Groq', baseUrl: config.groq.baseUrl, apiKey: config.groq.apiKey });
const clean = (models: string[]) => [...new Set(models.map(m => m.trim()).filter(Boolean))];

/** Models that read room photos, in order: Groq's, then Google Gemini's when a key is set. Every model has its own limits. */
export function visionChain(): { provider: Provider; model: string }[] {
  const on = (provider: Provider, models: string[]) => (provider.apiKey ? clean(models).map(model => ({ provider, model })) : []);
  return [...on(groq(), config.groq.visionModels), ...on({ name: 'Google Gemini', baseUrl: config.gemini.baseUrl, apiKey: config.gemini.apiKey }, config.gemini.visionModels)];
}
export const visionConfigured = () => visionChain().length > 0;
/** Who may receive a room photo, for the privacy note in the app. */
export const visionProviders = () => [...new Set(visionChain().map(v => v.provider.name))];

const inWords = (s: number) => (s < 90 ? `${Math.ceil(s)} s` : s < 5400 ? `about ${Math.ceil(s / 60)} minutes` : `about ${Math.round(s / 3600)} hours`);

/** One picture + instructions → text. Switches to the next vision model when one is at its limit or fails; waits only when all are resting. */
export async function readPicture(prompt: string, imageUrl: string, maxTokens: number): Promise<{ text: string; model: string }> {
  const chain = visionChain();
  if (!chain.length) throw new HttpError(503, 'AI is not configured: set GROQ_API_KEY in the server .env.', 'ai_unconfigured');
  const messages = [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: imageUrl } }] }] as unknown as ChatMessage[];
  const failed = new Set<string>();                     // not used again for this photo
  let waitBudget = 45_000, lastError: HttpError | null = null;      // + the call itself: stays inside the tunnel's 100 s
  const started = Date.now();
  for (;;) {
    const now = Date.now(), left = chain.filter(c => !failed.has(c.model));
    if (!left.length || now - started > 75_000) throw lastError ?? new HttpError(503, 'The AI could not read this photo. Try again or retake it.', 'ai_failed');
    const pick = left.find(c => (coolingUntil.get(c.model) ?? 0) <= now);
    if (!pick) {
      const soonest = Math.max(500, Math.min(...left.map(c => coolingUntil.get(c.model) ?? 0)) - now);
      if (soonest > waitBudget) throw new HttpError(429, `The photo AI has reached its usage limit. Try again in ${inWords(soonest / 1000)}.`, 'ai_rate_limited');
      waitBudget -= soonest;
      await new Promise(r => setTimeout(r, soonest));
      continue;
    }
    const { provider, model } = pick;
    // Groq counts the reserved tokens against its quota, so start small there. Gemini's hidden thinking needs room.
    let tokens = provider.name === 'Groq' ? maxTokens : Math.max(6000, maxTokens);
    const skip = (seconds: number, why: string) => {
      coolingUntil.set(model, Date.now() + seconds * 1000);
      console.warn(`[ai] photo model ${model} ${why}; resting for ${Math.ceil(seconds)} s`);
    };
    for (let cutOff = 0; ;) {
      try {
        const res = await groqOnce(model, messages, { json: true, maxTokens: tokens, noThinking: true }, provider);
        return { text: res.message.content ?? '', model: res.model ?? model };
      } catch (err) {
        // usually an answer cut off by the token limit
        if (err instanceof ToolUseFailed && cutOff++ < 2) { tokens = Math.min(8000, tokens * 2); continue; }
        if (err instanceof RateLimited) skip(Math.max(1, err.retryAfterS), err.daily ? 'used up its daily quota' : 'hit its rate limit');
        else if (err instanceof ModelUnavailable) { skip(3600, 'is not available'); failed.add(model); lastError = new HttpError(503, `The photo model ${model} is not available on this ${provider.name} account.`, 'ai_failed'); }
        else { failed.add(model); console.warn(`[ai] photo model ${model} failed: ${(err as Error).message.slice(0, 160)}`); lastError = err instanceof HttpError ? err : new HttpError(503, 'The AI could not read this photo. Try again or retake it.', 'ai_failed'); }
        break;
      }
    }
  }
}

class ToolUseFailed extends Error {}
class ModelUnavailable extends Error {}
class RateLimited extends Error { constructor(public retryAfterS: number, public daily: boolean) { super('rate limited'); } }

async function groqOnce(model: string, messages: ChatMessage[], opts: { tools?: ToolDef[]; json?: boolean; maxTokens?: number; reasoning?: 'low' | 'medium' | 'high'; noThinking?: boolean }, provider = groq()) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 45_000);
  let res: Response;
  try {
    res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.2,
        max_tokens: opts.maxTokens ?? 1200,
        ...(opts.tools ? { tools: opts.tools, tool_choice: 'auto', parallel_tool_calls: true } : {}),
        ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
        // gpt-oss models count hidden reasoning against max_tokens; short structured answers need little of it.
        ...(opts.reasoning && /gpt-oss/.test(model) ? { reasoning_effort: opts.reasoning } : {}),
        // Qwen 3 thinks out loud in <think> tags: keep that out of the answer.
        ...(/qwen3/.test(model) ? { reasoning_format: 'hidden', ...(opts.noThinking ? { reasoning_effort: 'none' } : {}) } : {}),
        // Gemini 3 cannot switch its thinking off, only down.
        ...(opts.noThinking && /^gemini/.test(model) ? { reasoning_effort: 'low' } : {})
      })
    });
  } catch (err) {
    throw new HttpError(503, `AI provider unreachable (${(err as Error).name === 'AbortError' ? 'timeout' : 'network error'}).`, 'ai_failed');
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) {
    const full = await res.text().catch(() => '');
    if (res.status === 400 && (full.includes('tool_use_failed') || full.includes('json_validate_failed'))) throw new ToolUseFailed(full.slice(0, 300));
    if (res.status === 429 || (res.status === 413 && full.includes('rate_limit'))) {
      const ra = Number(res.headers.get('retry-after'));
      const daily = /per ?day|\(RPD\)|\(TPD\)/i.test(full);
      const inBody = Number(/"retryDelay":\s*"([\d.]+)s"/.exec(full)?.[1]);        // Gemini says it in the answer instead of a header
      throw new RateLimited(Number.isFinite(ra) && ra > 0 ? ra : daily ? 3600 : inBody > 0 ? inBody : 30, daily);
    }
    if (res.status === 404 || full.includes('model_not_found') || full.includes('model_decommissioned') || full.includes('does not exist')) {
      throw new ModelUnavailable(full.slice(0, 200));
    }
    const text = full.slice(0, 300);
    const msg = res.status === 401 ? `${provider.name} rejected the API key.` : `${provider.name} error ${res.status}: ${text}`;
    throw new HttpError(503, msg, 'ai_failed');
  }
  const data = await res.json() as { choices: { message: ChatMessage; finish_reason: string }[]; model: string; usage?: object };
  const choice = data.choices?.[0];
  if (!choice) throw new HttpError(503, `${provider.name} returned no answer.`, 'ai_failed');
  return { message: choice.message, model: data.model, usage: data.usage };
}
