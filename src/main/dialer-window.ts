/**
 * The dialer window: the ApexCRM web app's call window, loaded from the portal.
 *
 * The window never closes while the app runs — closing hides it to the tray, the page stays
 * alive and registered on the PBX (`backgroundThrottling: false`), so incoming calls ring.
 *
 * Two ways the page takes commands:
 *  - `bridge` — the web has desktop support: it called `apexDesktop.ready()` and listens to
 *    `onCommand`. The window is the compact call window.
 *  - `legacy` — the web has no desktop support yet: the whole portal is shown in a regular
 *    window and a number is passed the way the Click to Dial extension does it,
 *    `/communications?clickToDial=…` (a router navigation, the page is not reloaded).
 *    An incoming call is noticed by the tab title the web blinks ("Incoming call · …").
 *    This mode goes away once the web's `/desktop-dialer` route is released.
 */
import { app, BrowserWindow, IpcMainEvent, Notification, Session, session, shell } from 'electron';
import * as path from 'node:path';

import { DialerCommand, DialerStatus, IncomingCallInfo, IPC, WindowMode } from '../shared/bridge';
import {
  assetPath,
  BRIDGE_READY_TIMEOUT_MS,
  CLICK_TO_DIAL_PARAM,
  COMPACT_WINDOW,
  DIALER_PATH,
  FULL_WINDOW,
  INCOMING_TITLE_PREFIX,
  isAllowedOrigin,
  LEGACY_PATH,
  OFFLINE_RETRY_MS,
  originOf,
  portalOrigin,
} from './config';
import type { DispatchResult } from './local-api';

type PageMode = 'loading' | 'bridge' | 'legacy' | 'offline';

/** Permissions the portal's page may have; everything else (camera, screen capture, geolocation…) is refused. */
const ALLOWED_PERMISSIONS = new Set<string>(['media', 'notifications', 'speaker-selection', 'clipboard-sanitized-write']);

export class DialerWindow {
  private win: BrowserWindow | null = null;
  private pageMode: PageMode = 'loading';
  private appliedWindowMode: WindowMode | null = null;
  private status: DialerStatus | null = null;
  private quitting = false;
  /** The web answered no `ready()` once: the next loads go straight to the legacy page. Reset by Reload. */
  private legacy = false;
  /** The last command received while the page could not take it yet. */
  private pending: DialerCommand | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  /** The system notification of the call that rings now. */
  private incomingNotification: Notification | null = null;

  /** Counts the window's size changes, so only the last one is corrected (`keepContentSize`). */
  private sizeTurn = 0;
  /** The content size the page asked for last in compact mode. */
  private askedSize: [number, number] | null = null;

  constructor(private readonly version: string) {}

