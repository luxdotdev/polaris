import { expect, test } from "bun:test";
import {
  CheckReceipt,
  HostId,
  SessionId,
  ToolCallReference,
  TurnId,
  type UnverifiedRun,
} from "@polaris/protocol";
import { receiptView } from "./claim.ts";
import { plainFacts } from "./index.ts";

const item = new ToolCallReference({
  hostId: HostId.make("studio"),
  sessionId: SessionId.make("lead"),
  turnId: TurnId.make("t1"),
  itemId: "c1",
});

const viewOf = (ran: Omit<UnverifiedRun, "item">, exitCode = 0) =>
  receiptView(
    CheckReceipt.cases.Reported.make({
      label: "tests",
      text: "Exited",
      command: "bun test",
      exitCode,
      ran: { item, ...ran },
    }),
    plainFacts()
  );

test.each([
  [{ by: "worker", code: "other" }, "earlier code"],
  [{ by: "lead", code: "other" }, "different code"],
  [{ by: "worker", code: "changed" }, "files changed"],
  [{ by: "lead", code: "elsewhere", directory: "/code/acme/api" }, "in api"],
  [{ by: "worker", code: "unknown" }, "code not recorded"],
] as const)(
  "a pass that verifies nothing (%j) isn't a passed check, and says %s",
  (ran, caption) => {
    const view = viewOf(ran);

    expect(view.ok).toBeNull();
    expect(view.ranOn?.caption).toBe(caption);
    expect(view.ranOn?.directory).toBe("directory" in ran ? ran.directory : null);
  }
);
