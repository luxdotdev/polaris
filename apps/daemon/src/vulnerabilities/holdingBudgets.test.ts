/** `checkHoldingBookBudgets`: which books a write is measured against, and what a refusal says. */
import { expect, test } from "bun:test";
import { DomainEvent, type VulnerabilityRefused } from "@polaris/protocol";
import { Effect } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { checkHoldingBookBudgets } from "./crossBookCommand.ts";
import { v } from "./decider.testing.ts";
import { LIST_BUDGET_BYTES } from "./listSize.ts";
import { FINDER, finish, HOME, layerAt, record, seed, start } from "./service.testing.ts";

/** An event that alone takes V-1's book past the budget. */
const oversized = DomainEvent.cases.VulnerabilityUpdated.make({
  workspaceId: HOME,
  vulnerabilityId: v(1),
  sessionId: FINDER,
  evidence: null,
  suggestedFix: "x".repeat(LIST_BUDGET_BYTES),
  fix: null,
  links: [],
});

const dismiss = VulnerabilityCommand.Dismiss({
  vulnerabilityId: v(1),
  reason: "false-positive",
  note: "Not reachable",
});

/** V-1 lives only in the Workspace directory's book: its home, with no `alsoIn`. */
const checked = (command: VulnerabilityCommand, paired: boolean) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* start(FINDER);
      yield* record(FINDER, "Home flaw");
      yield* finish(FINDER);
      const model = yield* EventStore.use((store) => store.model);
      const all = model.vulnerabilities!.get(HOME)!;

      return checkHoldingBookBudgets(
        model,
        HOME,
        all,
        all,
        {},
        [oversized],
        "2026-12-04T11:00:00.000Z",
        "E-TOO-LARGE",
        { crossBook: false, command, paired }
      );
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

const message = (refused: VulnerabilityRefused | null) => refused?.message ?? null;

test("R1 finding 9: a Dismiss is measured against the record's home too, not only its alsoIn books", async () => {
  expect(await checked(dismiss, false)).toMatchObject({ code: "E-TOO-LARGE" });
});

test("R1 finding 9: the decider already bounds an Update's home, so it is not measured twice", async () => {
  const update = VulnerabilityCommand.Update({
    vulnerabilityId: v(1),
    evidence: null,
    suggestedFix: "x",
    fix: null,
    proposeDismissal: null,
    links: [],
  });

  expect(await checked(update, false)).toBeNull();
});

test("R1 finding 9: a pair's holding-book refusal never says how far the list went", async () => {
  expect(message(await checked(dismiss, false))).toContain("counted past");
  expect(message(await checked(dismiss, true))).not.toContain("counted past");
});
