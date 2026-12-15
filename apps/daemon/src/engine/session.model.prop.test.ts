import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { DomainEvent } from "@polaris/protocol";
import { foldSession, patchSession } from "../store/model.ts";
import { modelChanged } from "./session.model.ts";
import { AT, newSession } from "./session.testing.ts";

const options = gen.array(
  gen.record({
    daybreak: gen.constantFrom(true, false),
    model: gen.constantFrom("gpt-6-sol", "gpt-6-luna"),
    effort: gen.constantFrom("high", "low"),
  }),
  { minLength: 1, maxLength: 12 }
);

propTest(
  "folding Model changes after a legacy pick preserves the last choice, including Daybreak-only changes",
  property(options, (changes) => {
    const session = patchSession(newSession("codex", "idle"), { model: "daybreak-blue" });
    const created = DomainEvent.cases.SessionCreated.make({ session, starter: session.starter });
    let record = foldSession(session.id, undefined, [created], AT)!;
    expect(record.session).toMatchObject({ model: "gpt-6-sol", daybreak: true });

    for (const choice of changes) {
      const settings = { ...choice, serviceTier: null };
      const event = modelChanged(record.session, settings);

      if (event !== null) record = foldSession(session.id, record, [event], AT)!;
      expect(record.session).toMatchObject(settings);
      expect(modelChanged(record.session, settings)).toBeNull();
    }
  })
);

propTest(
  "a replayed Blue Model change enables Daybreak only on Codex",
  property(
    gen.constantFrom("fx", "codex", "opencode"),
    gen.constantFrom(true, false),
    (harness, daybreak) => {
      const session = newSession(harness, "idle");
      const model = "openai/daybreak-blue";

      const record = foldSession(
        session.id,
        undefined,
        [
          DomainEvent.cases.SessionCreated.make({ session, starter: session.starter }),
          DomainEvent.cases.SessionModelChanged.make({
            sessionId: session.id,
            model,
            effort: null,
            daybreak,
          }),
        ],
        AT
      )!;

      expect(record.session).toMatchObject(
        harness === "codex"
          ? { model: "openai/gpt-6-sol", daybreak: true }
          : { model, daybreak: false }
      );
    }
  )
);
