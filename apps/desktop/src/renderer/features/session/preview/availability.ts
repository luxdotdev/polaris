import { HARNESS_CATALOGUE, type HarnessStatus } from "@polaris/protocol";

type Probe = readonly [status: HarnessStatus, version: string | null];

/**
 * What each scene's Host has: mostly ready; on "setup" a sign-in and not-installed ones;
 * on "none-ready" nothing ready (an outdated Claude Code, below the floor).
 */
const HOSTS: Readonly<Record<"default" | "setup" | "none-ready", Readonly<Record<string, Probe>>>> =
  {
    default: {
      claude: ["ready", "2.1.283"],
      codex: ["ready", "0.157.1"],
      opencode: ["ready", "1.18.33"],
      antigravity: ["outdated", "1.5.0"],
      copilot: ["not-installed", null],
    },
    setup: {
      claude: ["ready", "2.1.283"],
      codex: ["needs-sign-in", "0.157.1"],
      opencode: ["not-installed", null],
      antigravity: ["outdated", "1.5.0"],
      copilot: ["not-installed", null],
      muse: ["unsupported", null],
    },
    "none-ready": {
      claude: ["outdated", "2.0.9"],
      codex: ["not-installed", null],
      opencode: ["needs-sign-in", "1.18.33"],
      antigravity: ["not-installed", null],
      copilot: ["not-installed", null],
    },
  };

const hostFor = (scene: string) =>
  HOSTS[scene === "setup" || scene === "none-ready" ? scene : "default"];

const ALL_MODES = ["plan", "supervised", "auto-edits", "auto", "full-access"] as const;

/** As the Daemon reports them: Cursor CLI refuses supervised (ENG-1052), fx plan and auto-edits (ENG-1252). */
const REFUSING_MODES = new Map<string, ReadonlyArray<(typeof ALL_MODES)[number]>>([
  ["cursor", ["plan", "auto-edits", "auto", "full-access"]],
  ["fx", ["supervised", "auto", "full-access"]],
]);

/** The report `scene`'s Host gives. */
export const availability = (scene: string) => {
  const probes = hostFor(scene);
  const absent: Probe | null = scene === "none-ready" ? ["not-installed", null] : null;

  return {
    harnesses: HARNESS_CATALOGUE.map((entry) => {
      const [status, version] = probes[entry.kind] ?? absent ?? ["ready", entry.minVersion];

      return {
        harness: entry.kind,
        status,
        version,
        minVersion: entry.minVersion,
        signInKind: status === "ready" && entry.kind === "claude" ? "Claude Max" : null,
        detail: status === "unsupported" ? "Muse Code isn't supported on Windows hosts." : null,
        signInArgv:
          status === "not-installed" || status === "unsupported"
            ? null
            : [...entry.setup.signInCommand],
        permissionModes: REFUSING_MODES.get(entry.kind) ?? ALL_MODES,
      };
    }),
    checkedAt: "2026-09-30T00:00:00.000Z",
  };
};
