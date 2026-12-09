import { expect, test } from "bun:test";
import {
  DomainEvent,
  PersonId,
  Share,
  ShareId,
  SharePerson,
  ShareTarget,
  SHARE_ROLE_GRANTS,
} from "@polaris/protocol";
import { Effect } from "effect";
import { AT, CID } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { NAVIGATED_LEAD_QUESTIONS } from "./brief.ts";
import {
  LEAD,
  NAV,
  commandId,
  navigator,
  seed,
  start,
  user,
  withStore,
} from "./navigator.testing.ts";

const target = ShareTarget.cases.Session.make({ sessionId: LEAD });

const priorPublication = new Share({
  id: ShareId.make("prior-lead"),
  target,
  issuer: "https://example.com",
  person: new SharePerson({
    id: PersonId.make("guest"),
    login: "guest",
    name: "Guest",
    avatarUrl: null,
    commitEmail: null,
  }),
  role: "commenter",
  grant: SHARE_ROLE_GRANTS.commenter,
  createdAt: AT,
  expiresAt: "2099-01-01T00:00:00.000Z",
  revokedAt: AT,
});

const suggestedTitle = "Check the importer headers";

const setNavigatorTitle = (store: EventStore["Service"], title: string) =>
  store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionRenamed.make({ sessionId: NAV, title })]),
  });

const brief = "Keep the existing column mapping.";

test.each([
  { author: "navigator", brief, title: suggestedTitle, fenced: true },
  { author: "navigator", brief: undefined, title: suggestedTitle, fenced: true },
  { author: "user", brief, title: suggestedTitle, fenced: false },
  { author: "user", brief: undefined, title: suggestedTitle, fenced: true },
  { author: "user", brief: undefined, title: "", fenced: false },
] as const)(
  "a fenced Navigator's new Lead admits $author input (brief: $brief, title: $title)",
  async (c) => {
    await withStore(async (run, ran) => {
      await run(
        Effect.gen(function* () {
          yield* seed;
          const store = yield* EventStore;
          const { memoryPrivacy } = store;
          memoryPrivacy.bindShares(Effect.succeed([]));
          yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(NAV));
          yield* setNavigatorTitle(store, c.title);
          yield* (yield* Constellations).command(
            c.author === "user" ? user : navigator,
            commandId("start"),
            start(c.brief === undefined ? {} : { brief: c.brief })
          );
        })
      );

      expect(ran.map((turn) => turn.sessionId)).toEqual([LEAD]);

      if (c.brief === undefined) {
        expect(ran[0]?.prompt).toContain('You are the Lead of the Constellation "Importer".');
        expect(ran[0]?.prompt).toContain(`Your Navigator is the session "${c.title}" (${NAV}).`);
      } else expect(ran[0]?.prompt).toBe(`${NAVIGATED_LEAD_QUESTIONS}\n\n${c.brief}`);

      await run(
        Effect.gen(function* () {
          const store = yield* EventStore;
          const model = yield* store.model;
          expect(model.sessions.get(LEAD)?.session.title).toBe("Importer · Lead");
          expect(model.constellations.get(CID)?.graph.leadBranch).toBe("feature/importer");
          expect(store.memoryPrivacy.exposed(LEAD)).toBe(c.fenced);
          expect(store.memoryPrivacy.allowsTarget(model, target)).toBe(!c.fenced);
        })
      );
    });
  }
);

test.each([
  { author: "navigator", brief },
  { author: "user", brief: undefined },
] as const)("prior publication refuses $author startup with Navigator text", async (c) => {
  await withStore(async (run, ran) => {
    await run(
      Effect.gen(function* () {
        yield* seed;
        const store = yield* EventStore;
        const { memoryPrivacy } = store;
        memoryPrivacy.bindShares(Effect.succeed([priorPublication]));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(NAV));
        yield* setNavigatorTitle(store, suggestedTitle);
        const before = (yield* store.model).sequence;
        const id = commandId("start");

        const denied = yield* Effect.flip(
          (yield* Constellations).command(
            c.author === "user" ? user : navigator,
            id,
            start(c.brief === undefined ? {} : { brief: c.brief })
          )
        );

        const after = yield* store.model;

        expect(denied.findings.map((finding) => finding.code)).toEqual(["E-LEAD"]);
        expect(after.sequence).toBe(before);
        expect(after.sessions.has(LEAD)).toBe(false);
        expect(after.constellations.has(CID)).toBe(false);
        expect(yield* store.hasCommandReceipt(id)).toBe(false);
        expect(memoryPrivacy.exposed(LEAD)).toBe(false);
      })
    );
    expect(ran).toEqual([]);
  });
});
