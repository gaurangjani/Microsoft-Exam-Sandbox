// Provider registry + a single `callLlm` entry point.
// Safe to import from both server and client code (no Node-only APIs).

export const PROVIDERS = {
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    style: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    modelHint: 'e.g. openai/gpt-4o-mini, anthropic/claude-haiku-5-5',
    keyUrl: 'https://openrouter.ai/keys',
    envKey: 'OPENROUTER_API_KEY',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (ChatGPT models)',
    style: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    modelHint: 'e.g. gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    envKey: 'OPENAI_API_KEY',
    maxTokensParam: 'max_completion_tokens',
    omitTemperature: true, // reasoning-era models reject non-default temperature
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    style: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-haiku-5-5',
    modelHint: 'e.g. claude-haiku-5-5, claude-sonnet-5-5',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    envKey: 'ANTHROPIC_API_KEY',
  },
  google: {
    id: 'google',
    label: 'Google (Gemini)',
    style: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    modelHint: 'e.g. gemini-2.5-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
    envKey: 'GEMINI_API_KEY',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    style: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    modelHint: 'e.g. llama-3.3-70b-versatile',
    keyUrl: 'https://console.groq.com/keys',
    envKey: 'GROQ_API_KEY',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    style: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    modelHint: 'e.g. mistral-small-latest',
    keyUrl: 'https://console.mistral.ai/api-keys',
    envKey: 'MISTRAL_API_KEY',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode Zen',
    style: 'openai',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    modelsUrl: 'https://opencode.ai/inference/v1/models',
    sendSession: true,
    defaultModel: '',
    modelHint: 'Pick from the list (pay-as-you-go Zen models; Go-plan keys must use the OpenCode Go provider)',
    keyUrl: 'https://opencode.ai/auth',
    envKey: 'OPENCODE_API_KEY',
  },
  'opencode-go': {
    id: 'opencode-go',
    label: 'OpenCode Go',
    style: 'openai',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    modelsUrl: 'https://opencode.ai/inference/go/v1/models',
    sendSession: true,
    defaultModel: '',
    modelHint: 'Pick from the list (models included in your Go plan)',
    keyUrl: 'https://opencode.ai/auth',
    envKey: 'OPENCODE_API_KEY',
  },
  custom: {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    style: 'openai',
    baseUrl: '',
    defaultModel: '',
    modelHint: 'Model name as your endpoint expects it',
    keyUrl: null,
    envKey: 'LLM_API_KEY',
  },
};

export const DEFAULT_PROVIDER = 'openrouter';

const REQUEST_TIMEOUT_MS = 30000;
const MAX_OUTPUT_TOKENS = 800;

// Blocks obviously-internal targets so a user-supplied base URL can't be used
// to make the server call localhost / private networks (SSRF).
function validateCustomBaseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new Error('Custom provider needs a valid Base URL (e.g. https://api.example.com/v1)');
  }
  if (url.protocol !== 'https:') {
    throw new Error('Custom Base URL must use https://');
  }
  if (url.username || url.password) {
    throw new Error('Custom Base URL must not contain credentials');
  }
  const host = url.hostname.toLowerCase();
  const isPrivate =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '[::1]' ||
    /^\[(fc|fd|fe80)/.test(host) ||
    /^(0|10|127)\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    !host.includes('.');
  if (isPrivate) {
    throw new Error('Custom Base URL must be a public host');
  }
  return url.toString().replace(/\/+$/, '');
}

const STYLES = ['openai', 'anthropic', 'responses'];
const SUFFIX_STYLES = { '/chat/completions': 'openai', '/messages': 'anthropic', '/responses': 'responses' };

// People often paste the full endpoint (".../v1/responses"). Strip the path we
// append ourselves and remember which API format it implies.
function splitEndpoint(baseUrl) {
  for (const [suffix, style] of Object.entries(SUFFIX_STYLES)) {
    if (baseUrl.toLowerCase().endsWith(suffix)) return { baseUrl: baseUrl.slice(0, -suffix.length), impliedStyle: style };
  }
  return { baseUrl, impliedStyle: null };
}

