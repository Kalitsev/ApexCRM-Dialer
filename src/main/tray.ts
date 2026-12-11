/**
 * The tray icon (Windows: next to the clock; macOS: the menu bar).
 * Click — show the dialer; right click — the menu. The app lives here while its window is hidden.
 */
import { app, Menu, nativeImage, Tray } from 'electron';

import { assetPath, portalOrigin } from './config';

export interface TrayDeps {
  showWindow(): void;
  reloadWindow(): void;
  isOpenAtLogin(): boolean;
  setOpenAtLogin(open: boolean): void;
  quit(): void;
}

const TOOLTIP = 'ApexCRM Dialer';

export class AppTray {
  private tray: Tray | null = null;
  private problem: string | null = null;

  constructor(private readonly deps: TrayDeps) {}

  public create(): void {
    // `tray.png` is 16 px, `tray@2x.png` next to it is picked up for HiDPI screens.
    const tray = new Tray(nativeImage.createFromPath(assetPath('assets', 'tray.png')));
    this.tray = tray;
    tray.setToolTip(TOOLTIP);
    tray.on('click', () => this.deps.showWindow());
    tray.on('right-click', () => tray.popUpContextMenu(this.buildMenu()));
  }

  /** Something the user should know (the local port is taken): shown in the tooltip and the menu. */
  public setProblem(problem: string | null): void {
    this.problem = problem;
    this.tray?.setToolTip(problem ? `${TOOLTIP} — ${problem}` : TOOLTIP);
  }

  private buildMenu(): Menu {
    return Menu.buildFromTemplate([
      { label: 'Open dialer', click: () => this.deps.showWindow() },
      ...(this.problem ? [{ label: this.problem, enabled: false }] : []),
      { type: 'separator' },
      {
        label: 'Start at login',
        type: 'checkbox',
        checked: this.deps.isOpenAtLogin(),
        // An unpackaged run would register the bare Electron binary.
        enabled: app.isPackaged,
        click: item => this.deps.setOpenAtLogin(item.checked),
      },
      { label: 'Reload', click: () => this.deps.reloadWindow() },
      { type: 'separator' },
      { label: `${portalOrigin().replace(/^https?:\/\//, '')} · v${app.getVersion()}`, enabled: false },
      { label: 'Quit', click: () => this.deps.quit() },
    ]);
  }
}
