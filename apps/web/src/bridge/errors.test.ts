import { describe, expect, test } from "bun:test";
import { Unsupported } from "@polaris/protocol";
import { HostChangedError, InvalidSettingError, toMemoryIpcError } from "./errors.ts";

describe("shared memory errors read as the Desktop App's (ipc/memory.ts)", () => {
  test.each([
    [
      new HostChangedError({ message: "The host connection changed." }),
      { code: "NotConnected", message: "The host connection changed." },
    ],
    [
      new InvalidSettingError({ message: "Couldn’t read whether shared memory is on." }),
      { code: "InvalidSetting", message: "Couldn’t read whether shared memory is on." },
    ],
    [
      new Unsupported({ capability: "memory.shared" }),
      { code: "Unsupported", message: "Shared memory needs a newer daemon on this host." },
    ],
  ])("%o", (error, expected) => {
    expect(toMemoryIpcError(error)).toEqual(expected);
  });
});
