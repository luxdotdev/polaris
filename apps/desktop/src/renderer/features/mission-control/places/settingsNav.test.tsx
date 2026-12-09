import "../../../test/dom.testing.ts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { SettingsNavList } from "../../settings/ui/SettingsPage.tsx";
import { type Place, PLACES, type PlaceRegistry } from "./index.ts";

afterEach(cleanup);

const texts = (selector: string) =>
  [...document.querySelectorAll(selector)].map((e) => e.textContent ?? "");

const rows = () => texts("button");

const headings = () => texts("h2");

const edit = (change: (place: Place) => Place | null): PlaceRegistry => ({
  places: PLACES.places.flatMap((p) => change(p) ?? []),
});

describe("the Settings nav reads the registry of places", () => {
  test("lists exactly the registry's groups and sections, About in the foot", () => {
    const registry = edit((p) => {
      if (p.id === "settings.voice") return null;

      if (p.id === "settings.github") return { ...p, name: "Code hosts", group: "Moved" };

      return p;
    });

    render(<SettingsNavList registry={registry} current="account" onSelect={() => {}} />);

    expect(headings().at(-1)).toBe("Moved");
    expect(rows()).toContain("Code hosts");
    expect(rows().some((r) => r.includes("Voice"))).toBe(false);
    expect(rows().filter((r) => r.startsWith("About Polaris"))).toHaveLength(1);
  });

  test("About moved into a group shows once, as that group's row, with no foot row", () => {
    const registry = edit((p) => (p.id === "settings.about" ? { ...p, group: "General" } : p));

    render(<SettingsNavList registry={registry} current="account" onSelect={() => {}} />);

    const about = PLACES.places.find((p) => p.id === "settings.about")?.name ?? "";

    expect(rows().filter((r) => r.startsWith(about))).toHaveLength(1);
    expect(screen.queryByTestId("about-nav-version")).toBeNull();
  });

  test("About left out of the registry leaves no row for it", () => {
    render(
      <SettingsNavList
        registry={edit((p) => (p.id === "settings.about" ? null : p))}
        current="account"
        onSelect={() => {}}
      />
    );

    expect(screen.queryByTestId("about-nav-version")).toBeNull();
    expect(rows().some((r) => r.startsWith("About"))).toBe(false);
  });
});
