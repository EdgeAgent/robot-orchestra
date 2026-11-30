/**
 * Tiny typed fetch wrapper for the app's local API (V2). The rest of
 * the site calls fetch() directly; new V2 components use this so the
 * response shapes stay honest. Throws on non-2xx with the server's
 * error message when it sends one.
 */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
  if (!response.ok) {
    throw new Error(body.error || `Request failed: ${path} (HTTP ${response.status})`);
  }
  return body as T;
}
