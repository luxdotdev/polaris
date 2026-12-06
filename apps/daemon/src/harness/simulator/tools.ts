/**
 * The `polaris_simulator` tools: their names, descriptions and inputs, each calling one method
 * of the Agent Session's `SimulatorSession`.
 */
import { Result, Schema } from "effect";
import { decodeToolInput } from "../../mcp/inputIssues.ts";
import { failure, type SimulatorSession, type ToolResult } from "./session.ts";

/** The server's `instructions`: said once per session rather than in every description. */
export const SIMULATOR_INSTRUCTIONS =
  "Prefer the simulator_* tools over xcrun simctl, adb or agent-device for UI work on an iOS Simulator or Android Emulator, so the user can watch it in the session's Simulator tab; builds and installs may still use the CLIs. Open a device with simulator_open, read the screen with simulator_snapshot, act by its refs, and snapshot again after the screen changes.";

const Coordinate = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const Point = Schema.Tuple([Coordinate, Coordinate]).annotate({
  description: "[x, y] in points from the screen's top-left, as a snapshot's frames give them",
});

export interface SimulatorToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: false;
  readonly openWorldHint: boolean;
}

export interface SimulatorTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ReturnType<typeof Schema.toJsonSchemaDocument>["schema"];
  readonly annotations: SimulatorToolAnnotations;
  readonly call: (
    session: SimulatorSession,
    input: typeof Schema.Json.Type | undefined
  ) => Promise<ToolResult>;
}

/** An input without fields is `{}`: Effect writes such a struct as "not null", which Zod refuses. */
const jsonSchema = (schema: Schema.Top) => {
  const document = Schema.toJsonSchemaDocument(schema);

  return document.schema.type === undefined
    ? { type: "object" as const, properties: {} }
    : { ...document.schema, $defs: document.definitions };
};

/** How a tool touches the world: reads only, or reaches outside the device (a URL). */
interface Reach {
  readonly readOnly?: boolean;
  readonly openWorld?: boolean;
}

const define = <S extends Schema.Decoder<unknown>>(
  name: string,
  description: string,
  schema: S,
  call: (session: SimulatorSession, input: S["Type"]) => Promise<ToolResult>,
  reach: Reach = {}
): SimulatorTool => ({
  name,
  description,
  inputSchema: jsonSchema(schema),
  annotations: {
    readOnlyHint: reach.readOnly === true,
    destructiveHint: false,
    openWorldHint: reach.openWorld === true,
  },
  call: async (session, input) => {
    const decoded = decodeToolInput(name, schema, input ?? {});

    return Result.isSuccess(decoded)
      ? call(session, decoded.success)
      : failure(`${decoded.failure.message}\nFix: ${decoded.failure.fix}`);
  },
});

const Empty = Schema.Struct({});

const KEYS = ["home", "back", "return", "dismiss_keyboard"] as const;

const App = Schema.String.annotate({
  description: "A bundle id (com.apple.Preferences), an Android package name, or the app's name",
});

