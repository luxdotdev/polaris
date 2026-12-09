import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";

import { Popover } from "../ui/popover";
import { InstrumentCard, InstrumentPopoverContent, Kicker } from "./instrument-card";
import { SettingsCard, SettingsWell } from "./settings";

afterEach(cleanup);

const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`);

describe("InstrumentCard", () => {
  test("only the body scrolls: the header and status line sit outside it", () => {
    render(
      <Popover open>
        <InstrumentPopoverContent
          header={{ title: "Polaris planning", state: "6 workers", control: <button>Cost</button> }}
          hero={<svg aria-label="orrery" />}
          wells={[<p key="a">Spend</p>, <p key="b">Workers</p>]}
          footer={{ status: "As of 22:25 · revision 37", action: <button>Compact now</button> }}
        />
      </Popover>
    );

    const body = slot("instrument-body");

    expect(body?.textContent).toBe("SpendWorkers");
    expect(body?.contains(slot("instrument-hero"))).toBe(true);
    expect(body?.contains(slot("instrument-header"))).toBe(false);
    expect(body?.contains(slot("instrument-footer"))).toBe(false);
    expect(slot("instrument-footer")?.textContent).toBe("As of 22:25 · revision 37Compact now");
  });

  test("the hero is capped at 160px unless the caller raises it", () => {
    const { rerender } = render(
      <InstrumentCard header={{ title: "Stack" }} hero={<div />} wells={[<p key="a">x</p>]} />
    );

    expect(slot("instrument-hero")?.style.maxHeight).toBe("160px");

    rerender(
      <InstrumentCard
        header={{ title: "Constellation" }}
        hero={<div />}
        heroMaxHeight={280}
        wells={[<p key="a">x</p>]}
      />
    );

    expect(slot("instrument-hero")?.style.maxHeight).toBe("280px");
  });

  test("a kicker joins its parts with a middle dot", () => {
    render(<Kicker parts={["Sessions", 4]} />);

    expect(slot("kicker")?.textContent).toBe("Sessions · 4");
  });
});

const HAIRLINE = /(^|\s)(border|ring-1)(\s|$)/;

const CAPS = /(^|\s)(uppercase|font-mono)(\s|$)/;

// DESIGN.md 2026-12-07 Q1-A and Q3-A: footers read as sentences; a well inside a card has no hairline.
describe.each([
  {
    name: "InstrumentCard",
    footer: "instrument-footer",
    well: "instrument-well",
    card: () => (
      <InstrumentCard
        header={{ title: "Usage" }}
        wells={[<p key="a">Spend</p>]}
        footer={{ status: "Pinned sessions are kept" }}
      />
    ),
  },
  {
    name: "SettingsCard",
    footer: "settings-card",
    well: "settings-well",
    card: () => (
      <SettingsCard title="Auto-archive" status="Pinned sessions are kept">
        <SettingsWell>
          <p>Row</p>
        </SettingsWell>
      </SettingsCard>
    ),
  },
])("$name", ({ footer, well, card }) => {
  test("the footer status is sentence-case text, not a mono caps kicker", () => {
    render(card());

    const status = screen.getByText("Pinned sessions are kept");

    expect(slot(footer)?.contains(status)).toBe(true);
    expect(status.closest('[data-slot="kicker"]')).toBeNull();
    expect(status.className).not.toMatch(CAPS);
  });

  test("the footer status keeps tabular figures for counts and times", () => {
    render(card());

    expect(screen.getByText("Pinned sessions are kept").className).toMatch(/(^|\s)tabular(\s|$)/);
  });

  test("its wells are tonal insets with no hairline of their own", () => {
    render(card());

    expect(slot(well)?.className).toContain("bg-well");
    expect(slot(well)?.className).not.toMatch(HAIRLINE);
  });
});

test("a standalone SettingsWell, outside a bordered card, keeps its hairline", () => {
  render(
    <SettingsWell outlined>
      <p>Accessibility</p>
    </SettingsWell>
  );

  expect(slot("settings-well")?.className).toMatch(HAIRLINE);
});
