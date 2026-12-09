import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { List } from "./list.tsx";
import { resultRows, type Row } from "./rows.ts";

afterEach(cleanup);

const rows = resultRows([
  {
    kind: "place",
    id: "billing",
    placeId: "workspace:billing",
    title: "billing",
    aliases: [],
    hostKey: "local",
  },
]);

const opened = () => {
  const calls: Array<readonly [string, boolean]> = [];

  render(
    <List
      sections={null}
      rows={rows}
      focusedId={null}
      query=""
      now={0}
      onHover={() => {}}
      onOpen={(row: Row, review) => void calls.push([row.id, review])}
      onPointerMove={() => {}}
      onScroll={() => {}}
      empty=""
      numberOf={() => null}
    />
  );

  return { calls, row: screen.getByTestId("mission-control-row") };
};

describe("pressing a row", () => {
  test("only the primary button opens it; right and middle clicks don't", () => {
    const { calls, row } = opened();

    fireEvent.mouseDown(row, { button: 2 });
    fireEvent.mouseDown(row, { button: 1 });
    fireEvent.mouseDown(row, { button: 0 });

    expect(calls).toEqual([["billing", false]]);
  });

  test("⌘-click opens it in Review, as ⌘↵ does", () => {
    const { calls, row } = opened();

    fireEvent.mouseDown(row, { button: 0, metaKey: true, ctrlKey: true });

    expect(calls).toEqual([["billing", true]]);
  });
});