export const simulatorTools: ReadonlyArray<SimulatorTool> = [
  define(
    "simulator_list",
    `Lists this Host's iOS Simulators and Android Emulators: their ids, names, OS versions and whether they are running, or what the Host needs before a platform can run them.`,
    Empty,
    (session) => session.list(),
    { readOnly: true }
  ),
  define(
    "simulator_open",
    `Opens an iOS Simulator or Android Emulator for this session, booting it if needed, and shows it to the user in the session's Simulator tab; with \`app\`, also opens that app. Other simulator_* tools then act on it. Without an id it takes the device the session already shows, else the only booted one, else answers with the list to choose from. Prefer it to xcrun simctl, adb or agent-device for UI work, so the user can watch. The first iOS open on a Host builds a test runner, and booting an emulator takes a minute or two.`,
    Schema.Struct({
      id: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "A Simulator's UDID or an emulator's serial, from simulator_list; omit for the shown or only booted device",
        })
      ),
      app: Schema.optionalKey(App),
    }),
    (session, { id, app }) => session.open(id, app)
  ),
  define(
    "simulator_snapshot",
    `The accessibility tree of the open device's screen, with refs (@e12) for simulator_tap and simulator_type. Snapshot before acting, and again after the screen changes: refs go stale.`,
    Empty,
    (session) => session.snapshot(),
    { readOnly: true }
  ),
  define(
    "simulator_tap",
    `Taps an element by ref (@e12, copied exactly from a snapshot), a selector (label="Settings"), or x and y in points when nothing else names it. Waits for the screen to settle and answers with what changed.`,
    Schema.Struct({
      target: Schema.optionalKey(
        Schema.String.annotate({ description: 'A ref such as @e12, or a selector like label="OK"' })
      ),
      x: Schema.optionalKey(
        Coordinate.annotate({ description: "Points from the screen's left edge, with y" })
      ),
      y: Schema.optionalKey(
        Coordinate.annotate({ description: "Points from the screen's top edge, with x" })
      ),
    }),
    (session, { target, x, y }) => {
      if (target !== undefined) return session.tap([target]);

      if (x !== undefined && y !== undefined) return session.tap([String(x), String(y)]);

      return Promise.resolve(
        failure(
          "simulator_tap needs target, or both x and y.\nFix: pass a ref from simulator_snapshot as target, or x and y in points."
        )
      );
    }
  ),
  define(
    "simulator_press",
    `Presses a device key on the open device: home, back, the keyboard's return key, or dismiss_keyboard.`,
    Schema.Struct({ key: Schema.Literals(KEYS) }),
    (session, { key }) => session.press(key)
  ),
  define(
    "simulator_type",
    `Types text: with \`into\` (a ref or selector), replaces that field's value; without it, appends to the focused field.`,
    Schema.Struct({
      text: Schema.String.annotate({ description: "The text to type, as is" }),
      into: Schema.optionalKey(
        Schema.String.annotate({ description: "The field's ref or selector, to replace its value" })
      ),
    }),
    (session, { text, into }) => session.type(text, into)
  ),
  define(
    "simulator_swipe",
    `A quick swipe between two points, in points ([x, y]). For scrolling content prefer simulator_scroll.`,
    Schema.Struct({
      from: Point.annotate({ description: "Where the swipe starts: [x, y] in points" }),
      to: Point.annotate({ description: "Where it ends: [x, y] in points" }),
    }),
    (session, { from, to }) => session.swipe(from, to)
  ),
  define(
    "simulator_scroll",
    `Scrolls the content on screen: up, down, left, right, top or bottom.`,
    Schema.Struct({
      direction: Schema.Literals(["up", "down", "left", "right", "top", "bottom"]),
      amount: Schema.optionalKey(
        Schema.Finite.check(Schema.isBetween({ minimum: 0.05, maximum: 0.8 })).annotate({
          description:
            "How far, as a fraction of the screen from 0.05 to 0.8; agent-device's default when omitted",
        })
      ),
    }),
    (session, { direction, amount }) => session.scroll(direction, amount)
  ),
  define(
    "simulator_screenshot",
    `A screenshot of the open device, as an image. A snapshot is cheaper for finding what to tap.`,
    Empty,
    (session) => session.screenshot(),
    { readOnly: true }
  ),
  define(
    "simulator_launch",
    `Launches an installed app on the device this session already opened and brings it to the front. To pick or boot a device and open an app in one call, use simulator_open with app.`,
    Schema.Struct({ app: App }),
    (session, { app }) => session.launch(app)
  ),
  define(
    "simulator_openurl",
    `Opens a URL or deep link on the open device.`,
    Schema.Struct({
      url: Schema.String.annotate({
        description: "A web URL (https://…) or an app's deep link (myapp://path)",
      }),
    }),
    (session, { url }) => session.openUrl(url),
    { openWorld: true }
  ),
  define(
    "simulator_close",
    `Ends this session's control of the device and closes its app; the device keeps running.`,
    Empty,
    (session) => session.close()
  ),
];
