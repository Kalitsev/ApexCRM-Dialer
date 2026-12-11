/**
 * Settings of the app: constants here, the user's choices in `settings.json` of the app's data folder.
 */
import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The local server listens on the loopback interface only. The web uses the IP, not `localhost` (Safari). */
export const LOCAL_API_HOST = '127.0.0.1';
/**
 * Fixed and unusual on purpose: the web and the extension know exactly this port.
 * Keep in sync with the web app's constant. TODO: confirm it does not clash with software on the client's machines.
 */
export const LOCAL_API_PORT = 47821;

/** Keep in sync with `appId` in `electron-builder.yml`. */
export const APP_ID = 'net.gitstel.apexcrm.dialer';

/** Deep link scheme, `apexcrm-dialer://call/number?phone=15095550100`. Keep in sync with `electron-builder.yml`. */
export const PROTOCOL = 'apexcrm-dialer';

export const DEFAULT_PORTAL_URL = 'https://connect.gitstel.net';
/** `ng serve` of ApexCRM-WebApplication — the default of an unpackaged run (`npm start`). */
export const DEV_PORTAL_URL = 'http://localhost:4200';

/** The web route that shows the call window alone. Until the web has it, the app falls back to `LEGACY_PATH`. */
export const DIALER_PATH = '/desktop-dialer';
/** The portal page the fallback opens; `?clickToDial=` on it opens the call window with a number (as the extension does). */
export const LEGACY_PATH = '/communications';
export const CLICK_TO_DIAL_PARAM = 'clickToDial';
/** No `apexDesktop.ready()` this long after the page loaded: the web has no desktop support yet. */
export const BRIDGE_READY_TIMEOUT_MS = 4_000;

/**
 * Compact mode: the window hugs the web's call window (330 wide), which reports its size (`setContentSize`).
 * `width` / `height` are the size until the first report; the limits guard against a nonsense report.
 */
export const COMPACT_WINDOW = { width: 330, height: 576, minWidth: 240, minHeight: 100, maxWidth: 800, maxHeight: 1400 } as const;
export const FULL_WINDOW = { width: 1280, height: 800, minWidth: 960, minHeight: 600 } as const;

/** The portal did not load: tried again this often. */
export const OFFLINE_RETRY_MS = 5_000;

/**
 * Origins of the Click to Dial extension allowed to call the local server,
 * e.g. `chrome-extension://<id>`, `safari-web-extension://<id>`. TODO: fill in with the published ids.
 */
export const EXTENSION_ORIGINS: readonly string[] = [];

/** Longest number the PBX dials (`DIAL_MAX_DIGITS` in the web app). */
export const DIAL_MAX_DIGITS = 15;

/** First words of the tab title the web blinks while a call rings off screen (`SOFTPHONE_INCOMING_TITLE`). */
export const INCOMING_TITLE_PREFIX = 'Incoming call';

/** Passed to the app when the system starts it at login (Windows): start in the tray, no window. */
export const HIDDEN_ARG = '--hidden';

interface Settings {
  portalUrl?: string;
  openAtLogin?: boolean;
}

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

let cached: Settings | null = null;

export function readSettings(): Settings {
  if (cached) {
    return cached;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    cached = parsed && typeof parsed === 'object' ? (parsed as Settings) : {};
  } catch {
    cached = {};
  }
  return cached;
}

export function writeSettings(patch: Settings): void {
  cached = { ...readSettings(), ...patch };
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(cached, null, 2));
  } catch (error) {
    console.error('[settings] not saved', error);
  }
}

/** `https://host/some/path` → `https://host`. Null for anything that is not an http(s) address. */
export function originOf(value: string | undefined | null): string | null {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

const PORTAL_ARG = '--portal=';

/** Origin of the portal: `--portal=` argument, `APEX_PORTAL_URL`, `settings.json`, then the default. */
export function portalOrigin(): string {
  const fromArg = process.argv.find(arg => arg.startsWith(PORTAL_ARG))?.slice(PORTAL_ARG.length);
  return (
    originOf(fromArg) ??
    originOf(process.env['APEX_PORTAL_URL']) ??
    originOf(readSettings().portalUrl) ??
    (app.isPackaged ? DEFAULT_PORTAL_URL : DEV_PORTAL_URL)
  );
}

/** Who may call the local server and use the preload bridge. */
export function isAllowedOrigin(origin: string | null | undefined): boolean {
  if (!origin) {
    return false;
  }
  if (origin === portalOrigin() || EXTENSION_ORIGINS.includes(origin)) {
    return true;
  }
  // A developer's web on `ng serve` may talk to a developer's build of the app.
  return !app.isPackaged && origin === DEV_PORTAL_URL;
}

export function assetPath(...parts: string[]): string {
  return path.join(app.getAppPath(), ...parts);
}
