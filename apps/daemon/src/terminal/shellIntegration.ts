import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { hostSettings } from "../settings/index.ts";
import { integrationScripts, SHELL_NONCE_ENV } from "./integrationScripts.ts";

const SETTING = "terminal.shellIntegration";

type Env = Readonly<Record<string, string | undefined>>;

interface ShellLaunch {
  readonly command: Array<string>;
  readonly env: Env;
  readonly shellIntegrationNonce?: string;
  readonly fishNonceFile?: string;
}

/** Only the Daemon's implicit login shell may get an integration wrapper. */
export const shellLaunch = (
  launch: ShellLaunch,
  implicit: boolean,
  integrationDir: string | null,
  enabled: () => boolean
): ShellLaunch => {
  if (!implicit || integrationDir === null) return launch;
  const [program = ""] = launch.command;
  const shell = basename(program);

  if (shell !== "zsh" && shell !== "bash" && shell !== "fish") return launch;

  if (!enabled()) return launch;

  const shellIntegrationNonce = randomBytes(16).toString("hex");
  const env = { ...launch.env, [SHELL_NONCE_ENV]: shellIntegrationNonce };

  switch (shell) {
    case "zsh":
      return {
        command: launch.command,
        shellIntegrationNonce,
        env: { ...env, POLARIS_ZSH_ZDOTDIR: launch.env.ZDOTDIR, ZDOTDIR: integrationDir },
      };
    case "bash":
      return {
        command: [program, "--noprofile", "-il"],
        shellIntegrationNonce,
        env: {
          ...env,
          POLARIS_BASH_INIT: join(integrationDir, "bash-rc"),
          POLARIS_BASH_PROMPT_COMMAND: launch.env.PROMPT_COMMAND,
          POLARIS_BASH_HISTFILE: launch.env.HISTFILE,
          PROMPT_COMMAND: 'builtin source "$POLARIS_BASH_INIT"',
          HISTFILE: "",
        },
      };
    case "fish": {
      const fishNonceFile = join(integrationDir, `nonce-${randomUUID()}`);

      try {
        writeFileSync(fishNonceFile, `${shellIntegrationNonce}\n`, { flag: "wx", mode: 0o600 });
      } catch {
        return launch;
      }

      return {
        command: [
          program,
          "-l",
          "--features=no-mark-prompt",
          "--init-command",
          'source "$POLARIS_FISH_INIT"; set -e POLARIS_FISH_INIT',
        ],
        shellIntegrationNonce,
        fishNonceFile,
        env: {
          ...launch.env,
          [SHELL_NONCE_ENV]: undefined,
          POLARIS_FISH_INIT: join(integrationDir, "fish-init"),
          POLARIS_FISH_NONCE_FILE: fishNonceFile,
        },
      };
    }

    default:
      return launch;
  }
};

export const removeFishNonceFile = (path: string | undefined) => {
  if (path === undefined) return;

  try {
    rmSync(path, { force: true });
  } catch {
    // Fish usually removes this file itself before displaying its first prompt.
  }
};

/** Every directory above the scripts must prevent replacement by another user. */
const trustedAncestors = (root: string, uid: number): boolean => {
  for (let path = root; ; path = dirname(path)) {
    const info = lstatSync(path);

    if (!info.isDirectory() || (info.uid !== uid && info.uid !== 0)) return false;

    if ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0) return false;

    if (path === dirname(path)) return true;
  }
};

const writeScript = (file: string, contents: string) => {
  const temp = `${file}.${randomUUID()}.part`;
  writeFileSync(temp, contents, { flag: "wx", mode: 0o600 });

  try {
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
};

/** Content-addressed so a shell starting during an execve upgrade keeps its startup files. */
export const prepareShellIntegration = (stateDir: string | null): string | null => {
  const uid = process.getuid?.();

  if (stateDir === null || uid === undefined) return null;

  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const root = realpathSync(stateDir);

    if (!trustedAncestors(root, uid)) return null;
    const version = createHash("sha256").update(JSON.stringify(integrationScripts)).digest("hex");
    const dir = join(root, `shell-integration-${version}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const info = lstatSync(dir);

    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) return null;

    for (const [name, contents] of Object.entries(integrationScripts))
      writeScript(join(dir, name), contents);

    return dir;
  } catch {
    // Unwritable or unsafe state must not stop a shell from opening normally.
    return null;
  }
};

/** True when an earlier Daemon version left a folder beside `current`. */
export const hasStaleIntegration = (current: string | null): boolean => {
  if (current === null) return false;

  try {
    return readdirSync(dirname(current)).some(
      (name) => name.startsWith("shell-integration-") && name !== basename(current)
    );
  } catch {
    return false;
  }
};

export const shellIntegrationEnabled = (stateDir: string): boolean => {
  try {
    return hostSettings(join(stateDir, "host-settings.json")).get(SETTING).value === true;
  } catch {
    return false;
  }
};