/**
 * Decide which provider/model/key to use for a request.
 *
 * - If the user supplied their own API key, their provider/model/baseUrl are honored.
 * - Otherwise the server's configured defaults are used and any user-supplied
 *   provider/model is ignored, so nobody can spend the deployer's key on a model
 *   the deployer didn't choose.
 *
 * Server env (all optional, OpenRouter vars kept for backwards compatibility):
 *   LLM_PROVIDER, LLM_MODEL, LLM_BASE_URL, LLM_API_KEY,
 *   OPENROUTER_API_KEY / OPENROUTER_MODEL, or <PROVIDER>_API_KEY (e.g. OPENAI_API_KEY)
 */
function cleanSessionId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}

export function resolveLlmConfig(userSettings, env = process.env) {
  const userKey = typeof userSettings?.apiKey === 'string' ? userSettings.apiKey.trim() : '';

  if (userKey) {
    const provider = PROVIDERS[userSettings.provider];
    if (!provider) {
      throw new Error(`Unknown provider "${userSettings.provider}"`);
    }
    const model = (userSettings.model || '').trim() || provider.defaultModel;
    if (!model) {
      throw new Error(`Please enter a model name for ${provider.label}`);
    }
    // Any provider's endpoint can be overridden; blank means the provider default.
    const customUrl = (userSettings.baseUrl || '').trim();
    const split = splitEndpoint(provider.id === 'custom' || customUrl ? validateCustomBaseUrl(customUrl) : provider.baseUrl);
    const baseUrl = split.baseUrl;
    const style = STYLES.includes(userSettings.style) ? userSettings.style : split.impliedStyle || provider.style;
    return { provider, model, baseUrl, style, apiKey: userKey, source: 'user', sessionId: cleanSessionId(userSettings.sessionId) };
  }

  const provider = PROVIDERS[env.LLM_PROVIDER || DEFAULT_PROVIDER];
  if (!provider) {
    throw new Error(`LLM_PROVIDER "${env.LLM_PROVIDER}" is not supported`);
  }
  const apiKey = env.LLM_API_KEY || env[provider.envKey];
  if (!apiKey) {
    throw new Error(
      `No API key configured. Add your own key via "AI Model" settings, or set ${provider.envKey} on the server.`
    );
  }
  const model =
    env.LLM_MODEL || (provider.id === 'openrouter' ? env.OPENROUTER_MODEL : '') || provider.defaultModel;
  if (!model) {
    throw new Error('LLM_MODEL is not configured');
  }
  const baseUrl =
    provider.id === 'custom' ? validateCustomBaseUrl(env.LLM_BASE_URL) : env.LLM_BASE_URL || provider.baseUrl;
  const split = splitEndpoint(baseUrl);
  const style = STYLES.includes(env.LLM_API_STYLE) ? env.LLM_API_STYLE : split.impliedStyle || provider.style;
  return { provider, model, baseUrl: split.baseUrl, style, apiKey, source: 'server', sessionId: cleanSessionId(userSettings?.sessionId) };
}

async function readError(response) {
  try {
    const body = await response.json();
    return body.error?.message || body.message || response.statusText;
  } catch {
    return response.statusText || `HTTP ${response.status}`;
  }
}

/**
 * Send a single-prompt completion to the resolved provider.
 * Returns { content, truncated }.
 */
