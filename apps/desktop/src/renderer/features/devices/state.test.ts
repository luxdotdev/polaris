import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { HostView } from "../../../shared/api.ts";
import { host, route } from "./fixture.testing.ts";
import { type HostAnswer, hostRelayOf, linkedBodyOf } from "./model.ts";

const STATES: ReadonlyArray<HostView["status"]["state"]> = [
  "connected",
  "reconnecting",
  "offline",
  "needs-attention",
];

const ANSWERS: ReadonlyArray<"none" | "failed" | "ready"> = ["none", "failed", "ready"];

const on = await route("on");

const relayFor = (input: {
  readonly state: HostView["status"]["state"];
  readonly capable: boolean;
  readonly answer: "none" | "failed" | "ready";
  readonly sameEpoch: boolean;
}) => {
  const seen = host("studio", "Vega Studio", input.state, input.capable ? ["linked-devices"] : []);
  const epoch = input.sameEpoch ? seen.status.epoch : seen.status.epoch - 1;

  const answers: Record<typeof input.answer, HostAnswer | undefined> = {
    none: undefined,
    failed: { epoch, answer: { kind: "failed", message: "refused" } },
    ready: { epoch, answer: { kind: "ready", route: on, devices: [] } },
  };

  return hostRelayOf(seen, answers[input.answer]);
};

const relayDomains = {
  state: STATES,
  capable: [true, false],
  answer: ANSWERS,
  sameEpoch: [true, false],
};

test("a host reads offline exactly when the roster says it isn't connected, whatever it answered", () => {
  forEveryCombination(relayDomains, (input) => {
    expect(relayFor(input).kind === "offline").toBe(input.state !== "connected");
  });
});

test("a host's answer shows exactly when it came on the connection the roster has now", () => {
  forEveryCombination(relayDomains, (input) => {
    const { kind } = relayFor(input);
    const current = input.state === "connected" && input.capable && input.sameEpoch;

    expect(kind === "ready").toBe(current && input.answer === "ready");
    expect(kind === "failed").toBe(current && input.answer === "failed");
    expect(kind === "loading").toBe(
      input.state === "connected" && input.capable && (input.answer === "none" || !input.sameEpoch)
    );
  });
});

test("Linked devices says to turn the relay on exactly when no device, no link open and no host can link", () => {
  forEveryCombination(
    { devices: [0, 1], canLink: [true, false], linking: [true, false] },
    (input) => {
      const body = linkedBodyOf(input);

      expect(body === "list").toBe(input.devices > 0);
      expect(body === "turn-relay-on").toBe(
        input.devices === 0 && !input.linking && !input.canLink
      );
      expect(body === "link-one").toBe(input.devices === 0 && !input.linking && input.canLink);
    }
  );
});
