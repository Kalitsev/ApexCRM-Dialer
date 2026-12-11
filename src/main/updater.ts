/**
 * Auto-update through `electron-updater`. Works once `electron-builder.yml` has a `publish`
 * block (the update feed) and the installers are signed; until then the check fails quietly.
 */
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function startUpdater(): void {
  if (!app.isPackaged) {
    return;
  }
  autoUpdater.on('error', error => console.warn('[updater]', error.message));
  const check = (): void => {
    // Downloads in the background and installs when the app quits.
    autoUpdater.checkForUpdatesAndNotify().catch(() => undefined);
  };
  check();
  setInterval(check, CHECK_INTERVAL_MS);
}
