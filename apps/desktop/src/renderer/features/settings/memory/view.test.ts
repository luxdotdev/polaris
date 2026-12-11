/** Settings → Memory's Host card (12-15): the view over every input. */
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import {
  canWrite,
  hostMemoryViewOf,
  HostMemoryView,
  type HostMemoryInput,
  needsHosts,
  showsFiles,
} from "./view.ts";

const DOMAINS = {
  connected: [false, true],
  supported: [false, true],
  denied: [false, true],
  access: ["unknown", "held", "other"],
  setting: ["loading", "failed", "off", "on"],
  last: ["none", "off", "on"],
} satisfies { [K in keyof HostMemoryInput]: ReadonlyArray<HostMemoryInput[K]> };

test("the files show only when a value read from this Host says the pilot is on", () => {
  forEveryCombination(DOMAINS, (input) => {
    if (showsFiles(hostMemoryViewOf(input)))
      expect(input.setting === "on" || input.last === "on").toBe(true);
  });
});

test("'the last loaded view' is offered exactly when files show while the Host is away", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = hostMemoryViewOf(input);

    expect(HostMemoryView.$is("Offline")(view) && view.files).toBe(
      !input.connected && showsFiles(view)
    );
  });
});

test("reading the setting again never unmounts the files a settled 'on' showed", () => {
  forEveryCombination(DOMAINS, (input) => {
    const settled = hostMemoryViewOf(input);
    const rereading = hostMemoryViewOf({ ...input, setting: "loading", last: "on" });

    if (input.setting === "on" && showsFiles(settled)) expect(showsFiles(rereading)).toBe(true);
  });
});

test("the switch is writable exactly on a live, allowed Host with a settled value", () => {
  forEveryCombination(DOMAINS, (input) => {
    const allowed = input.connected && input.supported && !input.denied && input.access === "held";

    expect(canWrite(hostMemoryViewOf(input))).toBe(
      allowed && (input.setting === "on" || input.setting === "off")
    );
  });
});

test("a refusal wins over everything, and Open hosts shows exactly when refused or away", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = hostMemoryViewOf(input);

    if (input.denied) expect(view._tag).toBe("Refused");
    expect(needsHosts(view)).toBe(input.denied || !input.connected);
  });
});
