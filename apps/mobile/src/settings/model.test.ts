import { describe, expect, test } from "bun:test";
import { developerModeLine, hostsLine, lightStatus } from "./model.ts";

const host = (name: string, state: "connected" | "reconnecting" | "offline" | "needs-attention") =>
  ({ name, state }) as const;

describe("the Hosts row's line", () => {
  test("names two Hosts, counts the rest and flags one reconnecting (MX-G)", () => {
    expect(
      hostsLine([
        host("vega-studio", "connected"),
        host("attic-rpi", "connected"),
        host("ci-box", "reconnecting"),
        host("vm", "connected"),
      ])
    ).toEqual({ names: "vega-studio, attic-rpi", more: "+ 2", note: "1 reconnecting" });
  });

  test("a single healthy Host has no note and no count", () => {
    expect(hostsLine([host("vega-studio", "connected")])).toEqual({
      names: "vega-studio",
      more: null,
      note: null,
    });
  });

  test("needs attention outranks offline", () => {
    expect(
      hostsLine([host("a", "offline"), host("b", "needs-attention"), host("c", "offline")]).note
    ).toBe("1 needs attention");
  });

  test("a tailnet name is cut to its machine name; an address stays whole", () => {
    expect(
      hostsLine([
        host("ada-vega-studio.tail0000.ts.net", "connected"),
        host("192.168.1.20", "connected"),
      ]).names
    ).toBe("ada-vega-studio, 192.168.1.20");
  });

  test("no Hosts says so", () => {
    expect(hostsLine([]).names).toBe("No hosts yet");
  });
});

describe("the Developer Mode row's line", () => {
  test("shows the stored setting, with no host yet saying where it is set", () => {
    expect(developerModeLine([])).toBe("Set in Polaris on your computer");
    expect(developerModeLine([{ stored: true, effective: true }])).toBe(
      "On · set in Polaris on your computer"
    );
  });

  test("a host on only through Polaris Dev's lease says it is on for dev builds", () => {
    expect(
      developerModeLine([
        { stored: false, effective: true },
        { stored: false, effective: false },
      ])
    ).toBe("On for dev builds (1 of 2 hosts)");
    expect(developerModeLine([{ stored: false, effective: false }])).toBe("Off");
  });
});

describe("the Light card's note", () => {
  test.each([
    ["system", "System · by day"],
    ["light", "Always"],
    ["dark", "Not in use"],
  ] as const)("says when light shows under %s", (source, note) => {
    expect(lightStatus(source)).toBe(note);
  });
});
