/**
 * The local HTTP server — ALL its endpoints are in this file.
 *
 * The ApexCRM web app and the Click to Dial extension send commands here:
 *
 *   GET  /v1/status         → { app, version, bridge, authenticated, userId, inCall }
 *   POST /v1/call/contact   { contactId, phone?, inboxId?, threadId? }   → 202 { accepted: true }
 *   POST /v1/call/number    { phone }                                    → 202 { accepted: true }
 *   POST /v1/window/show                                                 → 200 { accepted: true }
 *   POST /v1/auth/handoff   { code }    → 501 until the backend has the one-time code endpoints
 *   POST /v1/auth/logout                → 501, same
 *
 * A call command only opens the call window with the contact or number chosen —
 * the user presses Call there; nothing is dialled by itself (as Click to Dial works in the web).
 *
 * Safety: listens on 127.0.0.1 only; a request with an `Origin` outside the allow-list gets 403
 * and no CORS headers; the `Host` must be the loopback address (DNS rebinding); bodies are JSON
 * only (`Content-Type: application/json` — a plain HTML form of another site cannot send it).
 */
import * as http from 'node:http';

import type { DialerCommand, DialerStatus } from '../shared/bridge';
import { DIAL_MAX_DIGITS, LOCAL_API_HOST, LOCAL_API_PORT } from './config';

export interface DispatchResult {
  readonly accepted: boolean;
  /** Why not: `web-bridge-required` — the loaded web has no desktop support and the command needs it. */
  readonly reason?: string;
}

export interface LocalApiDeps {
  readonly version: string;
  isAllowedOrigin(origin: string): boolean;
  dispatch(command: DialerCommand): DispatchResult;
  /** Null — the page has not reported yet (or the web has no desktop support). */
  getStatus(): DialerStatus | null;
  isBridgeReady(): boolean;
  /** The port is taken or the server failed: shown to the user, the app keeps running. */
  onError(error: NodeJS.ErrnoException): void;
}

const MAX_BODY_BYTES = 4 * 1024;
const ID_PATTERN = /^[\w-]{1,64}$/;
const ALLOWED_HOSTS = new Set([`${LOCAL_API_HOST}:${LOCAL_API_PORT}`, `localhost:${LOCAL_API_PORT}`]);

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string
  ) {
    super(code);
  }
}

export function startLocalApi(deps: LocalApiDeps): http.Server {
  const server = http.createServer((req, res) => {
    void handle(req, res, deps);
  });
  server.on('error', error => deps.onError(error as NodeJS.ErrnoException));
  server.listen(LOCAL_API_PORT, LOCAL_API_HOST, () => {
    console.log(`[local-api] http://${LOCAL_API_HOST}:${LOCAL_API_PORT}`);
  });
  return server;
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, deps: LocalApiDeps): Promise<void> {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
  try {
    if (!ALLOWED_HOSTS.has(req.headers.host ?? '')) {
      throw new HttpError(403, 'forbidden-host');
    }
    // Browsers send `Origin` on every cross-origin request that can reach these routes.
    // No `Origin` at all is a local program (curl, a test) — it could do far more than open a window anyway.
    if (origin !== null && !deps.isAllowedOrigin(origin)) {
      throw new HttpError(403, 'forbidden-origin');
    }
    if (origin !== null) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }

    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      // Asked for by Chromium's private / local network access preflight.
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '600');
      res.writeHead(204).end();
      return;
    }

    if (path === '/v1/status') {
      requireMethod(req, 'GET');
      const status = deps.getStatus();
      send(res, 200, {
        app: 'apexcrm-dialer',
        version: deps.version,
        bridge: deps.isBridgeReady(),
        authenticated: status?.authenticated ?? null,
        userId: status?.userId ?? null,
        inCall: status?.inCall ?? null,
      });
      return;
    }

    requireMethod(req, 'POST');
    switch (path) {
      case '/v1/call/contact': {
        const body = await readJson(req);
        const contactId = requireId(body['contactId'], 'contactId');
        const phone = body['phone'] === undefined ? undefined : requirePhone(body['phone']);
        const inboxId = body['inboxId'] === undefined || body['inboxId'] === null ? undefined : requireId(body['inboxId'], 'inboxId');
        const threadId = body['threadId'] === undefined || body['threadId'] === null ? undefined : requireId(body['threadId'], 'threadId');
        respond(res, deps.dispatch({ type: 'call-contact', contactId, phone, inboxId, threadId }), 202);
        return;
      }
      case '/v1/call/number': {
        const body = await readJson(req);
        respond(res, deps.dispatch({ type: 'call-number', phone: requirePhone(body['phone']) }), 202);
        return;
      }
      case '/v1/window/show':
        respond(res, deps.dispatch({ type: 'show' }), 200);
        return;
      case '/v1/auth/handoff':
      case '/v1/auth/logout':
        // Stage 4 of the plan: needs the backend's one-time code endpoints. Until then the user signs in inside the app.
        throw new HttpError(501, 'not-implemented');
      default:
        throw new HttpError(404, 'not-found');
    }
  } catch (error) {
    if (error instanceof HttpError) {
      send(res, error.status, { error: error.code });
    } else {
      console.error('[local-api]', error);
      send(res, 500, { error: 'internal' });
    }
  }
}

function respond(res: http.ServerResponse, result: DispatchResult, okStatus: number): void {
  if (result.accepted) {
    send(res, okStatus, { accepted: true });
  } else {
    send(res, 501, { accepted: false, error: result.reason ?? 'not-accepted' });
  }
}

function requireMethod(req: http.IncomingMessage, method: string): void {
  if (req.method !== method) {
    throw new HttpError(405, 'method-not-allowed');
  }
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new HttpError(422, `invalid-${field}`);
  }
  return value;
}

/** Digits only, as the web's `dialableDigits`: "+1 (509) 555-0100" → "15095550100". */
function requirePhone(value: unknown): string {
  const digits = typeof value === 'string' ? value.replace(/\D/g, '') : '';
  if (!digits || digits.length > DIAL_MAX_DIGITS) {
    throw new HttpError(422, 'invalid-phone');
  }
  return digits;
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') {
    return Promise.reject(new HttpError(415, 'json-required'));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('not an object');
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new HttpError(422, 'invalid-json'));
      }
    });
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
