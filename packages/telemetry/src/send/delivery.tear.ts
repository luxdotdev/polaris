import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TelemetryTiers } from "@polaris/protocol";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { intersectTiers } from "../consent.ts";
import { createDelivery } from "./delivery.ts";
import { base, hourMs } from "./queue.testing.ts";
import { ALL_TIERS, fullDraft, heldWith, noIdentity, savedTiers } from "./withdrawal.testing.ts";

type Tier = keyof TelemetryTiers;

type Act =
  | { readonly op: "toggle"; readonly tier: Tier }
  /** One tick: its hour's data is collected, and `blink` turns a tier off and on meanwhile. */
  | { readonly op: "tick"; readonly blink: Tier | null; readonly writeFails: boolean }
  | { readonly op: "restart" };

interface Hour {
  readonly hour: number;
  readonly tiers: TelemetryTiers;
  /** False while a failed write leaves it only in memory. */
  readonly saved: boolean;
}

interface Snap {
  readonly expected: string;
  readonly onDisk: string;
}

const TIERS: ReadonlyArray<Tier> = ["usageMetrics", "crashReports", "cpuProfiles"];

const without = (tiers: TelemetryTiers, tier: Tier): TelemetryTiers => ({
  ...tiers,
  [tier]: false,
});

const openApp = () => {
  const root = mkdtempSync(join(tmpdir(), "polaris-delivery-tear-"));
  const queuePath = join(root, "reports.json");
  const aside = `${queuePath}.aside`;
  let consent = ALL_TIERS;
  let hour = -1;
  let hours: ReadonlyArray<Hour> = [];

  const open = () =>
    createDelivery(
      { queuePath, identity: noIdentity, now: () => base + (hour + 1) * hourMs },
      heldWith(consent)
    );

  let delivery = open();

  const setConsent = (next: TelemetryTiers) => {
    hours = hours.map((kept) => ({ ...kept, tiers: intersectTiers(kept.tiers, next) }));
    consent = next;
    delivery.updateConsent(heldWith(next));
  };

  const tick = async (blink: Tier | null, writeFails: boolean) => {
    hour++;
    const index = hour;
    let collected = false;

    const ticked = delivery.tick({
      collect: async () => {
        collected = true;
        hours = [...hours, { hour: index, tiers: consent, saved: false }];

        if (blink !== null && consent[blink]) {
          const restore = consent;
          setConsent(without(restore, blink));
          setConsent(restore);
        }

        if (writeFails) {
          // A directory in the queue file's place makes its atomic rename fail.
          if (existsSync(queuePath)) renameSync(queuePath, aside);
          mkdirSync(queuePath);
        }

        return [fullDraft(index)];
      },
    });

    const failed = await ticked.then(
      () => false,
      () => true
    );

    if (writeFails && collected) {
      rmSync(queuePath, { recursive: true });

      if (existsSync(aside)) renameSync(aside, queuePath);
    }

    if (collected && !failed) hours = hours.map((kept) => ({ ...kept, saved: true }));
  };

  return {
    act: async (action: Act) => {
      if (action.op === "toggle") setConsent({ ...consent, [action.tier]: !consent[action.tier] });
      else if (action.op === "tick") await tick(action.blink, action.writeFails);
      else {
        delivery.stop();
        hours = hours.filter((kept) => kept.saved);
        delivery = open();
      }

      return null;
    },
    observe: (): Snap => ({
      // Errors go out only beside Usage Metrics, and an hour with neither tier is gone.
      expected: JSON.stringify(
        hours.flatMap(({ hour: at, tiers, saved }) =>
          saved && (tiers.usageMetrics || tiers.cpuProfiles)
            ? [{ hour: at, ...tiers, crashReports: tiers.usageMetrics && tiers.crashReports }]
            : []
        )
      ),
      onDisk: JSON.stringify(savedTiers(queuePath)),
    }),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
};

const deliveryHost = host<ReturnType<typeof openApp>, Act, null, Snap>({
  open: openApp,
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
});

export default test<Act, null, { delivery: typeof deliveryHost }>({
  id: "telemetry-delivery-consent",
  maxSteps: 14,
  hosts: { delivery: deliveryHost },
  state: () => null,
  choices(): Choice<Act>[] {
    return [
      ...TIERS.map((tier) => choice<Act>({ op: "toggle", tier }, 2)),
      choice<Act>({ op: "tick", blink: null, writeFails: false }, 5),
      choice<Act>({ op: "tick", blink: null, writeFails: true }, 2),
      ...TIERS.map((blink) => choice<Act>({ op: "tick", blink, writeFails: false }, 1)),
      choice<Act>({ op: "restart" }, 1),
    ];
  },
  act(w, action) {
    w.hosts.delivery.send(action);
  },
  check(w) {
    const { expected, onDisk } = w.snapshots.delivery;

    assert(
      onDisk === expected,
      "queue-holds-exactly-what-stayed-consented",
      `queue has ${onDisk}, expected ${expected}`
    );
  },
});
