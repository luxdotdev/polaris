import { expect, test } from "bun:test";
import {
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

test.each([
  { author: "navigator", brief: "Keep the existing column mapping.", fenced: true },
  { author: "navigator", brief: undefined, fenced: true },
  { author: "user", brief: "Keep the existing column mapping.", fenced: false },
] as const)("a fenced Navigator's new Lead admits $author input (brief: $brief)", async (c) => {
  await withStore(async (run, ran) => {
    await run(
      Effect.gen(function* () {
        yield* seed;
        const { memoryPrivacy } = yield* EventStore;
        memoryPrivacy.bindShares(Effect.succeed([]));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(NAV));
        yield* (yield* Constellations).command(
          c.author === "user" ? user : navigator,
          commandId("start"),
          start(c.brief === undefined ? {} : { brief: c.brief })
        );
      })
    );

    expect(ran.map((turn) => turn.sessionId)).toEqual([LEAD]);
    expect(ran[0]?.prompt).toContain(
      c.brief ?? 'You are the Lead of the Constellation "Importer".'
    );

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
});

test("the writer refuses a prospective Lead with prior publication without committing a start", async () => {
  await withStore(async (run, ran) => {
    await run(
      Effect.gen(function* () {
        yield* seed;
        const store = yield* EventStore;
        const { memoryPrivacy } = store;
        memoryPrivacy.bindShares(Effect.succeed([priorPublication]));
        yield* memoryPrivacy.serialize(memoryPrivacy.recordExposure(NAV));
        const before = (yield* store.model).sequence;
        const id = commandId("start");

        const denied = yield* Effect.flip(
          (yield* Constellations).command(navigator, id, start({ brief: "Check the headers." }))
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
