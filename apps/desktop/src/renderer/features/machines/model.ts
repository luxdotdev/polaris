/**
 * What each machine row says and offers, from its `MachineView`: the
 * Connection State line and the one inline card (Needs Attention reason,
 * install approval, progress, problem). Pure, so every reason is tested.
 * Copy follows DESIGN.md (Onboarding, Settings · Hosts; rule/glossary-lowercase).
 */
import type { MachineView } from "../../../shared/api.ts";
import { mismatchWords } from "../../shell/hostCopy.ts";
import { hostWhere } from "./wsl.ts";
import { clientCopy } from "../../../shared/clientCopy.ts";
import { isWindows } from "../../../shared/platform.ts";

/** What a card's buttons do; the view binds each to a request. */
export type CardAction =
  | "open-ssh"
  | "retry"
  | "check"
  | "start-daemon"
  | "copy-detail"
  | "approve"
  | "dismiss"
  /** Asks, in place, before taking over a sign-in task another Polaris home holds. */
  | "take-over";

export interface CardButton {
  readonly label: string;
  readonly action: CardAction;
}

export interface CardModel {
  /** The kicker: the reason code as the client reports it. */
  readonly reason: string;
  readonly title: string;
  readonly body: string;
  /** The command or stderr line, in a well. */
  readonly detail: string | null;
  /** The detail is raw evidence, not a step: it waits behind Details. */
  readonly folded?: boolean;
  /** At most one fix. A changed host key never gets one. */
  readonly fix: CardButton | null;
  readonly secondary: CardButton | null;
}

const card = (
  reason: string,
  title: string,
  body: string,
  detail: string | null,
  fix: CardButton | null = null,
  secondary: CardButton | null = null
): CardModel => ({ reason, title, body, detail, fix, secondary });

const RETRY: CardButton = { label: "Retry", action: "retry" };

const COPY: CardButton = { label: "Copy command", action: "copy-detail" };

/** Where Install puts the local Host's daemon, and when it starts. */
const localInstallCopy = () =>
  isWindows()
    ? "Install puts the daemon this app carries in %USERPROFILE%\\.polaris and starts it when you sign in to Windows."
    : "Install puts the daemon this app carries in ~/.polaris and starts it at login.";

/** A Windows daemon, named by its hello or, before one, by being this Windows PC's own. */
const windowsDaemon = (machine: MachineView) =>
  machine.status?.host?.platform.startsWith("windows") === true ||
  (machine.kind === "local" && isWindows());

/** What upgrading costs: Windows restarts the daemon (ADR 0060), elsewhere it hands off. */
const upgradeCopy = (machine: MachineView) =>
  windowsDaemon(machine)
    ? "The upgrade restarts the daemon: agent sessions recover, but its terminals end."
    : "The upgrade hands off in place; working agent sessions keep going.";

/** This Client's daemon, which a development build only connects to (ADR 0007). */
export const isLeftAlone = (machine: MachineView) =>
  machine.kind === "local" && machine.daemon?.managed === false;

const orNull = (text: string | undefined) => (text === undefined || text === "" ? null : text);

