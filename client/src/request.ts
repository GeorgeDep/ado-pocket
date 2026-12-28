export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Call = <T = unknown>(
  method: Method,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
) => Promise<T>;

/** Makes requests below `root`, which for a space names that space, so no answer can be of another one. */
export const createCall =
  (root: string, onSignedOut: () => void): Call =>
  async <T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
    const raw = body instanceof Blob;
    let res: Response;
    try {
      res = await fetch(`${root}${path}`, {
        method,
        signal,
        headers: body === undefined || raw ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new ApiError("Can't reach the server", 0);
    }
    if (!res.ok) {
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 401) onSignedOut();
      throw new ApiError(error ?? `The server returned an error (${res.status})`, res.status);
    }
    return res.json() as Promise<T>;
  };
