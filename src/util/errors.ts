/**
 * Turns low-level failures (HTTP codes, network errors) into sentences a duty manager can act on.
 * Every message says what went wrong in plain words, keeps the server's own reason when there is
 * one, and, where it helps, says what to check.
 */

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export function httpLabel(status: number): string {
  return `HTTP ${status}${STATUS_TEXT[status] ? ` ${STATUS_TEXT[status]}` : ''}`;
}

const NETWORK_CAUSES: Record<string, string> = {
  ENOTFOUND: 'the address could not be found (check the URL and your internet connection)',
  EAI_AGAIN: 'the address could not be looked up right now (internet or DNS problem)',
  ECONNREFUSED: 'the connection was refused (nothing is answering at that address)',
  ECONNRESET: 'the connection was dropped halfway',
  ETIMEDOUT: 'the connection timed out',
  UND_ERR_CONNECT_TIMEOUT: 'the connection timed out',
  UND_ERR_SOCKET: 'the connection was dropped halfway',
  CERT_HAS_EXPIRED: 'the secure connection failed because a certificate has expired',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'the secure connection could not be verified (a proxy or antivirus may be intercepting HTTPS)',
  SELF_SIGNED_CERT_IN_CHAIN: 'the secure connection could not be verified (a proxy or antivirus may be intercepting HTTPS)',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'the secure connection could not be verified (a proxy or antivirus may be intercepting HTTPS)',
};

/** Why a fetch() threw, in plain words. */
export function networkCause(e: unknown): string {
  const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string; errors?: { code?: string }[] } };
  const code = err?.cause?.code ?? err?.cause?.errors?.[0]?.code ?? '';
  if (code && NETWORK_CAUSES[code]) return NETWORK_CAUSES[code];
  const text = err?.cause?.message || err?.message || '';
  if (/fetch failed/i.test(text) || !text) return 'the connection failed (check your internet connection)';
  return text;
}

const HOTEL_ACTIONS: Record<string, string> = {
  'GET /status': 'checking whether the day is running',
  'GET /rooms': 'reading the room list',
  'GET /bookings': 'reading the booking report',
  'GET /events': 'reading new events',
  'POST /assign': 'giving a guest a room',
  'POST /clean': 'sending a cleaner',
  'POST /repair': 'sending the repair person',
  'POST /reply': 'answering a guest message',
};

export function hotelAction(method: string, path: string): string {
  return HOTEL_ACTIONS[`${method} ${path.split('?')[0]}`] ?? `${method} ${path.split('?')[0]}`;
}

/**
 * Explains a failed call to the hotel system. The result is a short reason that callers put after
 * their own context, e.g. "Could not give room 204 to Anna (B1042): the hotel system refused: ...".
 */
export function explainHotelFailure(o: {
  method: string;
  path: string;
  status: number;
  serverMessage?: string | null;
  timeoutMs?: number;
  networkError?: unknown;
  invalidJson?: boolean;
}): string {
  const path = o.path.split('?')[0];
  const said = o.serverMessage ? `"${o.serverMessage}"` : '';
  if (o.networkError !== undefined) return `could not connect to the hotel system: ${networkCause(o.networkError)}`;
  if (o.timeoutMs) return `the hotel system did not answer within ${Math.round(o.timeoutMs / 1000)} seconds`;
  if (o.invalidJson) return 'the hotel system sent an answer that is not valid JSON';
  const code = httpLabel(o.status);
  switch (o.status) {
    case 401:
      return `the hotel system rejected the key (${code}) - check that HOTEL_API_KEY in .env is exactly the key on the task page`;
    case 403:
      return `the hotel system refused access${said ? `: ${said}` : ''} (${code}) - check HOTEL_API_KEY in .env, or whether the task has closed`;
    case 404:
      if (o.method === 'GET') return `the hotel system has no address ${path} (${code}) - check HOTEL_API_BASE in .env`;
      return said ? `the hotel system says ${said} (${code})` : `the hotel system could not find that booking, room or message (${code})`;
    case 400:
    case 422:
      return `the hotel system did not accept the request${said ? `: ${said}` : ''} (${code})`;
    case 409:
      return `the hotel system refused${said ? `: ${said}` : ' because of the current state'} (${code})`;
    case 429:
      return `too many requests - the hotel system asked us to slow down (${code})`;
    default:
      if (o.status >= 500) return `the hotel system had a problem on its side${said ? `: ${said}` : ''} (${code}) - it will be tried again`;
      return `${said || 'unexpected answer from the hotel system'} (${code})`;
  }
}

/** Explains a failed call to an AI provider; `envName` is the .env setting holding its key. */
export function explainAiFailure(o: {
  label: string;
  envName: string;
  model: string;
  status: number;
  serverMessage?: string | null;
  timeoutMs?: number;
  networkError?: unknown;
}): { message: string; kind: AiFailureKind } {
  const said = o.serverMessage ? `: ${o.serverMessage.replace(/ in organization `[^`]*`/, '').slice(0, 260)}` : '';
  if (o.networkError !== undefined) return { kind: 'network', message: `could not connect to ${o.label}: ${networkCause(o.networkError)}` };
  if (o.timeoutMs) return { kind: 'timeout', message: `${o.label} did not answer within ${Math.round(o.timeoutMs / 1000)} seconds` };
  const code = httpLabel(o.status);
  const keyProblem = /api[_ ]?key|key not valid|invalid.*key|unauthenticated|authenticat|credential|permission_denied/i.test(o.serverMessage ?? '');
  if (o.status === 401 || o.status === 403 || (o.status === 400 && keyProblem)) {
    return { kind: 'auth', message: `${o.label} rejected the API key (${code}${said}) - check ${o.envName} in .env` };
  }
  if (o.status === 404 || /model.*(not found|does not exist|decommissioned|not supported)/i.test(o.serverMessage ?? '')) {
    return { kind: 'model', message: `${o.label} does not offer the model "${o.model}" (${code}${said})` };
  }
  if (o.status === 429) return { kind: 'quota', message: `${o.label} usage limit reached for now (${code}${said})` };
  if (o.status >= 500) return { kind: 'server', message: `${o.label} is having problems on its side (${code}${said})` };
  if (o.status === 400 || o.status === 422) return { kind: 'bad_request', message: `${o.label} did not accept the request (${code}${said})` };
  return { kind: 'server', message: `${o.label} answered with an error (${code}${said})` };
}

export type AiFailureKind = 'auth' | 'model' | 'quota' | 'server' | 'bad_request' | 'timeout' | 'network' | 'format' | 'unavailable';
