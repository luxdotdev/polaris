import "../../../../test/dom.testing.ts";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { CompletionCard } from "./CompletionCard.tsx";
import { BASE } from "./fixtures.ts";
import type { CardRunId } from "./machine.ts";
import { completionCard } from "./model.ts";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});

afterEach(cleanup);

const mount = (running: { readonly id: CardRunId } | null) => {
  const picked: Array<string | null> = [];

  render(
    <CompletionCard
      view={completionCard(BASE)}
      running={running}
      outcome={null}
      titleId="card-title"
      onRun={() => undefined}
      onModel={(model) => picked.push(model)}
    />
  );

  const rows = within(document.body)
    .getAllByRole("radio")
    .filter((row) => row.getAttribute("aria-checked") === "false");

  return { picked, rows };
};

test("while an action runs the models can't be picked, and say so (05-5)", () => {
  const { picked, rows } = mount({ id: "check-again" });

  expect(rows.length).toBeGreaterThan(0);
  expect(rows.map((row) => row.hasAttribute("disabled"))).toEqual(rows.map(() => true));

  for (const row of rows) fireEvent.click(row);

  expect(picked).toEqual([]);
});

test("with nothing running an enabled model is picked", () => {
  const { picked, rows } = mount(null);
  const open = rows.filter((row) => !row.hasAttribute("disabled"));

  expect(open.length).toBeGreaterThan(0);

  for (const row of open.slice(0, 1)) fireEvent.click(row);

  expect(picked).toHaveLength(1);
});
