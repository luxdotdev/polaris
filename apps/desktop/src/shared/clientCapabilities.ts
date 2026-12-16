/**
 * What the running Client supports (ENG-1705): the Desktop App supports everything; the Web App
 * hides main-only surfaces (Browser, menus, file dialogs, SSH/machines, updates, Simulator,
 * computer use, prediction, GitHub/Keychain, accounts) and v1-excluded ones (Editor, terminals).
 */
export interface ClientCapabilities {
  /** May use Host RPCs reserved for the Desktop App, not Linked Devices. */
  readonly localHostRpcs: boolean;
  /** Embedded Agent Session Browser (Electron WebContentsView). */
  readonly browser: boolean;
  /** Native OS menus and window chrome (traffic lights, Windows app menu/caption buttons). */
  readonly nativeMenus: boolean;
  /** Native OS file picker (`dialog.pickFolder`) and Finder/Explorer reveal. */
  readonly fileDialogs: boolean;
  /** Local/SSH/WSL machine management, Daemon installs/upgrades and CLI command installation. */
  readonly machines: boolean;
  /** Desktop App self-updates (Stable/Nightly channel, download, restart). */
  readonly updates: boolean;
  /** Live iOS Simulator / Android Emulator view (requires main's hub/WebRTC tunnel). */
  readonly simulator: boolean;
  /** Host computer use cards, previews and app picker. */
  readonly computerUse: boolean;
  /** Edit Prediction / Tab completion (main-side model server & client endpoints). */
  readonly prediction: boolean;
  /** Main-process GitHub client, OAuth/keychain tokens and pull-request management. */
  readonly github: boolean;
  /** Desktop Accounts & Session Sharing managed in main's keychain. */
  readonly accounts: boolean;
  /** Code Editor mode, explorer, file finder and open-in-editor links (v1-excluded on Web App). */
  readonly editor: boolean;
  /** Embedded PTY terminal drawer and terminal hand-off (v1-excluded on Web App). */
  readonly terminal: boolean;
  /** This app's own Product telemetry (Reports, Installation IDs) kept in main. */
  readonly clientTelemetry: boolean;
  /** Visualization frames on main's own origin (ADR 0101); the Web App's CSP blocks `srcdoc` ones. */
  readonly visualizationFrames: boolean;
}

export type ClientCapability = keyof ClientCapabilities;

/** The Desktop App default: every capability is on. */
export const DESKTOP_CLIENT_CAPABILITIES: ClientCapabilities = {
  localHostRpcs: true,
  browser: true,
  nativeMenus: true,
  fileDialogs: true,
  machines: true,
  updates: true,
  simulator: true,
  computerUse: true,
  prediction: true,
  github: true,
  accounts: true,
  editor: true,
  terminal: true,
  clientTelemetry: true,
  visualizationFrames: true,
};

/** The Web App v1 capability set (ENG-1701, ENG-1705). */
export const WEB_CLIENT_CAPABILITIES: ClientCapabilities = {
  localHostRpcs: false,
  browser: false,
  nativeMenus: false,
  fileDialogs: false,
  machines: false,
  updates: false,
  simulator: false,
  computerUse: false,
  prediction: false,
  github: false,
  accounts: false,
  editor: false,
  terminal: false,
  clientTelemetry: false,
  visualizationFrames: false,
};

export const resolveClientCapabilities = (
  overrides?: Partial<ClientCapabilities>
): ClientCapabilities =>
  overrides === undefined
    ? DESKTOP_CLIENT_CAPABILITIES
    : { ...DESKTOP_CLIENT_CAPABILITIES, ...overrides };
