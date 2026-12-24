import { expect, test } from "bun:test";
import { ConstellationId, SessionId, type ShareRole, ShareTarget } from "@polaris/protocol";
import { sessionRole, withLiveRoles } from "./roles.ts";
import { type AcceptedShare, sharedHostKey, sharedStore } from "./store.ts";

const accepted = (
  id: string,
  role: ShareRole,
  fields: Partial<Pick<AcceptedShare, "accountId" | "host" | "share">> = {}
): AcceptedShare => ({
  accountId: "a1",
  personId: "p-maya",
  inviteId: `i-${id}-${fields.accountId ?? "a1"}`,
  host: { name: "Vega Studio", relayAddress: "addr", noiseKey: "vega" },
  share: { id, title: id, kind: "session" },
  role,
  owner: { personId: "p-lucas", login: "lucas", name: null, avatarUrl: null },
  ...fields,
});

const HOST = sharedHostKey(accepted("s1", "contributor"));

const onSession = (id: string, role: ShareRole) => ({
  target: ShareTarget.cases.Session.make({ sessionId: SessionId.make(id) }),
  role,
});

test("a role the owner changed is kept for that session of that Host and Account (ENG-960)", () => {
  const planning: AcceptedShare["share"] = { id: "c1", title: "Plan", kind: "constellation" };

  const held = [
    accepted("s1", "contributor"),
    accepted("s2", "contributor"),
    accepted("s1", "contributor", { accountId: "a2" }),
    accepted("c1", "contributor", { share: planning }),
  ];

  const live = [
    onSession("s1", "commenter"),
    {
      target: ShareTarget.cases.Constellation.make({ constellationId: ConstellationId.make("c1") }),
      role: "commenter" as const,
    },
  ];

  // s2 isn't in the answer, so its role stays.
  expect(withLiveRoles(held, HOST, live).map((s) => s.role)).toEqual([
    "commenter",
    "contributor",
    "contributor",
    "commenter",
  ]);
});

test("two live Shares of one session show the contributor's, in either order", () => {
  const held = [accepted("s1", "commenter")];
  const both = [onSession("s1", "commenter"), onSession("s1", "contributor")];

  for (const live of [both, both.toReversed()]) {
    expect(withLiveRoles(held, HOST, live)[0]?.role).toBe("contributor");
    expect(sessionRole("s1", live, held, HOST)).toBe("contributor");
  }
});

test("with the Host away, a thread keeps its own session's last role, not another's", () => {
  const held = [accepted("s1", "contributor"), accepted("s2", "commenter")];

  expect(sessionRole("s2", [], held, HOST)).toBe("commenter");
  expect(sessionRole("s3", [], held, HOST)).toBeNull();
});

test("two Hosts answering at once both keep their roles, and no change writes nothing", async () => {
  const other = { name: "Pi", relayAddress: "addr-pi", noiseKey: "pi" };
  const onPi = accepted("s2", "contributor", { host: other });
  let kept = JSON.stringify([accepted("s1", "contributor"), onPi]);
  let writes = 0;

  const store = sharedStore({
    get: () => Promise.resolve(kept),
    set: (_key, value) => {
      kept = value;
      writes += 1;

      return Promise.resolve();
    },
    delete: () => Promise.resolve(),
  });

  const follow = (key: string, id: string) =>
    store.update((held) => withLiveRoles(held, key, [onSession(id, "commenter")]));

  await Promise.all([follow(HOST, "s1"), follow(sharedHostKey(onPi), "s2")]);
  expect((await store.load()).map((s) => s.role)).toEqual(["commenter", "commenter"]);

  expect(await follow(HOST, "s1")).toBeNull();
  expect(writes).toBe(2);
});

test("a write the Keychain refused doesn't stop the next change", async () => {
  let kept = JSON.stringify([accepted("s1", "contributor")]);
  let refuse = true;

  const store = sharedStore({
    get: () => Promise.resolve(kept),
    set: (_key, value) => {
      if (refuse) return Promise.reject(new Error("locked"));
      kept = value;

      return Promise.resolve();
    },
    delete: () => Promise.resolve(),
  });

  const follow = () =>
    store.update((held) => withLiveRoles(held, HOST, [onSession("s1", "commenter")]));

  expect(await follow().catch((cause: Error) => cause.message)).toBe("locked");
  refuse = false;
  expect((await follow())?.[0]?.role).toBe("commenter");
});
