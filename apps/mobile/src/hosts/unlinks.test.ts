import { afterEach, expect, test } from "bun:test";
import { actionMachine } from "@polaris/view-state";
import { walkMachine } from "@polaris/view-state/testing";
import { Option } from "effect";
import {
  clearUnlinks,
  closeUnlinks,
  noteOf,
  relinked,
  startUnlink,
  unlinkNotes,
  UnlinkView,
  unlinkOf,
  unlinkViewOf,
} from "./unlinks.ts";

afterEach(clearUnlinks);

const walk = walkMachine(
  actionMachine<
    { readonly name: string; readonly stillTrusting: boolean },
    { readonly name: string }
  >(),
  {
    events: [1, 2].flatMap((attempt) => [
      { type: "submit" as const, attempt },
      { type: "succeed" as const, attempt, value: { name: "Pi 4", stillTrusting: true } },
      { type: "succeed" as const, attempt, value: { name: "Pi 4", stillTrusting: false } },
      { type: "fail" as const, attempt, error: { name: "Pi 4" } },
      { type: "reset" as const },
    ]),
  }
);

test("every unlink a Host can be in: Unlinking exactly while pending, a note exactly for a failure or a Host still trusting", () => {
  for (const snapshot of walk.states) {
    const view = unlinkViewOf(snapshot);

    const trusting =
      snapshot.value === "done" &&
      Option.match(snapshot.context.value, { onNone: () => false, onSome: (v) => v.stillTrusting });

    expect(UnlinkView.$is("Unlinking")(view)).toBe(snapshot.value === "pending");
    expect(noteOf(view) !== null).toBe(snapshot.value === "failed" || trusting);
  }
});

const deferred = () => {
  const calls: Array<PromiseWithResolvers<ReadonlyArray<unknown>>> = [];

  const unlinkHost = () => {
    const call = Promise.withResolvers<ReadonlyArray<unknown>>();

    calls.push(call);

    return call.promise;
  };

  return { calls, unlinkHost };
};

test("Unlink again while one is on its way asks the Host nothing more", async () => {
  const { calls, unlinkHost } = deferred();
  const first = startUnlink("pi", "Pi 4", unlinkHost);
  const second = await startUnlink("pi", "Pi 4", unlinkHost);

  expect(calls).toHaveLength(1);
  expect(Option.isNone(second)).toBe(true);
  expect(unlinkViewOf(unlinkOf("pi"))._tag).toBe("Unlinking");
  calls[0]?.resolve([]);
  await first;
  expect(unlinkViewOf(unlinkOf("pi"))._tag).toBe("Unlinked");
});

test("one Host's 'stayed linked' note outlives another Host's unlink that succeeded", async () => {
  const pi = startUnlink("pi", "Pi 4", () => Promise.resolve([{ hostId: "pi" }]));
  const studio = startUnlink("studio", "Studio", () => Promise.resolve([]));

  await Promise.all([pi, studio]);

  expect(noteOf(unlinkViewOf(unlinkOf("pi")))).toBe(
    "Pi 4 didn't answer and stayed linked. Retry when online, or unlink in Settings → Devices on your Mac."
  );
  expect(noteOf(unlinkViewOf(unlinkOf("studio")))).toBeNull();
});

test("an unlink that throws says so, and keeps no reason", async () => {
  await startUnlink("pi", "Pi 4", () => Promise.reject(new Error("errSecInteractionNotAllowed")));

  const view = unlinkViewOf(unlinkOf("pi"));

  expect(noteOf(view)).toBe("Couldn't unlink this iPhone from Pi 4. Try again.");
  expect(JSON.stringify(unlinkOf("pi").context)).not.toContain("errSec");
});

test("closing the screen drops outcomes, but an unlink on its way still lands", async () => {
  const { calls, unlinkHost } = deferred();

  await startUnlink("studio", "Studio", () => Promise.resolve([{ hostId: "studio" }]));
  const pi = startUnlink("pi", "Pi 4", unlinkHost);

  closeUnlinks();

  expect(unlinkOf("studio").value).toBe("idle");
  calls[0]?.resolve([{ hostId: "pi" }]);
  await pi;
  expect(unlinkViewOf(unlinkOf("pi"))._tag).toBe("StillTrusting");
});

test("linking a Host again drops its earlier failure or still-trusting note, and only its own", async () => {
  const { calls, unlinkHost } = deferred();

  await startUnlink("pi", "Pi 4", () => Promise.reject(new Error("offline")));
  await startUnlink("studio", "Studio", () => Promise.resolve([{ hostId: "studio" }]));
  await startUnlink("mini", "Mini", () => Promise.resolve([{ hostId: "mini" }]));
  const rpi = startUnlink("rpi", "RPi", unlinkHost);

  relinked(["pi", "studio", "rpi"]);

  expect(unlinkViewOf(unlinkOf("pi"))._tag).toBe("Idle");
  expect(unlinkViewOf(unlinkOf("studio"))._tag).toBe("Idle");
  expect(unlinkViewOf(unlinkOf("mini"))._tag).toBe("StillTrusting");
  expect(unlinkViewOf(unlinkOf("rpi"))._tag).toBe("Unlinking");
  calls[0]?.resolve([]);
  await rpi;
});

test("the notes list each Host asked, in the order asked; closing keeps only one still on its way", async () => {
  const { calls, unlinkHost } = deferred();
  const pi = startUnlink("pi", "Pi 4", unlinkHost);
  const mac = startUnlink("mac", "Mac Studio", unlinkHost);
  const nas = startUnlink("nas", "NAS", unlinkHost);

  calls[1]?.reject(new Error("relay"));
  calls[0]?.resolve(["still trusting"]);
  await Promise.all([pi, mac]);
  const asked = unlinkNotes().map((note) => note.hostId);

  closeUnlinks();
  const afterClose = unlinkNotes();

  calls[2]?.reject(new Error("relay"));
  await nas;

  expect([asked, afterClose, unlinkNotes().map((note) => note.hostId)]).toEqual([
    ["pi", "mac"],
    [],
    ["nas"],
  ]);
});