  public create(): void {
    const ses = session.fromPartition('persist:apexcrm-dialer');
    this.configureSession(ses);

    const win = new BrowserWindow({
      width: COMPACT_WINDOW.width,
      height: COMPACT_WINDOW.height,
      minWidth: COMPACT_WINDOW.minWidth,
      minHeight: COMPACT_WINDOW.minHeight,
      useContentSize: true,
      resizable: false,
      maximizable: false,
      show: false,
      title: 'ApexCRM Dialer',
      backgroundColor: '#ffffff',
      autoHideMenuBar: true,
      fullscreenable: false,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'preload.js'),
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // The hidden window keeps its timers: SIP keepalive, token refresh, the ringtone.
        backgroundThrottling: false,
        spellcheck: false,
        additionalArguments: [`--apex-desktop-version=${this.version}`],
      },
    });
    this.win = win;
    this.appliedWindowMode = 'compact';

    win.on('close', event => {
      if (!this.quitting) {
        event.preventDefault();
        win.hide();
      }
    });
    // Raised above everything for an incoming call; once the user is in the window it behaves normally again.
    win.on('focus', () => this.stopAttention());

    const contents = win.webContents;
    contents.on('did-start-navigation', details => {
      // A real reload of the page: its `ready()` has to come again.
      if (details.isMainFrame && !details.isSameDocument && this.pageMode === 'bridge') {
        this.pageMode = 'loading';
      }
    });
    contents.on('did-finish-load', () => this.onPageLoaded());
    contents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
      // -3 is ERR_ABORTED: a navigation replaced by another one, not a failure.
      if (isMainFrame && errorCode !== -3) {
        this.showOffline();
      }
    });
    contents.on('page-title-updated', (_event, title) => {
      if (this.pageMode === 'legacy' && title.startsWith(INCOMING_TITLE_PREFIX)) {
        this.raiseForIncoming();
      }
    });
    contents.on('will-navigate', (event, url) => {
      if (originOf(url) !== portalOrigin()) {
        event.preventDefault();
        openExternal(url);
      }
    });
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: 'deny' };
    });

    this.loadDialer();
  }

  // ── Window ──

  public show(): void {
    const win = this.win;
    if (!win) {
      return;
    }
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
  }

  public hide(): void {
    this.win?.hide();
  }

  public toggle(): void {
    if (this.win?.isVisible() && this.win.isFocused()) {
      this.hide();
    } else {
      this.show();
    }
  }

  /** Tray → Reload: also tries the dialer route again (the web may have got it since). */
  public reload(): void {
    this.legacy = false;
    this.loadDialer();
  }

  /** The app really quits: `close` stops hiding the window. */
  public setQuitting(): void {
    this.quitting = true;
  }

  // ── Commands of the local server and deep links ──

  public dispatch(command: DialerCommand): DispatchResult {
    this.show();
    if (command.type === 'show') {
      return { accepted: true };
    }
    return this.deliver(command);
  }

  private deliver(command: DialerCommand): DispatchResult {
    switch (this.pageMode) {
      case 'bridge':
        this.win?.webContents.send(IPC.COMMAND, command);
        return { accepted: true };
      case 'legacy':
        return this.deliverLegacy(command);
      default:
        // Still loading, or offline: delivered when the page is there.
        this.pending = command;
        return { accepted: true };
    }
  }

  /** Without desktop support the web can only take a number, the way the extension passes it. */
  private deliverLegacy(command: DialerCommand): DispatchResult {
    const phone = command.type === 'show' ? undefined : command.phone;
    if (!phone || !/^\d+$/.test(phone)) {
      return { accepted: false, reason: 'web-bridge-required' };
    }
    // A router navigation (popstate), not a page load: a call in progress is not dropped.
    const target = JSON.stringify(`${LEGACY_PATH}?${CLICK_TO_DIAL_PARAM}=${phone}`);
    const script = `(() => { history.pushState(null, '', ${target}); window.dispatchEvent(new PopStateEvent('popstate', { state: null })); })();`;
    this.win?.webContents.executeJavaScript(script, true).catch(error => console.error('[dialer-window] legacy dial', error));
    return { accepted: true };
  }

  private flushPending(): void {
    const command = this.pending;
    this.pending = null;
    if (command) {
      this.deliver(command);
    }
  }

  // ── Messages of the page (preload bridge) ──

  /** Only our window's page, and only while it shows the portal, may talk to the main process. */
  public isTrustedSender(event: IpcMainEvent): boolean {
    return !!this.win && event.sender === this.win.webContents && isAllowedOrigin(originOf(event.senderFrame?.url));
  }

  public onBridgeReady(): void {
    this.clearReadyTimer();
    this.pageMode = 'bridge';
    this.legacy = false;
    this.flushPending();
  }

  public setStatus(status: DialerStatus): void {
    this.status = status;
  }

  public getStatus(): DialerStatus | null {
    return this.pageMode === 'bridge' ? this.status : null;
  }

  public isBridgeReady(): boolean {
    return this.pageMode === 'bridge';
  }

  public setWindowMode(mode: WindowMode): void {
    const win = this.win;
    if (!win || this.appliedWindowMode === mode) {
      return;
    }
    this.appliedWindowMode = mode;
    const size = mode === 'compact' ? COMPACT_WINDOW : FULL_WINDOW;
    // Resizable first: a fixed-size window ignores a new size on some platforms.
    win.setResizable(true);
    win.setMinimumSize(size.minWidth, size.minHeight);
    win.setContentSize(size.width, size.height);
    win.setResizable(mode === 'full');
    this.askedSize = mode === 'compact' ? [size.width, size.height] : null;
    this.keepContentSize(win, size.width, size.height);
    win.setMaximizable(mode === 'full');
    win.center();
  }

  /** Compact mode: the page's call window changed its size (another view, a list grew) — the app window follows. */
  public setContentSize(width: number, height: number): void {
    const win = this.win;
    if (!win || this.appliedWindowMode !== 'compact' || this.pageMode !== 'bridge') {
      return;
    }
    const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(value)));
    const next = [clamp(width, COMPACT_WINDOW.minWidth, COMPACT_WINDOW.maxWidth), clamp(height, COMPACT_WINDOW.minHeight, COMPACT_WINDOW.maxHeight)];
    // Against the size asked for last, not `getContentSize`: after `keepContentSize` the two differ on purpose.
    if (this.askedSize && next[0] === this.askedSize[0] && next[1] === this.askedSize[1]) {
      return;
    }
    this.askedSize = [next[0], next[1]];
    win.setResizable(true);
    win.setContentSize(next[0], next[1]);
    win.setResizable(false);
    this.keepContentSize(win, next[0], next[1]);
  }

  /**
   * Windows: a fixed-size window has a thinner frame than a resizable one, and switching `resizable` keeps the
   * outer size — the page comes out larger than asked (+8 × +25 at 100 % scale), a blank band around the call
   * window. `getContentSize` does not show it (it answers with the size asked for), so the page is asked for
   * the viewport it really has, and the window is set again by the difference.
   */
  private keepContentSize(win: BrowserWindow, width: number, height: number): void {
    const turn = ++this.sizeTurn;
    void (async () => {
      let setWidth = width;
      let setHeight = height;
      // A fractional display scale rounds each step, so the first correction may leave a few px: up to three passes.
      for (let pass = 0; pass < 3; pass++) {
        // The page learns its new viewport a moment after the window is resized.
        await new Promise(resolve => setTimeout(resolve, 60));
        // A later resize has its own correction.
        if (turn !== this.sizeTurn || win.isDestroyed() || win.isResizable()) {
          return;
        }
        const viewport: unknown = await win.webContents.executeJavaScript('[window.innerWidth, window.innerHeight]');
        if (turn !== this.sizeTurn || win.isDestroyed() || !Array.isArray(viewport)) {
          return;
        }
        const extraWidth = Number(viewport[0]) - width;
        const extraHeight = Number(viewport[1]) - height;
        if (!Number.isFinite(extraWidth) || !Number.isFinite(extraHeight) || (Math.abs(extraWidth) <= 1 && Math.abs(extraHeight) <= 1)) {
          return;
        }
        setWidth -= extraWidth;
        setHeight -= extraHeight;
        win.setContentSize(setWidth, setHeight);
      }
    })().catch(() => undefined);
  }

  /** A call rings: the window comes up above everything, the taskbar button / Dock icon asks for attention. */
  public raiseForIncoming(call?: IncomingCallInfo): void {
    const win = this.win;
    if (!win) {
      return;
    }
    win.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') {
      // Also over a full-screen app and on whatever desktop (Space) the user is.
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    this.notifyIncoming(call);
    if (win.isMinimized()) {
      win.restore();
    }
    // Shown without taking the keyboard from what the user is typing in; `focus` ends the attention state.
    win.showInactive();
    win.moveTop();
    if (process.platform === 'win32') {
      win.flashFrame(true);
    } else if (process.platform === 'darwin') {
      app.dock?.bounce('critical');
    }
  }

  public stopAttention(): void {
    const win = this.win;
    if (!win) {
      return;
    }
    if (win.isAlwaysOnTop()) {
      win.setAlwaysOnTop(false);
      if (process.platform === 'darwin') {
        win.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
      }
    }
    this.incomingNotification?.close();
    this.incomingNotification = null;
    if (process.platform === 'win32') {
      win.flashFrame(false);
    }
  }

  /**
   * A system notification next to the raised window: it stays in the notification centre when the
   * user is away, and a click on it shows the dialer. Silent — the page plays the ringtone.
   */
  private notifyIncoming(call?: IncomingCallInfo): void {
    if (this.incomingNotification || !Notification.isSupported()) {
      return;
    }
    const who = [call?.name, call?.number].filter(Boolean).join(' · ');
    const notification = new Notification({ title: 'Incoming call', body: who || 'ApexCRM Dialer', silent: true });
    notification.on('click', () => this.show());
    notification.on('close', () => {
      if (this.incomingNotification === notification) {
        this.incomingNotification = null;
      }
    });
    notification.show();
    this.incomingNotification = notification;
  }

  /** The computer woke up or the network changed. */
  public onPowerResume(): void {
    if (this.pageMode === 'offline') {
      this.loadDialer();
    } else if (this.pageMode === 'bridge') {
      this.win?.webContents.send(IPC.POWER_RESUME);
    }
    // legacy: the web's own `online` / `visibilitychange` hints re-register it.
  }

  // ── Loading ──

  private loadDialer(): void {
    const win = this.win;
    if (!win) {
      return;
    }
    this.clearReadyTimer();
    this.clearRetryTimer();
    this.pageMode = this.legacy ? 'legacy' : 'loading';
    if (this.legacy) {
      this.setWindowMode('full');
    }
    // A failed load is reported by `did-fail-load`; the rejected promise says the same.
    win.loadURL(`${portalOrigin()}${this.legacy ? LEGACY_PATH : DIALER_PATH}`).catch(() => undefined);
  }

  private onPageLoaded(): void {
    const origin = originOf(this.win?.webContents.getURL());
    if (origin !== portalOrigin()) {
      return; // the offline page
    }
    if (this.pageMode === 'legacy') {
      this.flushPending();
    } else if (this.pageMode === 'loading') {
      this.clearReadyTimer();
      this.readyTimer = setTimeout(() => this.enterLegacy(), BRIDGE_READY_TIMEOUT_MS);
    }
  }

  private enterLegacy(): void {
    this.readyTimer = null;
    if (this.pageMode !== 'loading') {
      return;
    }
    console.warn(`[dialer-window] no apexDesktop.ready() from ${portalOrigin()}${DIALER_PATH}: the web has no desktop support, showing the portal`);
    this.legacy = true;
    this.loadDialer();
  }

  private showOffline(): void {
    const win = this.win;
    if (!win) {
      return;
    }
    this.clearReadyTimer();
    this.clearRetryTimer();
    this.pageMode = 'offline';
    win.loadFile(assetPath('static', 'offline.html')).catch(() => undefined);
    this.retryTimer = setTimeout(() => this.loadDialer(), OFFLINE_RETRY_MS);
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  // ── Permissions ──

  /** Microphone, speaker choice and notifications — for the portal's origin only. */
  private configureSession(ses: Session): void {
    ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
      if (!isAllowedOrigin(originOf(details.requestingUrl)) || !ALLOWED_PERMISSIONS.has(permission)) {
        callback(false);
        return;
      }
      if (permission === 'media') {
        const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
        callback(!types.includes('video'));
        return;
      }
      callback(true);
    });
    ses.setPermissionCheckHandler(
      (_contents, permission, requestingOrigin) => isAllowedOrigin(originOf(requestingOrigin)) && ALLOWED_PERMISSIONS.has(permission)
    );
  }
}

function openExternal(url: string): void {
  if (originOf(url)) {
    void shell.openExternal(url);
  }
}
