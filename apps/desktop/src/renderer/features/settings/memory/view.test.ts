/** Settings → Memory's Host card (12-15): the view over every input, each tag both ways. */
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import {
  canRead,
  canWrite,
  hostMemoryViewOf,
  HostMemoryView,
  type HostMemoryInput,
  needsHosts,
  SettingRead,
  showsFiles,
  showsWriteFailure,
} from "./view.ts";

const MESSAGE = "Couldn’t reach the host. Refresh before trying again.";

const FAILED = SettingRead.Failed({ message: MESSAGE });

const LOADING = SettingRead.Loading();

const DOMAINS = {
  connected: [false, true],
  supported: [false, true],
  denied: [false, true],
  access: ["unknown", "held", "other"],
  setting: [LOADING, SettingRead.Off(), SettingRead.On(), FAILED],
  last: ["none", "off", "on"],
} satisfies { [K in keyof HostMemoryInput]: ReadonlyArray<HostMemoryInput[K]> };

/** The Host answers this app for shared memory on this connection. */
const allowed = (input: HostMemoryInput) =>
  input.connected && input.supported && !input.denied && input.access === "held";

const loading = SettingRead.$is("Loading");

/** What the pilot reads as, settled or carried through a re-read; null before any value. */
const pilot = ({ setting, last }: HostMemoryInput) => {
  if (SettingRead.$is("On")(setting)) return "on";

  if (SettingRead.$is("Off")(setting)) return "off";

  return loading(setting) && last !== "none" ? last : null;
};

test("each view shows for exactly its own inputs", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = hostMemoryViewOf(input);
    const live = !input.denied && input.connected;

    expect(HostMemoryView.$is("Refused")(view)).toBe(input.denied);
    expect(HostMemoryView.$is("Offline")(view)).toBe(!input.denied && !input.connected);
    expect(HostMemoryView.$is("OlderDaemon")(view)).toBe(live && !input.supported);
    expect(HostMemoryView.$is("CheckingAccess")(view)).toBe(
      live && input.supported && input.access === "unknown"
    );
    expect(HostMemoryView.$is("NoAccess")(view)).toBe(
      live && input.supported && input.access === "other"
    );
    expect(HostMemoryView.$is("ReadFailed")(view)).toBe(
      allowed(input) && SettingRead.$is("Failed")(input.setting)
    );
    expect(HostMemoryView.$is("Reading")(view)).toBe(
      allowed(input) && loading(input.setting) && input.last === "none"
    );
    expect(HostMemoryView.$is("On")(view)).toBe(allowed(input) && pilot(input) === "on");
    expect(HostMemoryView.$is("Off")(view)).toBe(allowed(input) && pilot(input) === "off");
  });
});

test("each view carries its own payload: the files kept, a re-read, the read's failure", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = hostMemoryViewOf(input);

    if (HostMemoryView.$is("Offline")(view))
      expect(view.files).toBe(input.last === "on" && input.access !== "other");

    if (HostMemoryView.$is("On")(view) || HostMemoryView.$is("Off")(view))
      expect(view.rereading).toBe(loading(input.setting));

    if (HostMemoryView.$is("ReadFailed")(view)) expect(view.message).toBe(MESSAGE);
  });
});

test("the files show exactly when the pilot reads on here, or was on in the last view of a Host away that still allows this app", () => {
  forEveryCombination(DOMAINS, (input) => {
    const away = !input.denied && !input.connected && input.access !== "other";

    expect(showsFiles(hostMemoryViewOf(input))).toBe(
      (allowed(input) && pilot(input) === "on") || (away && input.last === "on")
    );
  });
});

test("the files read live exactly while the pilot reads on here, re-read included", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(canRead(hostMemoryViewOf(input))).toBe(allowed(input) && pilot(input) === "on");
  });
});

test("the switch is writable exactly on a live, allowed Host with a settled value", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(canWrite(hostMemoryViewOf(input))).toBe(
      allowed(input) && !loading(input.setting) && !SettingRead.$is("Failed")(input.setting)
    );
  });
});

test("a write failure shows exactly beside a value it was about", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(showsWriteFailure(hostMemoryViewOf(input))).toBe(
      allowed(input) && pilot(input) !== null
    );
  });
});

test("Open hosts shows exactly when refused or away, never for an older Daemon or missing access", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(needsHosts(hostMemoryViewOf(input))).toBe(input.denied || !input.connected);
  });
});
