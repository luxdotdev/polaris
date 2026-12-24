/**
 * What a session changed, for `session` (apps/gateway/README.md): its first Turn's
 * before-checkpoint to its last Turn's after-checkpoint (or the working tree while one runs),
 * the same `Turns` diff Review shows, as per-file counts and a unified diff cut to a budget.
 */
import type { AgentSession, DiffFile } from "@polaris/protocol";
import { Effect } from "effect";
import type { RemotePorts } from "./ports.ts";

export interface ChangedFile {
  readonly file: DiffFile;
  /** Its part of the unified diff, from its `diff --git` line. */
  readonly patch: string;
}

export type SessionChanges =
  | {
      readonly files: ReadonlyArray<ChangedFile>;
      /** Files that changed meanwhile in a shared checkout and aren't the session's (ADR 0153). */
      readonly others: number;
    }
  | { readonly unavailable: string };

/** Files the summary lists by name before it counts the rest. */
const SUMMARY_FILES = 40;

const decoder = new TextDecoder();

/** The session's changes since its first Turn began; `unavailable` says why there are none to read. */
export const sessionChanges = Effect.fnUntraced(function* (
  ports: RemotePorts,
  session: AgentSession
) {
  const ids = (yield* ports.store.readTurnIds([session.id])).get(session.id) ?? [];
  const first = ids[0];
  const last = ids.at(-1);

  if (first === undefined || last === undefined)
    return { unavailable: "none yet: it has no Turns." } satisfies SessionChanges;

  const run = { sessionId: session.id, firstTurnId: first, lastTurnId: last };

  const { attributedDiff } = yield* Effect.promise(() => import("../../git/attribution/index.ts"));

  return yield* attributedDiff(ports.store, session.cwd, run).pipe(
    Effect.map(({ diff, own }): SessionChanges => ({
      others: own?.others.length ?? 0,
      files: diff.index.map((file) => ({
        file,
        patch: decoder.decode(diff.bytes.subarray(file.offset, file.offset + file.length)),
      })),
    })),
    Effect.orElseSucceed((): SessionChanges => ({
      unavailable:
        "none to read: the session's checkout or its checkpoints are gone, or it isn't a git repository.",
    }))
  );
});

const fileLine = ({ file }: ChangedFile) => {
  const counts = file.binary ? "binary" : `+${file.additions} -${file.deletions}`;

  const status =
    file.oldPath !== null && file.oldPath !== file.path
      ? `, ${file.status} from ${file.oldPath}`
      : file.status === "modified"
        ? ""
        : `, ${file.status}`;

  return `- ${file.path} ${counts}${status}`;
};

/** The per-file list: path and +/- lines, then what the diff below holds. */
export const changesSummary = (changes: SessionChanges) => {
  if ("unavailable" in changes) return `Changes: ${changes.unavailable}`;
  const { files, others } = changes;

  const apart =
    others === 0
      ? []
      : [
          `Not this session's: ${others} other file${others === 1 ? "" : "s"} changed in the same checkout meanwhile.`,
        ];

  if (files.length === 0) return ["Changes: none since the session started.", ...apart].join("\n");
  const added = files.reduce((sum, { file }) => sum + file.additions, 0);
  const deleted = files.reduce((sum, { file }) => sum + file.deletions, 0);
  const more = files.length - SUMMARY_FILES;

  return [
    `Changes since the session started: ${files.length} file${files.length === 1 ? "" : "s"}, +${added} -${deleted}.`,
    ...files.slice(0, SUMMARY_FILES).map(fileLine),
    ...(more > 0 ? [`- … and ${more} more files`] : []),
    ...apart,
  ].join("\n");
};

/** `text` cut at a line boundary to `room` characters; `cut` counts the lines left out. */
const headLines = (text: string, room: number) => {
  if (text.length <= room) return { text, cut: 0 };
  const lines = text.split("\n");
  const kept: Array<string> = [];
  let used = 0;

  for (const line of lines) {
    if (used + line.length + 1 > room) break;
    kept.push(line);
    used += line.length + 1;
  }

  return { text: kept.join("\n"), cut: lines.length - kept.length };
};

const fence = (body: string) => `\`\`\`diff\n${body.trimEnd()}\n\`\`\``;

/** Room the fence and the cut notice take besides the patches. */
const DIFF_OVERHEAD = 800;

const fileHint = (sessionName: string, path: string) =>
  `session {session: "${sessionName}", file: "${path}"}`;

/**
 * The unified diff within `room` characters: whole files in order while they fit, then a
 * notice naming the files left out and the `file` call that reads one.
 */
export const changesDiff = (changes: SessionChanges, room: number, sessionName: string) => {
  if ("unavailable" in changes || changes.files.length === 0) return "";
  const patches = changes.files.filter(({ patch }) => patch.trim() !== "");
  const budget = room - DIFF_OVERHEAD;
  const shown: Array<string> = [];
  const left: Array<string> = [];
  let used = 0;

  for (const { file, patch } of patches) {
    if (used + patch.length <= budget) {
      shown.push(patch);
      used += patch.length;
    } else left.push(file.path);
  }

  if (left.length === 0) return `Diff:\n${fence(shown.join(""))}`;
  let partial = "";

  // Nothing whole fits: show the first file's head rather than no diff at all.
  if (shown.length === 0 && budget > 0) {
    const head = headLines(patches[0]!.patch, budget);

    if (head.text !== "") {
      shown.push(head.text);
      partial = ` ${patches[0]!.file.path} is cut after ${head.text.split("\n").length} lines.`;
    }
  }

  const named =
    left.slice(0, 5).join(", ") + (left.length > 5 ? `, and ${left.length - 5} more` : "");

  const notice = `Diff cut to fit: ${left.length} file${left.length === 1 ? "" : "s"} not shown whole (${named}).${partial} ${fileHint(sessionName, left[0]!)} shows one file's whole diff.`;

  return shown.length === 0 ? notice : `Diff:\n${fence(shown.join(""))}\n${notice}`;
};

/** Paths compared as the summary lists them, without a leading `./`. */
const normal = (path: string) => path.trim().replace(/^\.\//, "");

export type FileDiff =
  | { readonly text: string }
  | { readonly unknown: ReadonlyArray<string> }
  | { readonly unavailable: string };

/** One file's diff within `room` characters, for `session {file}`. */
export const oneFileDiff = (changes: SessionChanges, path: string, room: number): FileDiff => {
  if ("unavailable" in changes) return changes;
  const wanted = normal(path);

  const match = changes.files.find(({ file }) => file.path === wanted || file.oldPath === wanted);

  if (match === undefined) return { unknown: changes.files.map(({ file }) => file.path) };

  if (match.file.binary || match.patch.trim() === "")
    return {
      text: `${fileLine(match)}\nNo text diff: ${match.file.binary ? "a binary file" : "only its mode or name changed"}.`,
    };

  const head = headLines(match.patch, room - 300);

  const notice =
    head.cut === 0
      ? ""
      : `\n${head.cut} more lines of this file's diff are not shown: it is longer than one result. The user reads it whole in Polaris Review.`;

  return { text: `${fileLine(match)}\n${fence(head.text)}${notice}` };
};
