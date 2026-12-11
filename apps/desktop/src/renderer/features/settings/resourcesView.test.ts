import { feedEnd, feedStart, feedValue, refusableOf } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import type { IpcError } from "../../../shared/api.ts";
import type { HostResourcesSnapshot } from "./model/resources.ts";
import { shownSnapshot, workersFactOf } from "./resources.ts";

const SNAPSHOT: HostResourcesSnapshot = {
  resources: [],
  resourceLeases: [],
  waiting: [],
  overdueLeaseIds: [],
  workerCap: { cap: 4, default: 4, working: 1, waiting: 0 },
};

const ERRORS = {
  Timeout: { code: "Timeout", message: "The host didn't answer" },
  Unsupported: { code: "Unsupported", message: "Resources need a newer daemon" },
} satisfies Readonly<Record<string, IpcError>>;

const viewOf = (input: {
  readonly read: boolean;
  readonly end: "open" | "Timeout" | "Unsupported";
  readonly connection: "connected" | "reconnecting" | "offline";
}) => {
  const opened = feedStart<HostResourcesSnapshot, IpcError>();
  const seen = input.read ? feedEnd(feedValue(opened, SNAPSHOT), null) : opened;
  const feed = input.end === "open" ? seen : feedEnd(seen, ERRORS[input.end]);

  return refusableOf(feed, input.connection, {
    isRefusal: (error: IpcError) => error.code === "Unsupported",
  });
};

const DOMAINS = {
  read: [false, true],
  end: ["open", "Timeout", "Unsupported"] as const,
  connection: ["connected", "reconnecting", "offline"] as const,
};

describe("A Host's resources view (13-9)", () => {
  test("the last good snapshot stays on show through a failed refetch or a drop, not a refusal", () => {
    forEveryCombination(DOMAINS, (input) => {
      const shown = Option.isSome(shownSnapshot(viewOf(input)));
      const refused = input.connection === "connected" && input.end === "Unsupported";

      expect(shown).toBe(input.read && !refused);
    });
  });

  test("'doesn't run workers' exactly for a refusal with nothing read; a failure says why", () => {
    forEveryCombination(DOMAINS, (input) => {
      const tag = workersFactOf(viewOf(input))._tag;
      const connected = input.connection === "connected";

      expect(tag === "NoWorkers").toBe(connected && input.end === "Unsupported");
      expect(tag === "Failed").toBe(connected && !input.read && input.end === "Timeout");
      expect(tag === "Reading").toBe(connected && !input.read && input.end === "open");
      expect(tag === "Away").toBe(!connected && !input.read);
    });
  });
});
