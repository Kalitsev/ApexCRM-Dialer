/**
 * The contract between the Electron shell and the ApexCRM web app that runs inside its window.
 *
 * The preload script exposes `window.apexDesktop` (`ApexDesktopBridge`) to the page. The web app
 * copies this file's types (or a `.d.ts` made from it) — it is the only thing both repositories share.
 *
 * Types only: the sandboxed preload cannot `require` local modules, so nothing here may be
 * imported at runtime by `src/preload/preload.ts` (use `import type`).
 */

/** What the local server or a deep link asks the dialer to do. */
export type DialerCommand =
  | {
      readonly type: 'call-contact';
      readonly contactId: string;
      /** The number whose Call was pressed; digits only. */
      readonly phone?: string;
      /** From a Thread: `Call from` offers only the numbers of this Inbox. */
      readonly inboxId?: string;
      readonly threadId?: string;
    }
  | {
      readonly type: 'call-number';
      /** Digits only, 1–15. */
      readonly phone: string;
    }
  | { readonly type: 'show' };

/** What the page tells the shell about itself; answered by `GET /v1/status`. */
export interface DialerStatus {
  readonly authenticated: boolean;
  readonly userId: string | null;
  readonly inCall: boolean;
}

export interface IncomingCallInfo {
  readonly name?: string;
  readonly number?: string;
}

/**
 * `compact` — the call window alone: the app window is not resizable and follows `setContentSize`;
 * `full` — a regular app window (sign-in, or the whole portal while the web has no dialer route yet).
 */
export type WindowMode = 'compact' | 'full';

export interface ApexDesktopBridge {
  /** Version of the desktop app, e.g. `0.1.0`. */
  readonly version: string;
  readonly platform: 'darwin' | 'win32' | 'linux';

  /**
   * The page is ready to take commands. Call once the app has started (signed in or not);
   * commands received before it are kept and delivered right after.
   */
  ready(): void;
  /** Commands of the local server and deep links. Returns the unsubscribe function. */
  onCommand(listener: (command: DialerCommand) => void): () => void;

  setStatus(status: DialerStatus): void;
  setWindowMode(mode: WindowMode): void;
  /** Compact mode: the size of the call window in CSS pixels — the app window takes exactly it. */
  setContentSize(size: { readonly width: number; readonly height: number }): void;

  /** An incoming call rings: the shell shows the window above everything and draws attention. */
  notifyIncoming(call: IncomingCallInfo): void;
  /** No call rings or is in progress any more: the window stops staying on top. */
  notifyCallEnded(): void;

  /** The computer woke up or the network changed: re-register on the PBX now. Returns the unsubscribe function. */
  onPowerResume(listener: () => void): () => void;

  /** Minimise to the tray (the web's `Minimize`). */
  hideWindow(): void;
}

declare global {
  interface Window {
    apexDesktop?: ApexDesktopBridge;
  }
}

/** IPC channel names. Keep in sync with the literals in `src/preload/preload.ts`. */
export const IPC = {
  READY: 'apex:ready',
  COMMAND: 'apex:command',
  STATUS: 'apex:status',
  WINDOW_MODE: 'apex:window-mode',
  CONTENT_SIZE: 'apex:content-size',
  INCOMING: 'apex:incoming',
  CALL_ENDED: 'apex:call-ended',
  POWER_RESUME: 'apex:power-resume',
  HIDE: 'apex:hide',
} as const;
