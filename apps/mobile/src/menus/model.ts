/**
 * The long-press menus (ENG-490): the Desktop App's right-click menus for the same items, cut to
 * what a Linked Device may send (`DEVICE_COMMANDS`) and what means something on a phone.
 */
import {
  type ApprovalRequest,
  approveLabel,
  Command,
  type ConnectionState,
  ConstellationId,
  SessionId,
  SetConstellationStateAction,
} from "@polaris/protocol";
import type { Session } from "../home/feed/fold.ts";
import { awayLabel } from "../home/model/away.ts";
import type { ConstellationRow, SessionRow } from "../home/model/home.ts";
import { Match } from "effect";
import { answersInline, approvalDetail } from "../home/model/lines.ts";
import { type Reply, respondCommand } from "../home/model/respond.ts";
import type { ForkOffer } from "../runtime/deviceMay.ts";
import { offersAlwaysAllow } from "../thread/requests.ts";
import type { StopTarget } from "../thread/subagentStop.ts";
import type { ForkFrom } from "./fork.ts";

export type MenuAction =
  | { readonly kind: "open-session"; readonly hostId: string; readonly sessionId: string }
  | { readonly kind: "open-review"; readonly hostId: string; readonly sessionId: string }
  | {
      readonly kind: "open-constellation";
      readonly hostId: string;
      readonly constellationId: string;
    }
  | {
      readonly kind: "reply";
      readonly hostId: string;
      readonly approval: ApprovalRequest;
      readonly reply: Reply;
    }
  | { readonly kind: "copy"; readonly text: string }
  /** A Command for the Host; a refusal alerts with `failure` as its title. */
  | {
      readonly kind: "send";
      readonly hostId: string;
      readonly command: Command;
      readonly failure: string;
    }
  /** Ask for a new title, then send RenameSession. */
  | {
      readonly kind: "rename";
      readonly hostId: string;
      readonly sessionId: string;
      readonly title: string;
    }
  /** A constellation's lifecycle action, sent as `constellation.set_state`. */
  | {
      readonly kind: "set-state";
      readonly hostId: string;
      readonly constellationId: ConstellationId;
      readonly action: SetConstellationStateAction;
      readonly failure: string;
    }
  | { readonly kind: "retry-host"; readonly hostId: string }
  /** The New agent session sheet, opened on this Host. */
  | { readonly kind: "new-session"; readonly hostId: string }
  /** Comment on a message, in a shared session: the thread starts the Comment itself. */
  | { readonly kind: "comment" }
  /** Fork the session from a Turn, then open the fork. */
  | ({ readonly kind: "fork" } & ForkFrom)
  /** Stop one Subagent while its parent's Turn goes on. */
  | ({ readonly kind: "stop-subagent" } & StopTarget);

export interface MenuItem {
  /** Unique within its menu: what the native menu hands back when it is chosen. */
  readonly id: string;
  readonly title: string;
  /** Under the title; says why a disabled item is disabled. */
  readonly subtitle: string | null;
  readonly disabled: boolean;
  /** An SF Symbol drawn at the item's trailing edge, as MX-J draws Copy and Fork; null for none. */
  readonly symbol: string | null;
  readonly action: MenuAction;
}

/** Groups of items; the native menu draws a separator between groups. */
export type Menu = ReadonlyArray<ReadonlyArray<MenuItem>>;

const item = (id: string, title: string, action: MenuAction): MenuItem => ({
  id,
  title,
  subtitle: null,
  disabled: false,
  symbol: null,
  action,
});

/** Reviewer and walkthrough sessions, as the Desktop App's sidebar tells them apart. */
const isReviewSession = (session: Session) =>
  session.origin != null ||
  /[/\\]\.review[/\\]/u.test(session.cwd) ||
  session.title.startsWith("Reviewer · ") ||
  session.title.startsWith("Walkthrough · ");

/** The Desktop App's "Open in Review": the session has Turns of its own to review. */
export const reviewable = (session: Session) => session.turnCount > 0 && !isReviewSession(session);

const opens = (hostId: string, session: Session): ReadonlyArray<MenuItem> => [
  item("open-session", "Open agent session", {
    kind: "open-session",
    hostId,
    sessionId: session.id,
  }),
  ...(reviewable(session)
    ? [item("open-review", "Open review", { kind: "open-review", hostId, sessionId: session.id })]
    : []),
];

