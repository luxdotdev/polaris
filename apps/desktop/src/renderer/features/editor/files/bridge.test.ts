import { afterEach, describe, expect, test } from "bun:test";
import { EDITOR_FILE_MAX_BYTES } from "@polaris/protocol";
import type {
  SubscriptionInput,
  SubscriptionItem,
  SubscriptionListener,
  PolarisApi,
} from "../../../../shared/api.ts";
import { standInBridge } from "../../bridge.ts";
import { createBridgeFiles } from "./bridge.ts";

afterEach(() => standInBridge(null));

type Answer =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: unknown };

/** Answers requests by method, recording each one sent. */
const host = (answers: Readonly<Record<string, Answer>>) => {
  const sent: Array<string> = [];

  standInBridge({
    request: (method, _input) => {
      sent.push(method);
      const answer = answers[method] ?? { ok: false, error: { code: "Unknown", message: method } };

      // SAFETY: each test answers its methods with the shapes `bridge.ts` reads.
      return Promise.resolve(answer) as never;
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  } satisfies PolarisApi);

  return sent;
};

const target = { hostKey: "local", path: "/code/polaris/huge.log", root: "/code/polaris" };

describe("a file over the editor limit", () => {
  test("the Daemon's EFBIG refusal reads as too large, not as an error", async () => {
    host({
      "files.read": {
        ok: true,
        value: {
          size: EDITOR_FILE_MAX_BYTES + 1,
          mimeType: "text/plain",
          content: { kind: "text", text: "head" },
        },
      },
      "files.readVersioned": {
        ok: false,
        error: { code: "FileError", message: "EFBIG: 8589934592 bytes is too large to open" },
      },
    });

    const files = createBridgeFiles(() => true);

    expect(await files.read(target)).toEqual({ kind: "too-large" });
  });

  test("an older Daemon is never asked to read it whole", async () => {
    const sent = host({
      "files.read": {
        ok: true,
        value: {
          size: EDITOR_FILE_MAX_BYTES + 1,
          mimeType: "text/plain",
          content: { kind: "text", text: "head" },
        },
      },
      "files.stat": {
        ok: true,
        value: {
          name: "huge.log",
          path: target.path,
          kind: "file",
          size: EDITOR_FILE_MAX_BYTES + 1,
          modifiedAt: "2026-10-01T00:00:00.000Z",
        },
      },
    });

    const files = createBridgeFiles(() => false);

    expect(await files.read(target)).toEqual({ kind: "too-large" });
    expect(sent).toEqual(["files.stat", "files.read"]);
  });
});

test("a normal text open keeps one request", async () => {
  const sent = host({
    "files.readVersioned": {
      ok: true,
      value: {
        mimeType: "text/plain",
        content: { kind: "text", text: "hello" },
        version: { size: 5, hash: "v", mtimeMs: 1 },
      },
    },
  });

  expect(await createBridgeFiles(() => true).read(target)).toMatchObject({
    kind: "text",
    text: "hello",
  });
  expect(sent).toEqual(["files.readVersioned"]);
});

test("a large binary uses the MIME probe after the versioned size refusal", async () => {
  host({
    "files.readVersioned": { ok: false, error: { message: "EFBIG: too large" } },
    "files.read": {
      ok: true,
      value: { size: 9e9, mimeType: "application/pdf", content: { kind: "text", text: "%PDF" } },
    },
  });

  expect(await createBridgeFiles(() => true).read(target)).toEqual({
    kind: "binary",
    size: 9e9,
    mimeType: "application/pdf",
  });
});

test("a recognized binary opens from metadata without reading the text buffer", async () => {
  const sent = host({
    "files.read": {
      ok: true,
      value: {
        size: 9e9,
        mimeType: "image/png",
        content: { kind: "bytes", bytes: Uint8Array.of(137, 80) },
      },
    },
  });

  expect(await createBridgeFiles(() => true).read({ ...target, path: "/huge.png" })).toEqual({
    kind: "binary",
    size: 9e9,
    mimeType: "image/png",
  });
  expect(sent).toEqual(["files.read"]);
});

test("SVG defaults to preview and an explicit text open uses versioned text and saves", async () => {
  const text = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
  const version = { size: text.length, hash: "svg-v1", mtimeMs: 1 };

  const sent = host({
    "files.read": {
      ok: true,
      value: { size: text.length, mimeType: "image/svg+xml", content: { kind: "text", text } },
    },
    "files.readVersioned": {
      ok: true,
      value: { version, mimeType: "image/svg+xml", content: { kind: "text", text } },
    },
    "files.write": {
      ok: true,
      value: { kind: "written", version: { ...version, hash: "svg-v2" } },
    },
  });

  const files = createBridgeFiles(() => true);
  const svg = { ...target, path: "/code/icon.svg" };
  expect(await files.read(svg)).toEqual({
    kind: "binary",
    size: text.length,
    mimeType: "image/svg+xml",
  });
  const source = { ...svg, asText: true };
  expect(await files.read(source)).toEqual({ kind: "text", text, version });
  expect(
    await files.write(source, text.replace('width="10"', 'width="20"'), version)
  ).toMatchObject({ kind: "written", version: { hash: "svg-v2" } });
  expect(sent).toEqual(["files.read", "files.readVersioned", "files.write"]);
});

test("an outside file receives legacy watch changes from its own parent", async () => {
  const versions: unknown[] = [];
  const inputs: unknown[] = [];
  let changed: (items: readonly SubscriptionItem<"files.watch">[]) => void = () => undefined;
  standInBridge({
    request: async () => ({ ok: false, error: { code: "Unknown", message: "unused" } }),
    // SAFETY: this test supplies only the files.watch batch consumed by the legacy watcher.
    subscribe: ((
      _kind: string,
      input: SubscriptionInput<"files.watch">,
      listener: SubscriptionListener<SubscriptionItem<"files.watch">>
    ) => {
      inputs.push(input);
      changed = listener.items;

      return () => undefined;
    }) as PolarisApi["subscribe"],
    onAppEvent: () => () => undefined,
  });

  const close = createBridgeFiles(() => false).watch(
    { hostKey: "local", path: "/tmp/report.md", root: "/code/polaris" },
    (version) => versions.push(version)
  );

  try {
    changed([[{ path: "report.md", kind: "deleted" }]]);
    expect(versions).toEqual([null]);
    expect(inputs).toEqual([{ hostKey: "local", root: "/tmp" }]);
  } finally {
    close();
  }
});