/** The card for a Connection State failure the user must see; null for none. */
const connectionCard = (machine: MachineView): CardModel | null => {
  const failure = machine.status?.failure;

  if (machine.status?.state !== "needs-attention" || failure === undefined || failure === null)
    return null;
  const { label } = machine;
  const alias = machine.alias ?? "localhost";
  const detail = orNull(failure.detail);

  switch (failure.reason) {
    case "host-key-unknown":
      return card(
        failure.reason,
        `${label}'s host key isn't trusted yet`,
        "Connect once in a terminal and accept the key. Polaris retries when you're back.",
        `ssh ${alias}`,
        { label: "Open in terminal", action: "open-ssh" },
        RETRY
      );
    case "host-key-changed":
      return card(
        failure.reason,
        `${label}'s host key changed`,
        "It no longer matches known_hosts. If you rebuilt the machine, remove the old key and retry. If you didn't, don't connect.",
        `ssh-keygen -R ${alias}`,
        null,
        { label: `Copy ssh-keygen -R ${alias}`, action: "copy-detail" }
      );
    case "auth-failed":
      return card(
        failure.reason,
        `${label} refused the key`,
        "Load an SSH key into ssh-agent, then retry. Interactive password and 2FA prompts aren't supported.",
        detail,
        RETRY,
        { label: "Open in terminal", action: "open-ssh" }
      );
    case "daemon-not-running":
      if (isLeftAlone(machine))
        return card(
          failure.reason,
          `The daemon on ${label} isn't running`,
          "This development build doesn't start it. Start it from the installed Polaris app, then retry.",
          detail,
          RETRY
        );

      return {
        ...card(
          failure.reason,
          `The daemon on ${label} isn't running`,
          "Its agent sessions are kept and resume once it starts.",
          detail,
          { label: "Start daemon", action: "start-daemon" },
          RETRY
        ),
        // A remote Host's detail is the bridge's raw line; this Mac's is its log tail, kept open.
        folded: machine.kind !== "local",
      };
    case "daemon-untrusted":
      return card(
        failure.reason,
        `Another account holds the daemon's pipe on ${label}`,
        `Polaris won't talk to a daemon it can't prove is yours. Restart ${label} to free the pipe, then retry.`,
        detail,
        RETRY
      );
    case "protocol-mismatch":
      return failure.older === "client"
        ? card(
            failure.reason,
            mismatchWords(label, failure.older),
            `Update Polaris on ${clientCopy().machine} to connect; agent sessions on ${label} keep going.`,
            detail,
            RETRY
          )
        : isLeftAlone(machine)
          ? card(
              failure.reason,
              mismatchWords(label, failure.older),
              "This development build doesn't upgrade it. Upgrade it from the installed Polaris app, then retry.",
              detail,
              RETRY
            )
          : card(
              failure.reason,
              mismatchWords(label, failure.older),
              upgradeCopy(machine),
              detail,
              {
                label: "Upgrade",
                action: "check",
              }
            );
    case "polaris-not-installed":
      return card(
        failure.reason,
        `Polaris isn't installed on ${label}`,
        machine.kind === "local"
          ? localInstallCopy()
          : "The daemon runs there once you approve the install.",
        detail,
        { label: "Install", action: "check" }
      );
    case "ssh-config-error":
      return card(
        failure.reason,
        `ssh refused its config for ${alias}`,
        "Fix what ssh names below, in ~/.ssh, then retry.",
        detail,
        RETRY
      );
    case "wsl-missing":
      return card(
        failure.reason,
        "WSL didn't start on this PC",
        "wsl.exe is missing or disabled. Polaris stopped before sending anything. Install WSL again, then retry; the distro and its workspaces are kept.",
        "wsl --install --no-distribution",
        COPY,
        RETRY
      );
    case "wsl-distro-missing":
      return card(
        failure.reason,
        `WSL no longer lists a distro called ${alias}`,
        "If you renamed or unregistered it, its workspaces went with it; add the new distro as a host, or remove this one.",
        detail,
        RETRY
      );
    default:
      return card(
        failure.reason,
        `Polaris can't reach ${label}`,
        "Retry once it's fixed.",
        detail,
        RETRY
      );
  }
};

const sizeLabel = (bytes: number | null) => {
  if (bytes === null) return "";

  return bytes < 100_000
    ? ` · ${Math.ceil(bytes / 1000)} KB`
    : ` · ${(bytes / 1_000_000).toFixed(1)} MB`;
};

type Problem = NonNullable<NonNullable<MachineView["install"]>["problem"]>;

type TaskConflict = NonNullable<Problem["conflict"]>;

/** A Windows sign-in task another Polaris home (or another program) holds: who, and the way out. */
const taskConflictCard = (label: string, { task, otherHome }: TaskConflict): CardModel =>
  card(
    "task-conflict",
    otherHome === null
      ? `Another program's task has the daemon's name on ${label}`
      : `Another Polaris home holds the sign-in task on ${label}`,
    otherHome === null
      ? "Task Scheduler already has a task by that name, and it isn't Polaris'. It was left alone, so this daemon can't start at sign-in."
      : "That task starts the daemon in the other home when you sign in to Windows. It was left alone, so this daemon can't start there.",
    otherHome === null ? task : `${task}\nruns ${otherHome}`,
    { label: "Take over sign-in task", action: "take-over" },
    { label: "Check again", action: "check" }
  );