const copyId = (session: Session): MenuItem =>
  item("copy-id", "Copy agent session ID", { kind: "copy", text: session.id });

interface AnswerChoice {
  readonly id: string;
  readonly title: string;
  readonly reply: Reply;
}

const answersTo = (approval: ApprovalRequest): ReadonlyArray<AnswerChoice> => [
  { id: "approve", title: approveLabel(approval), reply: { kind: "approve" } },
  ...(offersAlwaysAllow(approval)
    ? [{ id: "always", title: "Always here", reply: { kind: "always" } } as const]
    : []),
  { id: "deny", title: "Deny", reply: { kind: "deny" } },
];

/**
 * A permission request's answers, as the Needs You card's menu offers them. A question is
 * answered in words, a secret and a command too long to show inline only in the agent session.
 */
const answers = (row: SessionRow): ReadonlyArray<MenuItem> => {
  const { approval } = row;

  if (approval === null || approval.kind === "question" || approval.kind === "secret") return [];

  if (!answersInline(approvalDetail(approval))) return [];

  return answersTo(approval).map(({ id, title, reply }) => ({
    ...item(id, title, { kind: "reply", hostId: row.hostId, approval, reply }),
    subtitle: row.stale ? awayLabel(row.connection, row.hostName) : null,
    disabled: row.stale,
  }));
};

/** Needs You with nothing pending: a Turn the Daemon's restart interrupted, waiting on Continue. */
const interrupted = (row: SessionRow) => row.session.state === "needs-you" && row.approval === null;

/** What brings a stopped Turn back: Retry a Failed one, Continue an Interrupted one, or nothing. */
const recovery = (row: SessionRow): readonly [string, string, Command] | null => {
  const sessionId = SessionId.make(row.session.id);

  if (row.session.state === "failed")
    return ["retry", "Retry", Command.cases.Retry.make({ sessionId })];

  return interrupted(row)
    ? ["continue", "Continue", Command.cases.Continue.make({ sessionId })]
    : null;
};

/** The Desktop App's Retry and Continue (ENG-494), disabled while the Host is away. */
const recovers = (row: SessionRow): ReadonlyArray<MenuItem> => {
  const offer = recovery(row);

  if (offer === null) return [];
  const [id, title, command] = offer;

  return [
    {
      ...item(id, title, {
        kind: "send",
        hostId: row.hostId,
        command,
        failure: `Couldn't ${title.toLowerCase()}`,
      }),
      subtitle: row.stale ? awayLabel(row.connection, row.hostName) : null,
      disabled: row.stale,
    },
  ];
};

/**
 * The Desktop App's Pin, Rename and Archive. A phone's Archive keeps the branch
 * (`DEVICE_COMMANDS`), so Unarchive always undoes it.
 */
const manages = (hostId: string, session: Session): ReadonlyArray<MenuItem> => {
  const pinned = session.pinnedAt != null;
  const archived = session.state === "archived";
  const sessionId = session.id;

  return [
    item("pin", pinned ? "Unpin" : "Pin to top", {
      kind: "send",
      hostId,
      command: Command.cases.PinSession.make({ sessionId, pinned: !pinned }),
      failure: pinned ? "Couldn't unpin" : "Couldn't pin",
    }),
    item("rename", "Rename…", { kind: "rename", hostId, sessionId, title: session.title }),
    item("archive", archived ? "Unarchive" : "Archive", {
      kind: "send",
      hostId,
      command: archived
        ? Command.cases.UnarchiveSession.make({ sessionId })
        : Command.cases.ArchiveSession.make({ sessionId, deleteMergedBranch: false }),
      failure: archived ? "Couldn't unarchive" : "Couldn't archive",
    }),
  ];
};

/** An agent session's row on Home or in the Review tab. */
export const sessionMenu = (row: SessionRow): Menu =>
  [
    opens(row.hostId, row.session),
    answers(row),
    recovers(row),
    manages(row.hostId, row.session),
    [copyId(row.session)],
  ].filter((group) => group.length > 0);

const A = SetConstellationStateAction.cases;

/** The lifecycle actions the Daemon takes in each state, as the Desktop App names them. */
const LIFECYCLE: Readonly<
  Record<
    ConstellationRow["constellation"]["state"],
    ReadonlyArray<readonly [string, string, SetConstellationStateAction]>
  >
