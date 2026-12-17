/** A WSL distro on this Windows machine, for "Add a host" (`src/main/machines/wsl.ts`). */
export interface WslDistroView {
  readonly name: string;
  readonly version: number;
  readonly state: "running" | "stopped" | "unknown";
  readonly isDefault: boolean;
  /** Why it can't be a Host (a WSL 1 distro); null when it can. */
  readonly unsupported: string | null;
}

export interface WslDistrosView {
  /** `unsupported`: not Windows; `not-installed`: no wsl.exe or the stub; `no-distros`: WSL without a distro. */
  readonly status: "distros" | "no-distros" | "not-installed" | "unsupported" | "failed";
  readonly distros: ReadonlyArray<WslDistroView>;
  /** wsl.exe's own line, for `not-installed` and `failed`. */
  readonly detail: string | null;
}
