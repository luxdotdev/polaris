import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { useCompare } from "./compare.ts";

afterEach(cleanup);

const Probe = ({ file, theirs }: { readonly file: string; readonly theirs: string | null }) => {
  const compare = useCompare(file, theirs);

  return (
    <button type="button" onClick={compare.toggle} data-testid="comparing">
      {String(compare.comparing)}
    </button>
  );
};

test("Compare pressed on one file never opens on another that also changed on disk (05-10)", () => {
  const screen = render(<Probe file="host/a.ts" theirs="disk a" />);
  fireEvent.click(screen.getByTestId("comparing"));
  expect(screen.getByTestId("comparing").textContent).toBe("true");
  screen.rerender(<Probe file="host/b.ts" theirs="disk b" />);

  expect(screen.getByTestId("comparing").textContent).toBe("false");
});

test("Compare closes when its file's conflict is resolved, and stays closed when another comes", () => {
  const screen = render(<Probe file="host/a.ts" theirs="disk a" />);
  fireEvent.click(screen.getByTestId("comparing"));
  screen.rerender(<Probe file="host/a.ts" theirs={null} />);
  expect(screen.getByTestId("comparing").textContent).toBe("false");
  screen.rerender(<Probe file="host/a.ts" theirs="disk a, again" />);

  expect(screen.getByTestId("comparing").textContent).toBe("false");
});