> = {
  planning: [],
  running: [
    ["pause", "Pause", A.Pause.make({})],
    ["complete", "Complete", A.Complete.make({})],
  ],
  paused: [
    ["resume", "Resume", A.Resume.make({})],
    ["complete", "Complete", A.Complete.make({})],
  ],
  completed: [["archive", "Archive", A.Archive.make({})]],
  archived: [],
};

const lifecycle = (row: ConstellationRow): ReadonlyArray<MenuItem> =>
  LIFECYCLE[row.constellation.state].map(([id, title, action]) =>
    item(id, title, {
      kind: "set-state",
      hostId: row.hostId,
      constellationId: ConstellationId.make(row.constellation.id),
      action,
      failure: `Couldn't ${title.toLowerCase()}`,
    })
  );

/** A constellation's row: the constellation, then its lead's own items. */
export const constellationMenu = (row: ConstellationRow): Menu => {
  const open = item("open-constellation", "Open constellation", {
    kind: "open-constellation",
    hostId: row.hostId,
    constellationId: row.constellation.id,
  });

  const { lead } = row;

  const states = lifecycle(row);

  if (lead === null) return [[open], states].filter((group) => group.length > 0);

  return [
    [
      open,
      ...(reviewable(lead)
        ? [
            item("open-review", "Open review", {
              kind: "open-review",
              hostId: row.hostId,
              sessionId: lead.id,
            }),
          ]
        : []),
    ],
    states,
    [copyId(lead)],
  ].filter((group) => group.length > 0);
};

/** A Host's row: a new agent session there while it's connected, Retry now while it isn't. */
export const hostMenu = (host: {
  readonly hostId: string;
  readonly name: string;
  readonly state: ConnectionState;
}): Menu =>
  host.state === "connected"
    ? [
        [
          item("new-session", `New agent session on ${host.name}…`, {
            kind: "new-session",
            hostId: host.hostId,
          }),
        ],
      ]
    : [[item("retry", "Retry now", { kind: "retry-host", hostId: host.hostId })]];

/** The Daemon command an action sends, or null for one that stays on the phone. */
export const commandOf = (action: MenuAction): Command | null =>
  Match.value(action).pipe(
    Match.when({ kind: "reply" }, replyCommand),
    Match.when({ kind: "send" }, ({ command }) => command),
    Match.orElse(() => null)
  );

export const replyCommand = (action: Extract<MenuAction, { readonly kind: "reply" }>): Command =>
  respondCommand(action.approval, action.reply);

/** The alert's title when a reply the menu sent is refused. */
export const failureTitle = (reply: Reply): string =>
  reply.kind === "deny" ? "Couldn't deny" : "Couldn't approve";

/** A message in a shared session: Comment, in its own group. */
export const commentMenu: Menu = [
  [{ ...item("comment", "Comment", { kind: "comment" }), symbol: "text.bubble" }],
];

/** Fork from here; disabled, with why, where the Host refuses a Linked Device's fork. */
const forkItem = (from: ForkFrom, offer: ForkOffer): MenuItem => {
  const refused = offer === "desktop-only";

  return {
    ...item("fork", "Fork from here", { kind: "fork", ...from }),
    subtitle: refused ? "From the desktop app for now" : null,
    disabled: refused,
    symbol: "arrow.triangle.branch",
  };
};

/**
 * A finished Turn in the thread (MX-J): its receipt heads the menu, then Copy, and Fork where the
 * Host forks. A Teammate never gets Fork: the Host refuses it to every Share (`decideShareAccess`).
 */
export const turnMenu = (
  where: Omit<ForkFrom, "turnId"> & { readonly forks: ForkOffer },
  turn: { readonly turnId: string; readonly output: string },
  viewer: "owner" | "teammate" = "owner"
): Menu =>
  [
    [
      ...(turn.output === ""
        ? []
        : [{ ...item("copy", "Copy", { kind: "copy", text: turn.output }), symbol: "doc.on.doc" }]),
      ...(viewer === "teammate" || where.forks === "none"
        ? []
        : [
            forkItem(
              {
                hostId: where.hostId,
                sessionId: where.sessionId,
                harness: where.harness,
                turnId: turn.turnId,
              },
              where.forks
            ),
          ]),
    ],
  ].filter((group) => group.length > 0);
