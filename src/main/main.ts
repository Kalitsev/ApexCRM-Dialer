/**
 * ApexCRM Dialer — entry point of the main process.
 *
 * One instance, living in the tray: the dialer window (the web app's call window), the local
 * HTTP server the web sends call commands to, and the `apexcrm-dialer://` deep link as its fallback.
 */
import { app, dialog, ipcMain, IpcMainEvent, powerMonitor, powerSaveBlocker, systemPreferences } from 'electron';
import * as path from 'node:path';

import { DialerStatus, IncomingCallInfo, IPC, WindowMode } from '../shared/bridge';
import { APP_ID, HIDDEN_ARG, isAllowedOrigin, LOCAL_API_PORT, PROTOCOL, readSettings, writeSettings } from './config';
import { findDeepLink, parseDeepLink } from './deep-link';
import { DialerWindow } from './dialer-window';
import { startLocalApi } from './local-api';
import { AppTray } from './tray';
import { startUpdater } from './updater';

// The ringtone must sound with the window hidden and never clicked: no user gesture needed for audio.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const dialer = new DialerWindow(app.getVersion());
/** A deep link that arrived before the window existed (macOS `open-url` can fire before `ready`). */
let earlyDeepLink: string | undefined;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  registerProtocol();

  // Windows: a deep link or a second launch starts another process — it hands its arguments over and quits.
  app.on('second-instance', (_event, argv) => handleDeepLink(findDeepLink(argv)));
  // macOS: deep links arrive here.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });
  // Closing the window hides it; the app stays in the tray.
  app.on('window-all-closed', () => undefined);
  app.on('before-quit', () => dialer.setQuitting());
  app.on('activate', () => dialer.show());

  void app.whenReady().then(start);
}

function start(): void {
  // Windows shows notifications only for an app with this id (the same as `appId` of the installer).
  app.setAppUserModelId(APP_ID);
  // The app is never suspended while it sits in the tray: the hidden page must keep its PBX registration.
  powerSaveBlocker.start('prevent-app-suspension');

  dialer.create();

  const tray = new AppTray({
    showWindow: () => dialer.show(),
    reloadWindow: () => dialer.reload(),
    isOpenAtLogin: () => readSettings().openAtLogin !== false,
    setOpenAtLogin: open => {
      writeSettings({ openAtLogin: open });
      applyLoginItem();
    },
    quit: () => app.quit(),
  });
  tray.create();

  startLocalApi({
    version: app.getVersion(),
    isAllowedOrigin,
    dispatch: command => dialer.dispatch(command),
    getStatus: () => dialer.getStatus(),
    isBridgeReady: () => dialer.isBridgeReady(),
    onError: error => {
      const message =
        error.code === 'EADDRINUSE'
          ? `Port ${LOCAL_API_PORT} is used by another program. Calls from the browser won’t open the dialer until it is free.`
          : `The local server failed: ${error.message}`;
      console.error('[local-api]', error);
      tray.setProblem(error.code === 'EADDRINUSE' ? `port ${LOCAL_API_PORT} is busy` : 'local server failed');
      dialog.showErrorBox('ApexCRM Dialer', message);
    },
  });

  registerBridge();

  powerMonitor.on('resume', () => dialer.onPowerResume());
  powerMonitor.on('unlock-screen', () => dialer.onPowerResume());

  applyLoginItem();
  if (process.platform === 'darwin') {
    // The system prompt for the microphone comes at the first start, not in the middle of the first call.
    void systemPreferences.askForMediaAccess('microphone');
  }
  startUpdater();

  const deepLink = earlyDeepLink ?? findDeepLink(process.argv);
  earlyDeepLink = undefined;
  if (deepLink) {
    handleDeepLink(deepLink);
  } else if (!startedHidden()) {
    dialer.show();
  }
}

/** Messages of the page through the preload bridge; anything not from the portal's page is dropped. */
function registerBridge(): void {
  const on = <T>(channel: string, listener: (payload: T) => void): void => {
    ipcMain.on(channel, (event: IpcMainEvent, payload: T) => {
      if (dialer.isTrustedSender(event)) {
        listener(payload);
      }
    });
  };

  on<void>(IPC.READY, () => dialer.onBridgeReady());
  on<DialerStatus>(IPC.STATUS, status => {
    if (status && typeof status === 'object') {
      dialer.setStatus({
        authenticated: status.authenticated === true,
        userId: typeof status.userId === 'string' ? status.userId : null,
        inCall: status.inCall === true,
      });
    }
  });
  on<WindowMode>(IPC.WINDOW_MODE, mode => {
    if (mode === 'compact' || mode === 'full') {
      dialer.setWindowMode(mode);
    }
  });
  on<{ width: number; height: number }>(IPC.CONTENT_SIZE, size => {
    if (size && Number.isFinite(size.width) && Number.isFinite(size.height)) {
      dialer.setContentSize(size.width, size.height);
    }
  });
  on<IncomingCallInfo>(IPC.INCOMING, call => {
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : undefined);
    dialer.raiseForIncoming({ name: text(call?.name), number: text(call?.number) });
  });
  on<void>(IPC.CALL_ENDED, () => dialer.stopAttention());
  on<void>(IPC.HIDE, () => dialer.hide());
}

function handleDeepLink(link: string | undefined): void {
  if (!app.isReady()) {
    earlyDeepLink = link ?? earlyDeepLink;
    return;
  }
  const command = link ? parseDeepLink(link) : null;
  // A second launch without a link (the user started the app again) just shows the window.
  dialer.dispatch(command ?? { type: 'show' });
}

function registerProtocol(): void {
  if (process.defaultApp) {
    // `electron .` in development: the handler must start Electron with this project's path.
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}

/** Starts with the system unless the user turned it off in the tray menu. Packaged builds only. */
function applyLoginItem(): void {
  if (!app.isPackaged) {
    return;
  }
  app.setLoginItemSettings({ openAtLogin: readSettings().openAtLogin !== false, args: [HIDDEN_ARG] });
}

/** Started by the system at login: stay in the tray, no window. */
function startedHidden(): boolean {
  return process.argv.includes(HIDDEN_ARG) || app.getLoginItemSettings().wasOpenedAtLogin === true;
}