/** What the in-place confirmation says before a take-over: the consequence, plainly. */
export interface TakeOverConfirmation {
  readonly title: string;
  readonly body: string;
  readonly confirm: string;
}

export const takeOverConfirmation = (machine: MachineView): TakeOverConfirmation | null => {
  const conflict = machine.install?.problem?.conflict;

  if (machine.install?.step !== "blocked" || conflict === undefined) return null;
  const { otherHome, task } = conflict;
  const confirm = "Take over sign-in task";

  if (otherHome === null)
    return {
      title: `Replace ${task} on ${machine.label}`,
      body: "Task Scheduler's task stops running what it runs now and starts this daemon at sign-in instead.",
      confirm,
    };

  return {
    title: `Take the sign-in task over from ${otherHome}`,
    body: `If that home's daemon is running under the task, it stops now: its terminals end, and its agent sessions resume when it next starts. From then on the task starts this daemon at sign-in; ${otherHome} stays installed but no longer starts on its own.`,
    confirm,
  };
};

const problemCard = (label: string, problem: Problem): CardModel => {
  if (problem.kind === "task-conflict" && problem.conflict !== undefined)
    return taskConflictCard(label, problem.conflict);

  if (problem.kind === "host-setup") {
    return card(
      "host-setup",
      `${label} needs setup first`,
      `${problem.message} An administrator can install them; then retry.`,
      problem.command,
      { label: "Retry", action: "check" },
      COPY
    );
  }

  if (problem.kind === "ssh") {
    return card(
      "ssh",
      `Polaris couldn't reach ${label} over SSH`,
      "Check that ssh reaches it from a terminal, then retry.",
      problem.message,
      { label: "Retry", action: "check" }
    );
  }

  if (problem.kind === "failed") {
    return card(
      "install-failed",
      `Installing on ${label} didn't finish`,
      "Try again, or check the host.",
      problem.message,
      { label: "Try again", action: "check" }
    );
  }

  return card(problem.kind, `Polaris can't run on ${label}`, problem.message, null);
};

/** The install flow's card: approval, progress, a problem, or a note an admin must act on. */
export const installCard = (machine: MachineView): CardModel | null => {
  const install = machine.install;

  if (install === null) return null;
  const { label } = machine;

  switch (install.step) {
    case "checking":
    case "installing":
      return card(
        install.step === "checking" ? "checking" : "installing",
        install.step === "checking" ? `Checking ${label}` : `Installing on ${label}`,
        install.activity ?? "Working over SSH.",
        null
      );
    case "dismissed":
      return card("not-installed", `Polaris isn't installed on ${label}`, "Not installed.", null, {
        label: "Install",
        action: "check",
      });
    case "blocked":
      return install.problem === null ? null : problemCard(label, install.problem);
    case "ready": {
      const admin = install.outcome?.adminCommand ?? null;

      return admin === null
        ? null
        : card(
            "linger",
            `The daemon on ${label} stops when you log out`,
            "Keeping it running needs an administrator. Ask one to run this once.",
            admin,
            null,
            COPY
          );
    }

    default:
      return null;
  }
};

/** The one card a row shows expanded: the install flow first, then the connection. */
export const attentionCard = (machine: MachineView): CardModel | null => {
  const step = machine.install?.step;

  if (step === "approval") return null;
  const install = installCard(machine);

  // ssh's own failure is better told by the Connection State's reason, when there is one.
  const sshFailed = machine.install?.problem?.kind === "ssh";

  if (install !== null && step !== "ready" && !sshFailed) return install;

  return connectionCard(machine) ?? install;
};

/** Whether the row starts expanded: something needs the user. */
export const needsUser = (machine: MachineView): boolean =>
  machine.install?.step === "approval" || attentionCard(machine) !== null;

