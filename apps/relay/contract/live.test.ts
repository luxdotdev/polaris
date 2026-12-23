import { afterEach, describe, expect, test } from "bun:test";
import {
  encodeControl,
  LivePushRequest,
  PushHeaders,
  verifyPushRequest,
  type WakeOutcome,
} from "@polaris/protocol/relay";
import { signLiveTicket, signPushTicket } from "@polaris/protocol/relay/party";
import { Schema } from "effect";
import { TestParty } from "./testing/party.ts";
import {
  type Identified,
  identify,
  type RelayConfig,
  startTestRelay,
  type TestRelay,
} from "./testing/relay.ts";
import { stillWaiting } from "../../../tooling/test/stillWaiting.ts";

const TOKEN = "b2".repeat(40);

const SECRET = "live-test-secret-0123456789abcdef0123";

const SLICE = "c2VhbGVkLXNsaWNlLXRoZS1yZWxheS1jYW5ub3QtcmVhZA";

const OTHER_SLICE = "YW5vdGhlci1ob3N0cy1zZWFsZWQtc2xpY2U";

const decodeLive = Schema.decodeUnknownSync(Schema.fromJsonString(LivePushRequest));

/** Polls until `check` holds. */
const until = async (check: () => boolean, what: string) => {
  const arrived = stillWaiting(() => what);

  while (!check()) await Bun.sleep(10);

  arrived();
};

