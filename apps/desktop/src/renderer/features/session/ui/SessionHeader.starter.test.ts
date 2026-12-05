import { expect, test } from "bun:test";
import { Starter } from "@polaris/protocol";
import { remoteStarterLabel, startedBy } from "./SessionHeader.tsx";

const claude = Starter.cases.RemoteAgent.make({
  clientId: "https://claude.ai/oauth/polaris-client.json",
  name: "Claude",
});

test("a remote agent's session says who started it, with where its name comes from", () => {
  expect(remoteStarterLabel(claude)).toBe("from Claude");
  expect(startedBy(claude)).toBe("Started by remote agent Claude (claude.ai)");
});

test("sessions the user started carry no remote starter", () => {
  expect(remoteStarterLabel(Starter.cases.User.make({}))).toBeNull();
  expect(remoteStarterLabel(Starter.cases.Cli.make({}))).toBeNull();
});