export async function callLlm(config, prompt, { maxTokens = MAX_OUTPUT_TOKENS, allowEmpty = false, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const { provider, model, baseUrl, apiKey } = config;
  const style = config.style || provider.style;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let url;
  let headers;
  let body;

  if (style === 'responses') {
    url = `${baseUrl}/responses`;
    headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
    body = { model, input: prompt, max_output_tokens: Math.max(maxTokens, 16) };
  } else if (style === 'anthropic') {
    url = `${baseUrl}/messages`;
    headers = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    };
    body = { model, max_tokens: maxTokens, temperature: 0.7, messages: [{ role: 'user', content: prompt }] };
  } else {
    url = `${baseUrl}/chat/completions`;
    headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
    if (provider.id === 'openrouter') {
      headers['HTTP-Referer'] = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    }
    body = {
      model,
      messages: [{ role: 'user', content: prompt }],
      [provider.maxTokensParam || 'max_tokens']: maxTokens,
    };
    if (!provider.omitTemperature) body.temperature = 0.7;
  }

  // OpenCode Go/Zen route and cache per conversation and ask clients to identify themselves.
  if (provider.sendSession) {
    headers['User-Agent'] = 'microsoft-exam-sandbox/1.0';
    headers['x-opencode-session'] = config.sessionId || globalThis.crypto.randomUUID();
  }

  let response;
  try {
    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(
        `${provider.label} model "${model}" did not respond within 30 seconds. Try a faster model or another provider.`
      );
    }
    throw new Error(`Could not reach ${provider.label}: ${err.message}`);
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    const err = new Error(`${provider.label} API error (${response.status}): ${await readError(response)}`);
    err.status = response.status;
    throw err;
  }

  let data;
  try {
    data = await response.json();
  } catch (e) {
    throw new Error(`${provider.label} returned invalid JSON: ${e.message}`);
  }

  let content;
  let truncated;
  if (style === 'responses') {
    content =
      typeof data.output_text === 'string'
        ? data.output_text
        : (data.output || [])
            .flatMap((o) => (Array.isArray(o.content) ? o.content : []))
            .filter((c) => c.type === 'output_text' || typeof c.text === 'string')
            .map((c) => c.text)
            .join('');
    truncated = data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens';
  } else if (style === 'anthropic') {
    content = Array.isArray(data.content) ? data.content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '';
    truncated = data.stop_reason === 'max_tokens';
  } else {
    const choice = data.choices?.[0];
    if (!choice?.message) {
      throw new Error(`Invalid response format from ${provider.label} API`);
    }
    content = choice.message.content;
    truncated = choice.finish_reason === 'length';
  }

  if (allowEmpty && (typeof content !== 'string' || content.length === 0)) {
    return { content: '', truncated };
  }

  if (typeof content !== 'string' || content.length === 0) {
    throw new Error(
      `${provider.label} model "${model}" returned empty content. It may not support this type of request, or may be a reasoning model that spent the whole output budget thinking. Try a different model.`
    );
  }

  return { content, truncated };
}

// Best-effort GET {baseUrl}/models so we can tell the user whether their model name exists.
async function listModels(config, style) {
  const headers =
    style === 'anthropic'
      ? { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' }
      : { Authorization: `Bearer ${config.apiKey}` };
  try {
    const res = await fetch(config.provider.modelsUrl || `${config.baseUrl}/models`, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = await res.json();
    const arr = Array.isArray(data) ? data : data.data || data.models || [];
    const ids = arr.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean);
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}

/**
 * Check that a config works. On a request-shaped failure (400/404/405/422) it
 * retries the other API formats and checks the provider's model list, so the
 * user learns whether the format, the model name, or the provider is at fault.
 * Returns { ok, style, error?, hint?, models? }.
 */
export async function validateLlm(config) {
  const opts = { maxTokens: 16, allowEmpty: true, timeoutMs: 12000 };
  const prompt = 'Reply with the single word: OK';
  const style = config.style || config.provider.style;

  try {
    await callLlm({ ...config, style }, prompt, opts);
    return { ok: true, style };
  } catch (error) {
    let hint = '';
    if (error.status === 401 || error.status === 403) hint = 'The API key was rejected or lacks access.';
    else if (error.status === 429) hint = 'Rate limited, or out of credits on your provider account.';
    if (![400, 404, 405, 422].includes(error.status)) {
      return { ok: false, style, error: error.message, hint };
    }

    // Is a different API format the real problem?
    for (const alt of STYLES.filter((x) => x !== style)) {
      try {
        await callLlm({ ...config, style: alt }, prompt, opts);
        return { ok: true, style: alt, switchedFrom: style };
      } catch {
        // keep trying
      }
    }

    // Is the model name the problem?
    const models = await listModels(config, style);
    if (models && !models.includes(config.model)) {
      hint = `"${config.model}" is not in this provider's model list. Available: ${models.slice(0, 12).join(', ')}${models.length > 12 ? ', …' : ''}.`;
    } else if (models) {
      hint = `"${config.model}" is listed by the provider but it says it is unavailable. It may be temporarily down or not enabled for your plan; try another model.`;
    } else {
      hint = 'No API format worked and the provider has no readable model list. Check the model name and endpoint.';
    }
    return { ok: false, style, error: error.message, hint };
  }
}