describe("through the relay", () => {
  let relay: TestRelay;
  let service: ReturnType<typeof Bun.serve> | null = null;

  afterEach(async () => {
    void service?.stop(true);
    service = null;
    await relay.stop();
  });

  /** A push service answering `outcome`, once `answer` resolves. */
  const withService = (
    outcome: WakeOutcome,
    config: Partial<RelayConfig> = {},
    answer: Promise<void> = Promise.resolve()
  ) => {
    const received: Array<{ body: LivePushRequest; verified: boolean }> = [];

    service = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const body = await request.text();
        const header = (name: string) => request.headers.get(name) ?? "";

        const verified = await verifyPushRequest(
          SECRET,
          {
            method: "POST",
            path: new URL(request.url).pathname,
            timestamp: header(PushHeaders.timestamp),
            nonce: header(PushHeaders.nonce),
            body,
          },
          header(PushHeaders.signature)
        );

        received.push({ body: decodeLive(body), verified });
        await answer;

        return Response.json({ outcome }, { status: outcome === "unregistered" ? 410 : 200 });
      },
    });

    relay = startTestRelay({
      push: { url: `http://127.0.0.1:${service.port}/api/push`, secret: SECRET },
      ...config,
    });

    return received;
  };

  const frame = (
    device: Identified,
    host: TestParty,
    ticket = signLiveTicket,
    {
      token = TOKEN,
      ...more
    }: {
      readonly slice?: string | null;
      readonly alert?: boolean;
      readonly token?: string;
    } = {}
  ) =>
    encodeControl({
      t: "live",
      peer: device.address,
      token,
      environment: "sandbox",
      ticket: ticket(device.identity, host.address ?? device.address, "sandbox", token),
      slice: SLICE,
      active: true,
      alert: false,
      ...more,
    });

  test("a host's slice reaches the push service as a signed liveactivity request, and the logs nothing", async () => {
    const received = withService("sent");
    const device = await identify();
    const host = await TestParty.connect(relay.url, "host", { peers: [device.address] });

    const before = Math.floor(Date.now() / 1000);
    host.sendText(frame(device, host));
    await until(() => received.length > 0, "the push");
    const sentAt = received[0]?.body.live.timestamp ?? 0;

    expect(sentAt).toBeGreaterThanOrEqual(before);
    expect(sentAt).toBeLessThanOrEqual(Date.now() / 1000);
    expect(received).toEqual([
      {
        body: {
          token: TOKEN,
          environment: "sandbox",
          live: {
            event: "update",
            timestamp: sentAt,
            state: { v: 1, slices: [SLICE] },
            alert: false,
          },
        },
        verified: true,
      },
    ]);
    await until(() => relay.events.some((e) => e.event === "relay.live"), "the push's log line");
    await host.close();
    const logged = JSON.stringify(relay.events);

    for (const secret of [TOKEN, SLICE, ...device.secrets]) expect(logged).not.toContain(secret);
  });

  test("a host that disconnects leaves the activity after the grace; the next update goes without it", async () => {
    const received = withService("sent", { liveHostGoneMs: 0, wakeBurst: 10_000 });
    const device = await identify();
    const gone = await TestParty.connect(relay.url, "host", { peers: [device.address] });
    const stays = await TestParty.connect(relay.url, "host", { peers: [device.address] });

    gone.sendText(frame(device, gone));
    await until(() => received.length > 0, "the first push");
    expect(received[0]?.body.live.state.slices).toEqual([SLICE]);
    await gone.close();

    // Nothing tells when the grace (here 0 ms) has run out, so alerts, which go at once, ask.
    await until(() => {
      stays.sendText(frame(device, stays, signLiveTicket, { slice: OTHER_SLICE, alert: true }));

      return received.some(({ body }) => body.live.state.slices.join() === OTHER_SLICE);
    }, "an update without the host that left");
    await stays.close();
  });

  test("a push ticket isn't a live ticket: the host hears live-gone and nothing is sent", async () => {
    const received = withService("sent");
    const device = await identify();
    const host = await TestParty.connect(relay.url, "host", { peers: [device.address] });

    host.sendText(frame(device, host, signPushTicket));

    expect(await host.control("live-gone")).toEqual({
      t: "live-gone",
      token: TOKEN,
      outcome: "unlinked",
    });
    expect(received).toEqual([]);
    await host.close();
  });

  test("a host that rotates tokens, leaving each, is held to its update budget, and an alert still goes", async () => {
    const received = withService("sent", { liveUpdatesPerMinute: 1, liveUpdateBurst: 2 });
    const device = await identify();
    const host = await TestParty.connect(relay.url, "host", { peers: [device.address] });

    for (let n = 0; n < 20; n++) {
      const token = n.toString(16).padStart(80, "c");
      host.sendText(frame(device, host, signLiveTicket, { token }));
      host.sendText(frame(device, host, signLiveTicket, { token, slice: null }));
    }

    host.sendText(frame(device, host, signLiveTicket, { alert: true }));
    const pushes = () => relay.events.filter((e) => e.event === "relay.live");
    await until(() => pushes().some((e) => e.alert), "the alert");
    await until(() => pushes().length >= 3, "the updates within the budget");

    expect(received.filter(({ body }) => !body.live.alert)).toHaveLength(2);
    expect(received.filter(({ body }) => body.live.alert)).toHaveLength(1);
    await host.close();
  });

  test("when APNs no longer knows the token, every host in the activity hears live-gone", async () => {
    const { promise: answer, resolve: answerNow } = Promise.withResolvers<void>();
    const received = withService("unregistered", {}, answer);
    const device = await identify();
    const studio = await TestParty.connect(relay.url, "host", { peers: [device.address] });
    const laptop = await TestParty.connect(relay.url, "host", { peers: [device.address] });

    studio.sendText(frame(device, studio));
    await until(() => received.length > 0, "the push");
    laptop.sendText(frame(device, laptop));
    // The relay answers in order, so once it answers this the laptop is in the activity too.
    laptop.sendRecord(laptop.address ?? device.address, new Uint8Array());
    await laptop.control("unreachable");
    answerNow();

    expect((await studio.control("live-gone")).outcome).toBe("unregistered");
    expect((await laptop.control("live-gone")).outcome).toBe("unregistered");
    expect(received).toHaveLength(1);
    await Promise.all([studio.close(), laptop.close()]);
  });
});
