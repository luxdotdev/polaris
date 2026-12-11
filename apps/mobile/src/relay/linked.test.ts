import { expect, test } from "bun:test";
import { createLinkedHosts, unlinkLinked } from "./linked.ts";
import type { unlinkFrom } from "./unlink.ts";

interface Host {
  readonly hostId: string;
}

const hostsOf = (...ids: ReadonlyArray<string>): ReadonlyArray<Host> =>
  ids.map((hostId) => ({ hostId }));

const ids = (hosts: ReadonlyArray<Host>) => hosts.map((host) => host.hostId);

/** A Keychain that records each write, and Hosts that revoke when the test says so. */
const setup = (...linkedIds: ReadonlyArray<string>) => {
  const writes: Array<ReadonlyArray<string> | "forgotten"> = [];
  const refusing = { writes: 0 };

  // A locked Keychain refuses the next `refusing.writes` writes.
  const write = async (entry: ReadonlyArray<string> | "forgotten") => {
    if (refusing.writes > 0) {
      refusing.writes -= 1;
      throw new Error("errSecInteractionNotAllowed");
    }

    writes.push(entry);
  };

  const linked = createLinkedHosts<Host>({
    keep: (hosts) => write(ids(hosts)),
    forget: () => write("forgotten"),
  });

  linked.loaded(hostsOf(...linkedIds));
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

  return { linked, writes, refusing, answers, unlink, answer };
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
