export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** JSON fetch against the MARS API. The session travels in the HttpOnly cookie. */
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const e = data && data.error ? data.error : { code: 'http_' + res.status, message: res.statusText || 'Request failed' };
    throw new ApiError(res.status, e.code, e.message, e.details);
  }
  return data as T;
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'validation_failed' && Array.isArray(err.details)) {
      return err.details.map((i: { path: string[]; message: string }) => `${i.path.join('.')}: ${i.message}`).join('; ');
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}
