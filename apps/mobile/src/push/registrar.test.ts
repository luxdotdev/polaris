import { expect, test } from "bun:test";
import { createRegistrar } from "./registrar.ts";

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Compared by identity: one per connection. */
type Connection = Readonly<Record<string, never>>;

/** A registrar for one Host whose registrations each wait for `answer`. */
const registering = () => {
  const registrar = createRegistrar();
  const sent = new Array<{ readonly as: string; readonly answer: (taken: boolean) => void }>();

  const want = (as: string, connection: Connection) =>
    registrar.want({
      hostId: "studio",
      connection,
      as,
      send: () => {
        const done = Promise.withResolvers<void>();

        sent.push({
          as,
          answer: (taken) => (taken ? done.resolve() : done.reject(new Error("refused"))),
        });

        return done.promise;
      },
    });

  return { want, sent, said: () => sent.map(({ as }) => as) };
};

test.each([true, false])(
  "a newer registration waits for the one in flight, taken or not (%p), and only the newest goes",
  async (taken) => {
    const { want, sent, said } = registering();
    const connection = {};

    want("old", connection);
    want("newer", connection);
    want("newest", connection);
    expect(said()).toEqual(["old"]);

    sent[0]?.answer(taken);
    await settled();
    expect(said()).toEqual(["old", "newest"]);
  }
);

test("a new connection registers at once, whatever the old one never answered", async () => {
  const { want, sent, said } = registering();
  const connection = {};

  want("same", {});
  want("same", connection);
  expect(said()).toEqual(["same", "same"]);

  // The old connection's failure says nothing of the new one's registration.
  sent[1]?.answer(true);
  sent[0]?.answer(false);
  await settled();
  want("same", connection);
  expect(said()).toEqual(["same", "same"]);
});

test("one the Host took isn't sent again; one it refused is", async () => {
  const { want, sent, said } = registering();
  const connection = {};

  want("key", connection);
  sent[0]?.answer(false);
  await settled();
  want("key", connection);
  sent[1]?.answer(true);
  await settled();
  want("key", connection);

  expect(said()).toEqual(["key", "key"]);
});
