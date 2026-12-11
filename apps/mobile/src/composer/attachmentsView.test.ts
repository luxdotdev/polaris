import { describe, expect, test } from "bun:test";
import { Attachment, AttachmentId } from "@polaris/protocol";
import { combinations, forEveryCombination } from "@polaris/view-state/testing";
import { type AttachmentStore, attachmentStore, type Picked, stagedIds } from "./attach.ts";
import { AttachmentsView, attachmentsOf, attachmentsViewOf } from "./attachmentsView.ts";

const attachment = (name: string) =>
  Attachment.make({
    id: AttachmentId.make(`att-${name}`),
    name,
    mimeType: "text/plain",
    size: 94,
    hostPath: `/home/me/.polaris/staging/${name}`,
    width: null,
    height: null,
  });

const picked = (name: string): Picked => ({
  uri: `file:///tmp/${name}`,
  name,
  mimeType: "text/plain",
  size: null,
  isImage: false,
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const CHIPS = ["none", "staging", "staged", "failed", "staged and staging"] as const;

type Held = (typeof CHIPS)[number];

/** A store holding `held`: staged chips come back from the Host, one stays on its way. */
const storeHolding = async (held: Held): Promise<AttachmentStore> => {
  const store = attachmentStore((pick) =>
    pick.name === "broken.txt"
      ? Promise.reject(new Error("too large"))
      : new Promise<Attachment>(() => undefined)
  );

  if (held === "staged" || held === "staged and staging") store.restore([attachment("notes.txt")]);

  if (held === "staging" || held === "staged and staging") store.add([picked("shot.txt")]);

  if (held === "failed") store.add([picked("broken.txt")]);
  await settled();

  return store;
};

const DOMAINS = {
  place: ["none", "set"],
  host: ["live", "away"],
  stages: [false, true],
  held: CHIPS,
} as const;

describe("a composer's attachments, by place, Host and chips", () => {
  test("a staged chip rides with what is sent wherever there is a place, live Host or away (17-5)", async () => {
    const stores = new Map<string, AttachmentStore>();

    for (const combination of combinations(DOMAINS))
      stores.set(JSON.stringify(combination), await storeHolding(combination.held));

    forEveryCombination(DOMAINS, (combination) => {
      const store = stores.get(JSON.stringify(combination)) ?? null;
      const view = attachmentsViewOf(combination);
      const shown = attachmentsOf(view, store, store?.chips() ?? [], () => undefined);
      const staged = stagedIds(store?.chips() ?? []);

      const carries =
        combination.place === "set" && (combination.host === "away" || combination.stages);

      const sent = shown.submission();

      expect(sent.ids).toEqual(carries ? staged : []);
      expect(shown.ids).toEqual(sent.ids);
      // Send waits for a chip still on its way, also while the Host is away.
      expect(shown.staging).toBe(carries && combination.held.endsWith("staging"));
      sent.done();
      // Taken: its chips go, so they never come back on reconnect; one still staging stays.
      expect(stagedIds(store?.chips() ?? [])).toEqual(carries ? [] : staged);
    });
  });

  test("Attach shows on a live Host that stages, and while away only beside chips it staged", () => {
    forEveryCombination(
      { place: DOMAINS.place, host: DOMAINS.host, stages: DOMAINS.stages },
      (combination) => {
        const tag = attachmentsViewOf(combination)._tag;

        if (combination.place === "none") expect(tag).toBe("Off");
        else if (combination.host === "away") expect(tag).toBe("Away");
        else expect(tag).toBe(combination.stages ? "Ready" : "Off");
      }
    );
  });

  test("a Host that goes away keeps the chips on screen; with none there is no Attach", async () => {
    const held = await storeHolding("staged");
    const empty = await storeHolding("none");
    const away = AttachmentsView.Away();

    expect(attachmentsOf(away, held, held.chips(), () => undefined).input?.chips).toHaveLength(1);
    expect(attachmentsOf(away, empty, empty.chips(), () => undefined).input).toBeNull();
  });
});
