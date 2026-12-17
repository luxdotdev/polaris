import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { type Accounts, randomNoiseKey, startAccounts } from "../testing/harness.ts";
import { postgresSuite } from "../testing/postgresTests.ts";
import { passkeyBrowser, testGrant } from "./testing.ts";

const { afterAll, beforeAll, describe } = postgresSuite();

const actions = gen.array(gen.constantFrom("register", "renew", "revoke"), {
  minLength: 1,
  maxLength: 6,
});

/** Postgres, not an in-memory scheduler, decides which request takes the row lock first. */
describe("browser revocation", () => {
  let accounts: Accounts;
  let token: string;
  let owner: Awaited<ReturnType<typeof passkeyBrowser>>;
  let approval: Awaited<ReturnType<typeof owner.add>>;

  beforeAll(async () => {
    accounts = await startAccounts({ webApp: true });
    const person = await accounts.signIn({ id: 789, login: "saturn", name: "Saturn", emails: [] });
    token = (await testGrant(accounts, person.token)).token;
    owner = await passkeyBrowser(accounts, 790);
    approval = await owner.add();
  }, 60_000);

  afterAll(() => accounts.stop());

  propTest(
    "once any concurrent request revokes a key, neither renewal nor re-registration brings it back",
    { maxRuns: 25, timeout: 30_000 },
    property(actions, gen.int({ min: 0, max: 6 }), async (batch, at) => {
      const noiseKey = randomNoiseKey();
      const body = { noiseKey, relayAddress: randomNoiseKey().slice(0, 22), deviceName: "Laptop" };
      const path = "/v1/web-app/browsers";

      const run = {
        register: () => accounts.call("POST", path, { token, body }),
        renew: () => accounts.call("POST", "/v1/web-app/statements", { token, body: { noiseKey } }),
        revoke: () => accounts.call("DELETE", `${path}/current`, { token, body: { noiseKey } }),
      };

      expect((await run.register()).status).toBe(200);
      const requests = batch.toSpliced(at, 0, "revoke");
      const replies = await Promise.all(requests.map((action) => run[action]()));
      expect(replies.filter((r) => r.status === 204)).toHaveLength(1);
      expect(replies.every((r) => [200, 204, 404].includes(r.status))).toBe(true);
      expect((await run.renew()).status).toBe(404);
      expect((await run.register()).status).toBe(404);
    }).example([["register", "renew", "revoke"], 1])
  );

  propTest(
    "removing an enrolling passkey serializes with browser registration and renewal",
    { maxRuns: 15, timeout: 30_000 },
    property(actions, gen.int({ min: 0, max: 6 }), async (batch, at) => {
      const grant = await testGrant(accounts, owner.token);
      const noiseKey = randomNoiseKey();
      const body = { noiseKey, relayAddress: randomNoiseKey().slice(0, 22), deviceName: "Laptop" };

      const run = {
        register: () => accounts.call("POST", "/v1/web-app/browsers", { token: grant.token, body }),
        renew: () =>
          accounts.call("POST", "/v1/web-app/statements", {
            token: grant.token,
            body: { noiseKey },
          }),
        revoke: () => owner.remove(grant.passkeyId),
      };

      expect((await run.register()).status).toBe(200);
      await owner.approve(approval.key, { removePasskey: grant.passkeyId });

      const replies = await Promise.all(
        batch.toSpliced(at, 0, "revoke").map((action) => run[action]())
      );

      expect(replies.filter((r) => r.status === 204)).toHaveLength(1);
      expect(replies.every((r) => [200, 204, 403, 404].includes(r.status))).toBe(true);
      expect((await run.renew()).status).toBe(404);
      expect((await run.register()).status).toBe(403);
    }).example([["renew", "revoke", "register"], 0])
  );
});
