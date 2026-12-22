import "../../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TurnId } from "@polaris/protocol";
import { useEffect, useRef } from "react";
import { turnWith } from "../../../store/fixtures.testing.ts";
import type { TurnView } from "../../../store/sessionModel.ts";
import { readSessionUi } from "../state.ts";
import { useWorkHold } from "./useWorkHold.ts";

afterEach(cleanup);

const turn = (status: "working" | "completed"): TurnView => ({
  turn: turnWith({ id: TurnId.make("t1"), status }),
  items: [],
  live: new Map(),
  subagents: [],
});

let sessions = 0;

const mount = () => {
  const key = `hold-${++sessions}`;
  const tell = { current: (_pinned: boolean): void => undefined };

  const Probe = ({ turns }: { readonly turns: ReadonlyArray<TurnView> }) => {
    const host = useRef<HTMLDivElement>(null);

    const setPinned = useWorkHold(key, turns, host);

    useEffect(() => {
      tell.current = setPinned;
    }, [setPinned]);

    return (
      <div ref={host}>
        <div data-row-key="t1:run:a">
          <button type="button" aria-expanded={false}>
            Ran 2 commands
          </button>
        </div>
      </div>
    );
  };

  const utils = render(<Probe turns={[turn("working")]} />);

  return {
    pinned: (on: boolean) => act(() => tell.current(on)),
    open: () => fireEvent.click(utils.getByRole("button")),
    finish: () => utils.rerender(<Probe turns={[turn("completed")]} />),
    close: utils.unmount,
    held: () => readSessionUi(key).heldWork.has("t1"),
  };
};

test("a Turn that finishes with the user at the end isn't held", () => {
  const view = mount();

  view.pinned(false);
  view.pinned(true);
  view.finish();
  expect(view.held()).toBe(false);
});

test("scrolled up as it finishes, it stays held back at the end, until the view closes", () => {
  const view = mount();

  view.pinned(false);
  view.finish();
  view.pinned(true);
  expect(view.held()).toBe(true);

  view.close();
  expect(view.held()).toBe(false);
});

test("something opened in it holds it, even at the end", () => {
  const view = mount();

  view.open();
  view.pinned(false);
  view.pinned(true);
  view.finish();
  expect(view.held()).toBe(true);
});
