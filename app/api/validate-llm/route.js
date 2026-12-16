import { resolveLlmConfig, callLlm } from '@/lib/llm-providers';
import { getRateLimitStatus, getClientIp } from '@/lib/rate-limit';

export const maxDuration = 40;

// Checks that a user's provider / endpoint / model / key actually work by
// sending a tiny completion. Only validates user-supplied keys; the key is
// never stored or logged.
export async function POST(request) {
  const rateLimit = getRateLimitStatus(getClientIp(request));
  if (rateLimit.isLimited) {
    return Response.json({ ok: false, error: 'Too many requests. Please wait a minute and try again.' }, { status: 429 });
  }

  let llm;
  try {
    ({ llm } = await request.json());
  } catch {
    return Response.json({ ok: false, error: 'Invalid request body' }, { status: 400 });
  }

  if (!llm?.apiKey || typeof llm.apiKey !== 'string' || !llm.apiKey.trim()) {
    return Response.json({ ok: false, error: 'Enter an API key to validate.' }, { status: 400 });
  }

  let config;
  try {
    config = resolveLlmConfig(llm);
  } catch (error) {
    return Response.json({ ok: false, error: error.message }, { status: 400 });
  }

  const started = Date.now();
  try {
    await callLlm(config, 'Reply with the single word: OK', { maxTokens: 16, allowEmpty: true });
    return Response.json({
      ok: true,
      provider: config.provider.label,
      model: config.model,
      endpoint: config.baseUrl,
      latencyMs: Date.now() - started,
    });
  } catch (error) {
    let hint = '';
    if (error.status === 401 || error.status === 403) hint = ' — the API key was rejected or lacks access.';
    else if (error.status === 404) hint = ' — check the endpoint URL, API format and model name.';
    else if (error.status === 429) hint = ' — rate limited or out of credits on your provider account.';
    else if (error.status === 400) hint = ' — the provider rejected the request; check the model name and API format.';
    return Response.json({ ok: false, error: `${error.message}${hint}` }, { status: 200 });
  }
}
