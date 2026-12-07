import { expect, test } from "bun:test";
import { Schema } from "effect";
import { decideDeviceAccess } from "./deviceGrants.ts";
import { accessFor } from "./grants.ts";
import { rpcAllowed } from "./rpcCapabilities.ts";
import { decideShareAccess } from "./shareGrants.ts";
import {
  ForgetLessonInput,
  LessonId,
  LessonRevision,
  SharedMemoryBrief,
  SHARED_MEMORY_CAPABILITY,
} from "./sharedMemory.ts";
import { SharedMemoryRpcs } from "./sharedMemoryRpcs.ts";
import { decideUserAccess } from "./userAccess.ts";

const memoryRpcs = [
  "memory.search",
  "memory.read",
  "memory.preview",
  "memory.revise",
  "memory.forget",
] as const;

test.each([...memoryRpcs])("%s needs an enrolled Desktop App and an implementing Host", (rpc) => {
  expect(SharedMemoryRpcs.requests.has(rpc)).toBe(true);
  expect(decideUserAccess(rpc, null, false)?.what).toBe(rpc);
  expect(decideUserAccess(rpc, null, true)).toBeNull();
  expect(accessFor(rpc, null).access).toBe("client");
  expect(decideDeviceAccess(rpc, null)?.what).toBe(rpc);
  expect(
    decideShareAccess([], 0, rpc, null, { sessionId: null, constellationId: null })
  ).not.toBeNull();
  expect(rpcAllowed(rpc, ["settings"])).toBe(false);
  expect(rpcAllowed(rpc, [SHARED_MEMORY_CAPABILITY])).toBe(true);
});

test("forget cannot target an unreviewed, invalid or authority-bearing request", () => {
  const forget = Schema.decodeUnknownSync(ForgetLessonInput);
  const options = { onExcessProperty: "error" } as const;
  const target = { id: "L-21", expectedRevision: 4 };

  expect(forget(target, options)).toEqual({
    id: LessonId.make("L-21"),
    expectedRevision: LessonRevision.make(4),
  });
  expect(() => forget({ id: "L-21" }, options)).toThrow();
  expect(() => forget({ ...target, id: "../../lesson" }, options)).toThrow();
  expect(() => forget({ ...target, expectedRevision: 0 }, options)).toThrow();
  expect(() => forget({ ...target, actor: "user" }, options)).toThrow();
  expect(() => forget({ ...target, approved: true }, options)).toThrow();
});

test("the preview admits the same bounded Markdown without normalizing it", () => {
  const preview = Schema.decodeUnknownSync(SharedMemoryBrief);
  const markdown = "# MEMORY.md\n\n- Use the pinned tooling.\n";

  expect(preview({ markdown }).markdown).toBe(markdown);
  expect(() => preview({ markdown: "a".repeat(4_001) })).toThrow();
});
