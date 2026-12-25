import type { DesktopSnapshot, SessionId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { sessionTool, text } from "../tools/session.ts";
import { rejection, type BoundTool, type ConstellationCommands } from "../tools/shared.ts";
import type { HeldRefusal } from "../../constellation/sweeps/index.ts";
import type { InspectionError } from "./relay.ts";

export interface InspectionTools {
  readonly enabled: Effect.Effect<boolean>;
  readonly logs: (
    lines: number,
    stream: "stdout" | "stderr"
  ) => Effect.Effect<string, InspectionError>;
  readonly snapshot: (sessionId: SessionId) => Effect.Effect<DesktopSnapshot, InspectionError>;
  /** Why this session may not read `what` now: a pair of running paired Sweeps. Null when it may. */
  readonly held: (
    sessionId: SessionId,
    what: string,
    showsTurns?: boolean
  ) => Effect.Effect<HeldRefusal | null>;
}

const inspections = new WeakMap<ConstellationCommands, InspectionTools>();

export const attachInspectionTools = (commands: ConstellationCommands, tools: InspectionTools) => {
  inspections.set(commands, tools);
};

const off = () =>
  rejection(
    "E-DEVELOPER-MODE",
    "Developer Mode is off",
    "The user can turn on Developer Mode in Settings."
  );

/** Check again at invocation and after a pending read, including calls from a cached catalog. */
const read = (
  tools: InspectionTools,
  caller: SessionId,
  { what, showsTurns }: { readonly what: string; readonly showsTurns: boolean },
  effect: Effect.Effect<string, InspectionError>
) =>
  Effect.gen(function* () {
    if (!(yield* tools.enabled)) return yield* off();

    const held = yield* tools.held(caller, what, showsTurns);

    if (held !== null) return yield* rejection("E-SWEEP-INDEPENDENT", held.message, held.fix);

    const result = yield* effect.pipe(
      Effect.mapError((error) =>
        rejection("E-INSPECTION", error.message, error.fix ?? "Try again in a moment.")
      )
    );

    if (!(yield* tools.enabled)) return yield* off();

    return text([result]);
  });

/** The polaris MCP's text budget. */
export const VIEW_CAP = 16_000;

type DesktopWindow = DesktopSnapshot["windows"][number];

const windowHeader = (window: DesktopWindow) =>
  `Window "${window.title || "untitled"}"${window.focused ? " · focused" : ""} · ${window.bounds.width}×${window.bounds.height}`;

/**
 * Each window's header and its outline (role, label and visible text per control, indented by
 * depth), focused first. Windows past the cap are dropped whole and named; a lone window is cut by line.
 */
export const viewOutline = (snapshot: DesktopSnapshot) => {
  if (snapshot.windows.length === 0) return "No Desktop App windows are open.";

  const windows = [...snapshot.windows].sort((a, b) => Number(b.focused) - Number(a.focused));

  const blocks = windows.map((window) =>
    [windowHeader(window), window.view || "(nothing visible)"].join("\n")
  );

  const dropped = (from: number) =>
    from === windows.length
      ? ""
      : `\n… ${windows.length - from} more ${windows.length - from === 1 ? "window" : "windows"} not shown: ${windows
          .slice(from)
          .map((window) => `"${window.title || "untitled"}"`)
          .join(", ")}.`;

  let count = 0;
  let length = 0;

  while (
    count < windows.length &&
    length + blocks[count]!.length + 1 + dropped(count + 1).length <= VIEW_CAP
  )
    length += blocks[count++]!.length + 1;

  if (count > 0) return blocks.slice(0, count).join("\n") + dropped(count);

  // Even the focused window is over the cap: keep its first lines and say how many were cut.
  const lines = blocks[0]!.split("\n");
  const tail = (cut: number) => `\n… ${cut} more lines of this window not shown.${dropped(1)}`;
  let kept = lines.length;

  while (
    kept > 1 &&
    lines.slice(0, kept).join("\n").length + tail(lines.length - kept).length > VIEW_CAP
  )
    kept--;

  return (lines.slice(0, kept).join("\n") + tail(lines.length - kept)).slice(0, VIEW_CAP);
};

export const inspectionTools = async (
  commands: ConstellationCommands,
  caller: SessionId
): Promise<ReadonlyArray<BoundTool>> => {
  const tools = inspections.get(commands);

  if (tools === undefined || !(await Effect.runPromise(tools.enabled))) return [];

  return [
    sessionTool(
      "daemon_logs",
      "Read recent Daemon service log lines on this Host. Developer Mode only; stdout is the default. Self-Traces use the existing traces tool with scope self; Daemon Sources use data_sources/query.",
      Schema.Struct({
        lines: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
        stream: Schema.optionalKey(Schema.Literals(["stdout", "stderr"])),
      }),
      ({ lines, stream }) =>
        read(
          tools,
          caller,
          { what: "the Daemon's logs", showsTurns: false },
          tools.logs(lines ?? 50, stream ?? "stdout")
        )
    ),
    sessionTool(
      "desktop_view",
      "Read the connected Desktop App's current view as an outline: each window (focused first), then the role, label and visible text of each control, indented by depth. Excludes input values. Developer Mode only. With several Desktop Apps, reads the last connected one.",
      Schema.Record(Schema.String, Schema.Never),
      () =>
        read(
          tools,
          caller,
          { what: "the Desktop App's view", showsTurns: true },
          Effect.map(tools.snapshot(caller), viewOutline)
        )
    ),
  ].map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } }));
};
