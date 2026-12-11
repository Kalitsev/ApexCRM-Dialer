/**
 * Preload of the dialer window: exposes `window.apexDesktop` to the ApexCRM page.
 *
 * Runs sandboxed — only `electron` can be required here, so the channel names are literals
 * (keep in sync with `IPC` in `src/shared/bridge.ts`). The main process checks the origin of
 * every message, so a page of another origin gets nothing from this object.
 */
import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';

import type { ApexDesktopBridge, DialerCommand, DialerStatus, IncomingCallInfo, WindowMode } from '../shared/bridge';

const VERSION_ARG = '--apex-desktop-version=';
const version = process.argv.find(arg => arg.startsWith(VERSION_ARG))?.slice(VERSION_ARG.length) ?? '0.0.0';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const bridge: ApexDesktopBridge = {
  version,
  platform: process.platform as ApexDesktopBridge['platform'],
  ready: () => ipcRenderer.send('apex:ready'),
  onCommand: (listener: (command: DialerCommand) => void) => subscribe<DialerCommand>('apex:command', listener),
  setStatus: (status: DialerStatus) => ipcRenderer.send('apex:status', status),
  setWindowMode: (mode: WindowMode) => ipcRenderer.send('apex:window-mode', mode),
  setContentSize: (size: { readonly width: number; readonly height: number }) => ipcRenderer.send('apex:content-size', size),
  notifyIncoming: (call: IncomingCallInfo) => ipcRenderer.send('apex:incoming', call),
  notifyCallEnded: () => ipcRenderer.send('apex:call-ended'),
  onPowerResume: (listener: () => void) => subscribe<void>('apex:power-resume', () => listener()),
  hideWindow: () => ipcRenderer.send('apex:hide'),
};

contextBridge.exposeInMainWorld('apexDesktop', bridge);
