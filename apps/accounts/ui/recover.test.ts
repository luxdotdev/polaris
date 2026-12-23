import { describe, expect, test } from "bun:test";
import type { Authenticator } from "./ceremony.ts";
import { createController } from "./controller.ts";
import {
  dismissedAuthenticator,
  fakeApi,
  RECOVERY_CODE,
  type Scenario,
  willingAuthenticator,
} from "./fake.testing.ts";
import { Recovery } from "./flows.ts";
import { renderScreen } from "./render.ts";
import type { Fetch } from "./request.ts";
import { Page } from "./route.ts";

/** Recovery against the fake `/v1`, with time and the poll's sleeps in the test's hands. */
const recovering = (
  scenario: Scenario = "locked",
  authenticator: Authenticator = willingAuthenticator
) => {
  let now = new Date("2026-12-16T09:40:00.000Z");
  const api = fakeApi(scenario, () => now);
  const sleeping: Array<() => void> = [];
  let slept = Promise.withResolvers<void>();
  let flow = Promise.resolve();
  const asked: Array<string> = [];

  const fetch: Fetch = (input, init) => {
    asked.push(input);

    return api(new Request(`https://auth.example${input}`, init));
  };

  const controller = createController({
    fetch,
    authenticator,
    page: Page.Recover(),
    deviceName: "Safari, macOS",
    navigate: () => undefined,
    changed: () => undefined,
    now: () => now,
    sleep: () =>
      new Promise<void>((wake) => {
        sleeping.push(wake);
        slept.resolve();
      }),
  });

  /** Runs until the recovery waits out a poll interval, or its flow has ended. */
  const untilIdle = async (go: () => void) => {
    slept = Promise.withResolvers();
    go();
    await Promise.race([slept.promise, flow]);
  };

  /** One poll interval passes. */
  const tick = () =>
    untilIdle(() => {
      for (const wake of sleeping.splice(0)) wake();
    });

  const screen = () =>
    renderScreen({
      page: Page.Recover(),
      server: "Polaris Cloud",
      clock: { now, timeZone: "UTC" },
      ...controller.view(),
    }).text;

  const started = async () => {
    await controller.start();
    await untilIdle(() => {
      flow = controller.flow("recover-start");
    });
  };

  return {
    api,
    asked,
    controller,
    screen,
    started,
    tick,
    recovery: () => controller.view().recovery,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
};

const statusAsks = (asked: ReadonlyArray<string>) =>
  asked.filter((path) => path.endsWith("/recovery-status")).length;

describe("passkey recovery", () => {
  test("the offer says what recovery removes before anything starts", async () => {
    const { controller, screen } = recovering();
    await controller.start();

    expect(screen()).toContain("Lost every passkey?");
    expect(screen()).toContain("Every passkey on this account is removed");
    expect(screen()).toContain(
      "Every browser signed in to this account is signed out, this one too"
    );
    expect(screen()).toContain("for @rvale");
  });

  test("the code waits for a Desktop App, and once approved the new passkey replaces every old one", async () => {
    const { api, controller, screen, started, tick, recovery } = recovering("full");
    await started();

    expect(Recovery.$is("Waiting")(recovery())).toBe(true);
    expect(screen()).toContain(`${RECOVERY_CODE.slice(0, 5)} ${RECOVERY_CODE.slice(5)}`);
    expect(screen()).toContain("Waiting for approval · expires 09:50");

    await tick();
    expect(Recovery.$is("Waiting")(recovery())).toBe(true);

    api.approveRecoveries();
    await tick();
    expect(Recovery.$is("Approved")(recovery())).toBe(true);

    await controller.flow("recover-add");

    expect(recovery()).toEqual(Recovery.Recovered());
    expect(api.passkeys().map((p) => p.passkeyId)).toEqual(["pk-recovered"]);
    expect(screen()).toContain("Every old passkey was removed and every browser was signed out");
    expect(screen()).toContain('href="/account/sign-in"');
  });

  test("a dismissed passkey sheet keeps the approval: the next try still recovers", async () => {
    const authenticator = { ...dismissedAuthenticator };
    const flow = recovering("locked", authenticator);
    await flow.started();
    flow.api.approveRecoveries();
    await flow.tick();

    await flow.controller.flow("recover-add");

    const after = flow.recovery();
    expect(Recovery.$is("Approved")(after) && after.reason).toBe(
      "The passkey step was cancelled or timed out. Try again when you're ready."
    );

    Object.assign(authenticator, willingAuthenticator);
    await flow.controller.flow("recover-add");

    expect(flow.recovery()).toEqual(Recovery.Recovered());
  });

  test("a passkey the server refuses spends the approval and asks for a new recovery", async () => {
    const flow = recovering("refusing-passkey");
    await flow.started();
    flow.api.approveRecoveries();
    await flow.tick();
    await flow.controller.flow("recover-add");

    expect(Recovery.$is("Used")(flow.recovery())).toBe(true);
    expect(flow.screen()).toContain("that used up the approval");
    expect(flow.screen()).toContain("Start a new recovery");
  });

  test("past its ten minutes the code reads as expired and nothing more is asked", async () => {
    const flow = recovering();
    await flow.started();
    await flow.tick();
    const asks = statusAsks(flow.asked);
    flow.advance(10 * 60_000);
    await flow.tick();
    await flow.tick();

    expect(flow.recovery()).toEqual(Recovery.Expired());
    expect(asks).toBe(1);
    expect(statusAsks(flow.asked)).toBe(asks);
    expect(flow.screen()).toContain("This code expired");
  });

  test("a code the server no longer knows before it lapses reads as used", async () => {
    const flow = recovering();
    await flow.started();
    // Another start from this sign-in is the fourth: the server forgets nothing, so spend it here.
    flow.api.approveRecoveries();

    const other = await flow.api(
      new Request("https://auth.example/v1/account/passkeys/recover", {
        method: "POST",
        body: "{}",
      })
    );

    expect(other.ok).toBe(true);
    await flow.tick();

    expect(flow.recovery()).toEqual(Recovery.Used({ reason: null }));
    expect(flow.screen()).toContain("This code can&#39;t be used any more");
  });

  test("cancelling the wait goes back to the offer, and a late approval doesn't move it", async () => {
    const flow = recovering();
    await flow.started();
    await flow.controller.flow("recover-cancel");
    flow.api.approveRecoveries();
    await flow.tick();

    expect(flow.recovery()).toEqual(Recovery.Offer());
  });

  test("with no bound host, too many starts, or signed out, it says which", async () => {
    const unbound = recovering("unbound");
    await unbound.started();
    expect(unbound.recovery()).toEqual(Recovery.Unavailable());
    expect(unbound.screen()).toContain("no Host is bound now");

    const busy = recovering();

    for (const _ of [1, 2, 3]) {
      await busy.started();
      await busy.controller.flow("recover-cancel");
    }

    await busy.started();
    expect(busy.recovery()).toEqual(Recovery.Limited());
    expect(busy.screen()).toContain("Three were started in the last ten minutes");

    const out = recovering("signed-out");
    await out.started();
    expect(out.screen()).toContain("You&#39;re signed out");
  });
});
