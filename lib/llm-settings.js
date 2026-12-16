// Client-side storage for the user's own AI provider / model / API key.
// The key lives only in the browser (sessionStorage by default, localStorage if
// "remember" is checked) and is sent to our API route per request.

const KEY = 'llmSettings';

export function getStoredLlmSettings() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(KEY) || window.localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveLlmSettings(settings, remember) {
  clearLlmSettings();
  const store = remember ? window.localStorage : window.sessionStorage;
  store.setItem(KEY, JSON.stringify({ ...settings, remember: !!remember }));
}

export function clearLlmSettings() {
  try {
    window.sessionStorage.removeItem(KEY);
    window.localStorage.removeItem(KEY);
  } catch {
    // storage unavailable; nothing to clear
  }
}
