import { expect, test } from "bun:test";
import { HOME_LINK, sessionLink } from "../widgets/links.ts";
import { intentOf } from "./intent.ts";

const thread = { screen: "thread", hostId: "mac/studio 1", sessionId: "s1" } as const;

test("a session widget's link that launches the app is its thread's path", () => {
  expect(intentOf(sessionLink(thread.hostId, thread.sessionId), true)).toEqual({
    kind: "path",
    path: "/thread/mac%2Fstudio%201/s1",
  });
});

test("the same link with the app running opens the thread over Sessions", () => {
  expect(intentOf(sessionLink(thread.hostId, thread.sessionId), false)).toEqual({
    kind: "open",
    route: thread,
  });
});

test("the Home widget's link opens Sessions: its path at launch, a reset when running", () => {
  expect(intentOf(HOME_LINK, true)).toEqual({ kind: "path", path: "/" });
  expect(intentOf(HOME_LINK, false)).toEqual({ kind: "open", route: { screen: "tabs" } });
});

test("a link in our scheme that names nothing launches into Sessions, not the router's not-found", () => {
  expect(intentOf("polaris://session/only-a-host", true)).toEqual({ kind: "path", path: "/" });
});

test.each([
  "polaris://dev/theme/moonlit",
  "polaris://dev/motion/reduced",
  "polaris://dev/sheet",
  "polaris://session/only-a-host",
])("%s with the app running leaves the screen in front where it is", (url) => {
  expect(intentOf(url, false)).toEqual({ kind: "stay" });
});

test.each(["polaris:///", "/", "/settings/hosts"])("%s is left to the router", (path) => {
  expect(intentOf(path, true)).toEqual({ kind: "path", path });
});