/** "12s", "4m 05s", "1h 02m": tabular, for Reconnecting's elapsed time. */
export const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));

  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;

  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
};

export interface ConnectionLine {
  readonly state: "connected" | "reconnecting" | "needs-attention" | "offline" | "off";
  readonly label: string;
  /** Trailing caption: "local", "4 ms", "for 40s", "last seen 3d ago". */
  readonly caption: string | null;
  /** Offline offers "Retry" after its caption (Paper S4). */
  readonly retry: boolean;
}

/** "just now", "12m ago", "3h ago", "3d ago". */
export const ago = (ms: number): string => {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);

  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
};

/** "local", or the latency measured when the connection opened (DESIGN.md, Settings · Hosts). */
const connectedCaption = (alias: string | null, latencyMs: number | null) => {
  if (alias === null) return "local";

  if (latencyMs === null) return null;

  return latencyMs < 1 ? "<1 ms" : `${latencyMs} ms`;
};

/** The Connection column: state word and its caption at `now`. */
export const connectionLine = (machine: MachineView, now: number): ConnectionLine => {
  const status = machine.status;

  if (status === null)
    return { state: "off", label: "Off", caption: `on ${clientCopy().machine}`, retry: false };

  switch (status.state) {
    case "connected":
      return {
        state: "connected",
        label: "Connected",
        caption: connectedCaption(machine.alias, status.latencyMs),
        retry: false,
      };
    case "reconnecting":
      return {
        state: "reconnecting",
        label: "Reconnecting",
        caption: `for ${elapsed(now - status.since)}`,
        retry: false,
      };
    case "offline":
      return {
        state: "offline",
        label: "Offline",
        caption:
          status.lastSeenAt === null
            ? "not reached yet"
            : `last seen ${ago(now - status.lastSeenAt)}`,
        retry: true,
      };
    default:
      return { state: "needs-attention", label: "Needs attention", caption: null, retry: false };
  }
};

/** "ssh studio · 3 workspaces", "wsl Ubuntu · 1 workspace", or "This Mac · 2 workspaces". */
export const hostCaption = (machine: MachineView, workspaces: number | null): string => {
  const where = hostWhere(machine);

  return workspaces === null ? where : `${where} · ${workspacesText(workspaces)}`;
};

export const workspacesText = (n: number): string => `${n} ${n === 1 ? "workspace" : "workspaces"}`;

/** A just-finished upgrade or install, for the row's note. */
export const outcomeNote = (machine: MachineView): string | null => {
  const outcome = machine.install?.outcome;

  if (outcome === null || outcome === undefined) return null;

  if (outcome.kind === "upgraded")
    return `Daemon upgraded ${outcome.from ?? "?"} → ${outcome.version}`;

  if (outcome.kind === "installed") return `Daemon ${outcome.version} installed`;

  return null;
};

/** Where the offered build comes from, under its approval; null with nothing offered. */
export const offerSource = (machine: MachineView): string | null => {
  const here = clientCopy().machine;

  switch (machine.install?.offer?.delivery) {
    case undefined:
      return null;
    case "Upload":
      return `Copied from ${here}, nothing downloaded.`;
    case "HostFetch":
      return `Downloaded on ${machine.label} from the Polaris release.`;
    case "ClientFetch":
      return `Downloaded to ${here} from the Polaris release, then copied to ${machine.label}.`;
  }
};

export const offerFacts = (machine: MachineView) => {
  const offer = machine.install?.offer;

  if (offer === null || offer === undefined) return null;
  const sha = offer.sha256.match(/.{1,8}/g) ?? [offer.sha256];

  return [
    { label: "Platform", value: offer.platform },
    { label: "Version", value: `polaris ${offer.version}${sizeLabel(offer.sizeBytes)}` },
    {
      label: "SHA-256",
      value: [sha.slice(0, 4).join(" "), sha.slice(4).join(" ")].filter((l) => l !== "").join("\n"),
    },
    { label: "Installs to", value: `~/.polaris on ${machine.alias ?? machine.label}` },
  ];
};
