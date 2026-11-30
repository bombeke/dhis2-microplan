/**
 * Turning HTTP / network failures into something a planner can act on.
 *
 * External services (the settlement register) and the DHIS2 API both fail in
 * ways whose raw messages mean little to a user: "Settlement lookup failed
 * (502)", "Failed to fetch", or an app-runtime error carrying an HTML gateway
 * page. `describeError` classifies the failure and returns a short title, a
 * plain explanation, and whether trying again is likely to help.
 */

/** A failed response from an external service, with its status and host. */
export class ServiceError extends Error {
  constructor(
    public status: number,
    public service: string,
    public host: string,
    message?: string
  ) {
    super(message ?? `${service} request failed (${status})`);
    this.name = 'ServiceError';
  }
}

/** Throw a ServiceError for a non-OK fetch response. */
export function assertOk(res: Response, service: string, url: string): void {
  if (res.ok) return;
  let host = '';
  try {
    host = new URL(url, window.location.href).host;
  } catch {
    /* relative or malformed URL: leave host empty */
  }
  throw new ServiceError(res.status, service, host);
}

/** The HTTP status behind an error, if one can be found. */
export function httpStatusOf(e: unknown): number | null {
  if (e instanceof ServiceError) return e.status;
  const any = e as any;
  const s = any?.details?.httpStatusCode ?? any?.status ?? any?.httpStatusCode;
  if (typeof s === 'number') return s;
  const m = /\b([45]\d\d)\b/.exec(String(any?.message ?? ''));
  return m ? Number(m[1]) : null;
}

const STATUS_TEXT: Record<number, string> = {
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
  429: 'Too Many Requests',
  408: 'Request Timeout',
};

/** Worth retrying: gateway / availability errors, timeouts, rate limits, and lost connections. */
export function isTransient(e: unknown): boolean {
  const s = httpStatusOf(e);
  if (s !== null) return s >= 500 || s === 408 || s === 429;
  return isNetworkError(e);
}

/** fetch() rejected before any response: offline, DNS, CORS, connection reset. */
export function isNetworkError(e: unknown): boolean {
  const msg = String((e as any)?.message ?? '');
  return (
    (e instanceof TypeError && /fetch|network|load failed/i.test(msg)) ||
    /network error|failed to fetch|networkerror/i.test(msg)
  );
}

export const isAbort = (e: unknown) => (e as any)?.name === 'AbortError';

export interface FriendlyError {
  title: string;
  detail: string;
  retryable: boolean;
}

/**
 * A readable account of a failure. `what` names the thing being done
 * ("load the settlements for Dala", "save the microplan") and `service` names
 * the system being talked to ("the settlement service", "DHIS2").
 */
export function describeError(e: unknown, what: string, service = 'the server'): FriendlyError {
  const status = httpStatusOf(e);
  const svc = e instanceof ServiceError && e.host ? `${service} (${e.host})` : service;
  const code = status ? ` (${status}${STATUS_TEXT[status] ? ` ${STATUS_TEXT[status]}` : ''})` : '';

  if (status === 502 || status === 503 || status === 504) {
    return {
      title: `${capitalise(service)} is not responding`,
      detail: `Couldn’t ${what}: ${svc} is temporarily unavailable${code}. This is usually brief — try again in a moment.`,
      retryable: true,
    };
  }
  if (status === 429) {
    return {
      title: `${capitalise(service)} is busy`,
      detail: `Couldn’t ${what}: ${svc} is receiving too many requests${code}. Wait a few seconds and try again.`,
      retryable: true,
    };
  }
  if (status !== null && status >= 500) {
    return {
      title: `${capitalise(service)} had a problem`,
      detail: `Couldn’t ${what}: ${svc} reported an error${code}. Try again; if it keeps happening, tell your administrator.`,
      retryable: true,
    };
  }
  if (status === 401 || status === 403) {
    return {
      title: 'Not allowed',
      detail: `Couldn’t ${what}: ${svc} refused access${code}. Your session may have expired — reload the page and sign in again.`,
      retryable: false,
    };
  }
  if (status === 404) {
    return {
      title: 'Not found',
      detail: `Couldn’t ${what}: ${svc} doesn’t recognise the address${code}. An administrator should check Settings → Environment.`,
      retryable: false,
    };
  }
  if (status !== null && status >= 400) {
    return {
      title: 'Request rejected',
      detail: `Couldn’t ${what}: ${svc} rejected the request${code}. An administrator should check the service URL and field names in Settings → Environment.`,
      retryable: false,
    };
  }
  if (isNetworkError(e)) {
    return {
      title: 'No connection',
      detail: `Couldn’t ${what}: ${svc} couldn’t be reached. Check your internet connection and try again.`,
      retryable: true,
    };
  }
  return {
    title: 'Something went wrong',
    detail: `Couldn’t ${what}: ${(e as Error)?.message || String(e)}`,
    retryable: true,
  };
}

/**
 * Run `fn`, retrying a transient failure (gateway error, timeout, dropped
 * connection) up to `attempts` times in all, with a growing delay. Use it for
 * reads and other idempotent requests only.
 */
export async function retryTransient<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const base = opts.baseDelayMs ?? 1000;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !isTransient(e) || isAbort(e)) throw e;
      await new Promise((r) => setTimeout(r, base * i));
    }
  }
}

/**
 * A one-line reason, short enough for a table cell or a tooltip:
 * "Service unavailable — 502 Bad Gateway", "No connection", "Rejected — 400".
 */
export function shortError(e: unknown): string {
  const status = httpStatusOf(e);
  if (status !== null) {
    const text = STATUS_TEXT[status] ? `${status} ${STATUS_TEXT[status]}` : String(status);
    if (status === 502 || status === 503 || status === 504) return `Service unavailable — ${text}`;
    if (status >= 500) return `Server error — ${text}`;
    if (status === 401 || status === 403) return `Access refused — ${text}`;
    if (status === 404) return `Address not found — ${text}`;
    return `Rejected — ${text}`;
  }
  if (isNetworkError(e)) return 'No connection';
  return (e as Error)?.message || String(e);
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
