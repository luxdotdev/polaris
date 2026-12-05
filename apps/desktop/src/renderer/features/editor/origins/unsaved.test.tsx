import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { Annotation } from "./Annotation.tsx";
import { OriginsCard } from "./Card.tsx";

afterEach(cleanup);

const NOW = Date.parse("2026-12-04T19:00:00.000Z");

// A line edited and not saved asks no Host (`lookup: null`); that once looped React (#185, ENG-1157).
describe("an unsaved line's Origins render without a loop", () => {
  test("the annotation", () => {
    render(<Annotation line={3} commit={null} lookup={null} now={NOW} />);

    expect(screen.getByText("Not committed")).not.toBeNull();
  });

  test("the hover card", () => {
    render(
      <OriginsCard
        line={3}
        fileName="a.ts"
        commit={null}
        lookup={null}
        now={NOW}
        onOpenSession={() => undefined}
        onOpenCommit={() => undefined}
        onClose={() => undefined}
      />
    );

    expect(screen.getAllByText(/Not committed/).length).toBeGreaterThan(0);
  });
});
