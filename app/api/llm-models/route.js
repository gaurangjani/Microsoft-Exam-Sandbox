import { PROVIDERS } from '@/lib/llm-providers';

// Public model lists for providers that publish one without an API key.
// Only fixed URLs from the provider registry are ever fetched.
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const provider = PROVIDERS[searchParams.get('provider')];
  if (!provider?.modelsUrl) {
    return Response.json({ models: [] });
  }
  try {
    const res = await fetch(provider.modelsUrl, { signal: AbortSignal.timeout(8000), next: { revalidate: 600 } });
    if (!res.ok) return Response.json({ models: [] });
    const data = await res.json();
    const arr = Array.isArray(data) ? data : data.data || [];
    const models = arr
      .filter((m) => m?.id && (!m.type || m.type === 'chat'))
      .map((m) => ({ id: m.id, name: m.name || m.id }));
    return Response.json({ models });
  } catch {
    return Response.json({ models: [] });
  }
}
