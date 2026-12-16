import { resolveLlmConfig, validateLlm } from '@/lib/llm-providers';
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
  const result = await validateLlm(config);
  if (result.ok) {
    return Response.json({
      ok: true,
      provider: config.provider.label,
      model: config.model,
      endpoint: config.baseUrl,
      style: result.style,
      switchedFrom: result.switchedFrom || null,
      latencyMs: Date.now() - started,
    });
  }
  return Response.json({ ok: false, error: `${result.error}${result.hint ? ' — ' + result.hint : ''}` });
}
