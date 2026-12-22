/** Computer use on the wire: what survives JSON, what older logs still decode as, and the caps. */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { CapabilityList } from "./capabilities.ts";
import {
  APP_ICON_MAX_BYTES,
  AppIcon,
  AppId,
  AppRef,
  AppWindow,
  ComputerUseCall,
  ComputerUseSetup,
  ComputerUseState,
  ComputerUseStatus,
  DesktopApp,
  PREVIEW_MAX_EDGE_PX,
  PREVIEW_MAX_FRAME_BYTES,
  previewEdge,
  PreviewFrame,
} from "./computerUse.ts";
import { decideDeviceAccess } from "./deviceGrants.ts";
import { TurnItem } from "./domain.ts";
import { DomainEvent } from "./events.ts";
import { Pairing } from "./extensions.ts";
import { decideAccess } from "./grants.ts";
import { BlobId, PairingId } from "./ids.ts";
import { DaemonRpcs } from "./rpc.ts";

type Codec = Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never };

/** `value` as it comes back from JSON text on the wire. */
const overJson = <S extends Codec>(schema: S, value: S["Type"]): S["Type"] => {
  const codec = Schema.toCodecJson(schema);

  return Schema.decodeUnknownSync(Schema.fromJsonString(codec))(
    JSON.stringify(Schema.encodeSync(codec)(value))
  );
};

const decodeEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.toCodecJson(DomainEvent))
);

/** A real 1×1 PNG. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const at = "2026-11-09T12:00:00.000Z";

const figma = new DesktopApp({ id: AppId.make("com.figma.Desktop"), name: "Figma", icon: PNG });

const figmaRef = new AppRef({ id: figma.id, name: figma.name });

const frame = new PreviewFrame({
  blobId: BlobId.make("d1-frame"),
  bytes: 48_213,
  width: 1280,
  height: 800,
  capturedAt: at,
  app: figmaRef,
  window: new AppWindow({ id: "4312", title: "Untitled" }),
});

describe("computer use on the wire", () => {
  test("an approval logged before computer use decodes with no app", () => {
    const legacy =
      '{"_tag":"ApprovalRequested","request":{"id":"r","sessionId":"s","turnId":"t",' +
      '"kind":"command","title":"ls","detail":null,"options":[],"openedAt":"2026-01-01T00:00:00Z"}}';

    const event = decodeEvent(legacy);

    expect(DomainEvent.guards.ApprovalRequested(event) && "app" in event.request).toBe(false);
  });

  test("a Tool Call logged before computer use decodes with it null; a linked one survives", () => {
    const legacy =
      '{"_tag":"TurnItemCompleted","sessionId":"s","turnId":"t","item":{"_tag":"ToolCall",' +
      '"id":"c","name":"click","input":{},"output":null,"status":"completed"}}';

    expect(decodeEvent(legacy)).toMatchObject({ item: { computerUse: null } });

    const linked = TurnItem.cases.ToolCall.make({
      id: "c",
      name: "click",
      kind: "mcp",
      mcp: { server: "polaris_desktop", tool: "click" },
      computerUse: new ComputerUseCall({
        app: figmaRef,
        window: new AppWindow({ id: "4312", title: null }),
        headed: true,
      }),
      input: { ref: "@e4" },
      output: null,
      status: "running",
    });

    expect(overJson(TurnItem, linked)).toEqual(linked);
  });

  test("a macOS status off the wire reports each permission on its own", () => {
    const decoded = Schema.decodeUnknownSync(Schema.fromJsonString(ComputerUseStatus))(
      `{"state":{"_tag":"NeedsSetup","setup":{"_tag":"MacPermissions","accessibility":false,` +
        `"screenRecording":true}},"checkedAt":"${at}"}`
    );

    expect(decoded.state).toEqual(
      ComputerUseState.cases.NeedsSetup.make({
        setup: ComputerUseSetup.cases.MacPermissions.make({
          accessibility: false,
          screenRecording: true,
        }),
      })
    );
  });
});

describe("computer use caps", () => {
  const icon = Schema.decodeUnknownSync(AppIcon);

  test("an icon is a PNG within the byte cap", () => {
    expect(icon(PNG)).toBe(PNG);
    // A JPEG's first bytes.
    expect(() => icon("/9j/4AAQSkZJRgABAQAAAQABAAD/")).toThrow("Expected a PNG");
    expect(() => icon(`${PNG.slice(0, 40)}!`)).toThrow();

    // The PNG signature, then zeros up to `bytes`.
    const sized = (bytes: number) =>
      Buffer.concat([Buffer.from(PNG, "base64").subarray(0, 8), Buffer.alloc(bytes - 8)]).toString(
        "base64"
      );

    expect(() => icon(sized(APP_ICON_MAX_BYTES))).not.toThrow();
    expect(() => icon(sized(APP_ICON_MAX_BYTES + 1))).toThrow("The icon is too large");
  });

  test("an app id is never empty", () => {
    expect(() => Schema.decodeUnknownSync(DesktopApp)({ id: "", name: "", icon: null })).toThrow();
  });

  test("a frame above the size or byte cap is refused", () => {
    const decode = Schema.decodeUnknownSync(PreviewFrame);
    const wire = Schema.encodeSync(PreviewFrame)(frame);

    expect(decode(wire)).toEqual(frame);
    expect(() => decode({ ...wire, width: PREVIEW_MAX_EDGE_PX + 1 })).toThrow();
    expect(() => decode({ ...wire, bytes: PREVIEW_MAX_FRAME_BYTES + 1 })).toThrow();
  });

  test("the edge a Client asks for is clamped, and null asks for the largest", () => {
    expect([null, 40, 320, 320.4, 4000, Number.NaN].map(previewEdge)).toEqual([
      1280, 160, 320, 320, 1280, 1280,
    ]);
  });
});

describe("computer use access", () => {
  const rpcs = [...DaemonRpcs.requests.keys()].filter((tag) => tag.startsWith("computerUse."));

  test("the capabilities survive hello", () => {
    const names: ReadonlyArray<string> = ["computer-use", "computer-use.preview"];

    expect(Schema.decodeUnknownSync(CapabilityList)(names)).toEqual([
      "computer-use",
      "computer-use.preview",
    ]);
  });

  test("an Extension is refused every computer use RPC, whatever its Grant", () => {
    const pairing = new Pairing({
      id: PairingId.make("pair_1"),
      name: "Raycast",
      grant: ["read", "approve", "turn", "start", "voice"],
      createdAt: at,
      lastUsedAt: null,
      revokedAt: null,
    });

    expect(rpcs).toHaveLength(11);
    expect(rpcs.filter((rpc) => decideAccess(pairing, rpc, null) === null)).toEqual([]);
  });

  test("a Linked Device reads the status, an app and the latest screenshot, and changes nothing", () => {
    expect(rpcs.filter((rpc) => decideDeviceAccess(rpc, null) === null).sort()).toEqual([
      "computerUse.app",
      "computerUse.preview.latest",
      "computerUse.status",
      "computerUse.watch",
    ]);
  });
});
