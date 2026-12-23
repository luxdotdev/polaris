import { expect, test } from "bun:test";
import { createLinkedHosts, restoreLinked, unlinkLinked } from "./linked.ts";
import type { unlinkFrom } from "./unlink.ts";

interface Host {
  readonly hostId: string;
}

/** The ids the Keychain marks as revoked. */
interface Marks {
  marked: ReadonlyArray<string>;
}

const hostsOf = (...ids: ReadonlyArray<string>): ReadonlyArray<Host> =>
  ids.map((hostId) => ({ hostId }));

const ids = (hosts: ReadonlyArray<Host>) => hosts.map((host) => host.hostId);

/** A Keychain that records each write, and Hosts that revoke when the test says so. */
const setup = (...linkedIds: ReadonlyArray<string>) => {
  const writes: Array<ReadonlyArray<string> | "forgotten"> = [];
  const refusing = { writes: 0 };
  const keychain: Marks = { marked: [] };

  // A locked Keychain refuses the next `refusing.writes` writes.
  const write = async (entry: ReadonlyArray<string> | "forgotten") => {
    if (refusing.writes > 0) {
      refusing.writes -= 1;
      throw new Error("errSecInteractionNotAllowed");
    }

    writes.push(entry);
  };

  const start = () =>
    createLinkedHosts<Host>({
      keep: (hosts) => write(ids(hosts)),
      forget: () => write("forgotten"),
      mark: async (hostIds) => {
        keychain.marked = hostIds;
      },
    });

  const linked = start();

  linked.loaded(hostsOf(...linkedIds));

  /** The app launched again on what the Keychain holds. */
  const relaunch = async (...stored: ReadonlyArray<string>) => {
    const next = start();

    await restoreLinked(next, hostsOf(...stored), new Set(keychain.marked));

    return next;
  };

  const answers = new Map<string, PromiseWithResolvers<boolean>>();

  const revoke: typeof unlinkFrom<Host> = async (hosts, _connections, targets) => {
    const answered = await Promise.all(
      [...targets].map(async (id) => {
        const answer = Promise.withResolvers<boolean>();

        answers.set(id, answer);

        return (await answer.promise) ? [id] : [];
      })
    );

    const revoked = new Set(answered.flat());

    return {
      revoked,
      kept: hosts.filter((h) => !revoked.has(h.hostId)),
      stillTrusting: hosts.filter((h) => targets.has(h.hostId) && !revoked.has(h.hostId)),
    };
  };

  const unlink = (...targets: ReadonlyArray<string>) =>
    unlinkLinked(linked, [], new Set(targets), revoke);

  const answer = (id: string, revoked: boolean) => answers.get(id)?.resolve(revoked);

  return { linked, writes, refusing, keychain, answers, relaunch, unlink, answer };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("two overlapping unlinks: the later one never links the earlier one's Host again", async () => {
  const { linked, writes, unlink, answer } = setup("a", "b", "c");
  const first = unlink("a");
  const second = unlink("b");

  await tick();
  answer("a", true);
  await first;
  answer("b", true);
  await second;

  expect(ids(linked.current())).toEqual(["c"]);
  expect(writes.at(-1)).toEqual(["c"]);
});

test("the last of overlapping unlinks forgets the keys, whichever answers first", async () => {
  const { linked, writes, unlink, answer } = setup("a", "b");
  const first = unlink("a");
  const second = unlink("b");

  await tick();
  answer("b", true);
  answer("a", true);
  const [a, b] = await Promise.all([first, second]);

  expect(ids(linked.current())).toEqual([]);
  expect(writes).toEqual([["a"], "forgotten"]);
  expect([a.none, b.none]).toEqual([true, false]);
});

test("a Host that didn't answer stays linked and is named; another's unlink keeps it", async () => {
  const { linked, unlink, answer } = setup("a", "b", "c");
  const first = unlink("a");
  const second = unlink("b");

  await tick();
  answer("a", false);
  answer("b", true);
  const [a] = await Promise.all([first, second]);

  expect(ids(a.stillTrusting)).toEqual(["a"]);
  expect(ids(linked.current())).toEqual(["a", "c"]);
});

test("a Host linked while an unlink waits stays linked when the unlink settles", async () => {
  const { linked, writes, unlink, answer } = setup("a");
  const first = unlink("a");

  await tick();
  await linked.add(hostsOf("d"), async () => void writes.push(["a", "d"]));
  answer("a", true);
  const { none } = await first;

  expect(none).toBe(false);
  expect(ids(linked.current())).toEqual(["d"]);
  expect(writes).toEqual([["a", "d"], ["d"]]);
});

test("a link whose save fails puts back the entries it replaced", async () => {
  const { linked } = setup("a");

  const failed = await linked
    .add(hostsOf("a", "e"), () => Promise.reject(new Error("locked")))
    .then(
      () => "saved",
      () => "refused"
    );

  expect(failed).toBe("refused");
  expect(ids(linked.current())).toEqual(["a"]);
});

test("a Host linked again while its unlink waits keeps the new link and the keys", async () => {
  const { linked, writes, unlink, answer } = setup("a");
  const first = unlink("a");

  await tick();
  const fresh = { hostId: "a" };

  await linked.add([fresh], async () => void writes.push(["a"]));
  answer("a", true);
  const { none } = await first;

  expect(none).toBe(false);
  expect(linked.current()).toEqual([fresh]);
  expect(linked.current()[0]).toBe(fresh);
  expect(writes).toEqual([["a"]]);
});

test("unlinking several Hosts drops only the links made before it, not one made since", async () => {
  const { linked, writes, unlink, answer } = setup("a", "b", "c");
  const pending = unlink("a", "b");

  await tick();
  const fresh = { hostId: "a" };

  await linked.add([fresh], async () => void writes.push(["a", "b", "c"]));
  answer("a", true);
  answer("b", true);
  const { none, revoked } = await pending;

  expect(none).toBe(false);
  expect([...revoked].sort()).toEqual(["a", "b"]);
  expect(linked.current()).toEqual([{ hostId: "c" }, fresh]);
  expect(writes.at(-1)).toEqual(["c", "a"]);
});

test("a refused Keychain write at the end of an unlink keeps the Host, and Unlink writes again", async () => {
  const { linked, writes, refusing, answers, unlink, answer } = setup("a");

  refusing.writes = 1;
  const first = unlink("a");

  await tick();
  answer("a", true);

  const failed = await first.then(
    () => "unlinked",
    () => "refused"
  );

  expect(failed).toBe("refused");
  expect(ids(linked.current())).toEqual(["a"]);
  expect(writes).toEqual([]);

  answers.clear();
  const again = await unlink("a");

  // The Host revoked this iPhone already and isn't asked again; only the write is retried.
  expect(answers.size).toBe(0);
  expect(again.none).toBe(true);
  expect([...again.revoked]).toEqual(["a"]);
  expect(ids(linked.current())).toEqual([]);
  expect(writes).toEqual(["forgotten"]);
});

test("a refused write that kept other Hosts puts the dropped one back for a retry", async () => {
  const { linked, writes, refusing, answers, unlink, answer } = setup("a", "b");

  refusing.writes = 1;
  const first = unlink("a");

  await tick();
  answer("a", true);
  await first.catch(() => undefined);

  expect(ids(linked.current()).sort()).toEqual(["a", "b"]);

  answers.clear();
  const again = await unlink("a");

  expect(answers.size).toBe(0);
  expect(again.none).toBe(false);
  expect(writes).toEqual([["b"]]);
});

/** Unlinks `target` while the Keychain refuses the write that would drop it. */
const refusedUnlink = async (phone: ReturnType<typeof setup>, target: string) => {
  phone.refusing.writes = 1;
  const pending = phone.unlink(target);

  await tick();
  phone.answer(target, true);
  await pending.catch(() => undefined);
};

test("a relaunch after a refused forget finishes it without asking the Host again (V-347, V-349)", async () => {
  const phone = setup("a");

  await refusedUnlink(phone, "a");
  phone.answers.clear();
  const relaunched = await phone.relaunch("a");

  expect(ids(relaunched.current())).toEqual([]);
  expect(phone.writes).toEqual(["forgotten"]);
  expect(phone.answers.size).toBe(0);
  expect(phone.keychain.marked).toEqual([]);
});

test("a relaunch whose Keychain still refuses lists the Host as revoked, for Unlink to write again", async () => {
  const phone = setup("a", "b");

  await refusedUnlink(phone, "a");
  phone.refusing.writes = 1;
  const relaunched = await phone.relaunch("a", "b");

  expect(ids(relaunched.current()).sort()).toEqual(["a", "b"]);
  expect([...relaunched.revokedUnwritten()]).toEqual(["a"]);
  expect(phone.keychain.marked).toEqual(["a"]);
});

test("a Host linked again after a refused unlink stays linked at the next launch", async () => {
  const phone = setup("a");

  await refusedUnlink(phone, "a");
  await phone.linked.add(hostsOf("a"), async () => {});
  const relaunched = await phone.relaunch("a");

  expect(ids(relaunched.current())).toEqual(["a"]);
  expect(phone.writes).toEqual([]);
});

test("the keys count as being forgotten until the write lands; refused, the Host is back in the same step", async () => {
  const phone = setup("a");
  const seen: Array<readonly [hosts: number, forgetting: boolean]> = [];

  phone.linked.subscribe(() =>
    seen.push([phone.linked.current().length, phone.linked.forgetting()])
  );
  await refusedUnlink(phone, "a");

  expect(seen).toEqual([
    [0, true],
    [1, false],
  ]);
});

test("a Host that revokes after the wait is dropped then, and the keys forgotten with the last (V-348)", async () => {
  const phone = setup("a");
  const late = Promise.withResolvers<{ readonly none: boolean }>();
  let revokedLate = (_hostId: string) => {};

  const silent: typeof unlinkFrom<Host> = async (hosts, _connections, _targets, _wait, onLate) => {
    if (onLate !== undefined) revokedLate = onLate;

    return { revoked: new Set(), kept: hosts, stillTrusting: hosts };
  };

  const first = await unlinkLinked(phone.linked, [], new Set(["a"]), silent, late.resolve);

  expect(ids(first.stillTrusting)).toEqual(["a"]);
  expect(ids(phone.linked.current())).toEqual(["a"]);
  revokedLate("a");

  expect((await late.promise).none).toBe(true);
  expect(ids(phone.linked.current())).toEqual([]);
  expect(phone.writes).toEqual(["forgotten"]);
});

test("a link refused while an unlink waits to write is not written by that unlink", async () => {
  const { linked, writes, unlink, answer } = setup("b", "c");
  const save = Promise.withResolvers<void>();
  const linking = linked.add(hostsOf("a"), () => save.promise).catch(() => undefined);
  const unlinking = unlink("b");

  await tick();
  answer("b", true);
  await tick();
  save.reject(new Error("locked"));
  await Promise.all([linking, unlinking]);

  expect(ids(linked.current())).toEqual(["c"]);
  expect(writes).toEqual([["c"]]);
});

test("a refused unlink, then a refused link to the same Host, leaves the Host listed as linked", async () => {
  const phone = setup("a", "b");

  phone.refusing.writes = 1;
  // The link starts while the drop's write is still on its way.
  const unlinking = phone.linked.drop(new Set(["a"]), 0).catch(() => undefined);

  const linking = phone.linked
    .add(hostsOf("a"), () => Promise.reject(new Error("locked")))
    .catch(() => undefined);

  await Promise.all([unlinking, linking]);

  // The Keychain still holds it, and the Host trusts this iPhone again.
  expect(ids(phone.linked.current()).sort()).toEqual(["a", "b"]);
  expect([...phone.linked.revokedUnwritten()]).toEqual([]);
});
