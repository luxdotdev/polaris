import { afterEach, beforeEach, expect, test } from "bun:test";
import { Schema } from "effect";
import { inspectionView } from "../../shared/inspectionView.ts";

test("serialized renderer inspection shows view structure but excludes hidden UI and input values", () => {
  const previous = Object.getOwnPropertyDescriptor(Element.prototype, "getClientRects");
  Object.defineProperty(Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [{ width: 100, height: 20 }],
  });

  try {
    document.body.innerHTML = `<main role="main" aria-label="Polaris"><button role="tab" aria-selected="true">Traces</button><section role="tabpanel">Recent spans</section><div hidden>Hidden data</div><div style="display:none">Closed panel</div><input value="secret input"><textarea>secret textarea</textarea><div contenteditable="true">secret draft</div></main>`;

    const view = Schema.decodeUnknownSync(Schema.String)(
      window.eval(`(${inspectionView.toString()}).call(globalThis)`)
    );

    expect(view).toContain("main [Polaris]");
    expect(view).toContain("tab selected=true: Traces");
    expect(view).toContain("tabpanel: Recent spans");
    expect(view).not.toContain("Hidden data");
    expect(view).not.toContain("Closed panel");
    expect(view).not.toContain("secret");
  } finally {
    document.body.innerHTML = "";

    if (previous === undefined) Reflect.deleteProperty(Element.prototype, "getClientRects");
    else Object.defineProperty(Element.prototype, "getClientRects", previous);
  }
});

const SECRET = "synthetic-secret-0123456789";

let previous: PropertyDescriptor | undefined;

beforeEach(() => {
  previous = Object.getOwnPropertyDescriptor(Element.prototype, "getClientRects");
  Object.defineProperty(Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [{ width: 100, height: 20 }],
  });
});

afterEach(() => {
  document.body.innerHTML = "";

  if (previous === undefined) Reflect.deleteProperty(Element.prototype, "getClientRects");
  else Object.defineProperty(Element.prototype, "getClientRects", previous);
});

/** The outline as desktop_view gets it: the serialized function run in the page. */
const outline = () =>
  Schema.decodeUnknownSync(Schema.String)(
    window.eval(`(${inspectionView.toString()}).call(globalThis)`)
  );

test("a sensitive element is listed by tag only, with none of its text, attributes or descendants", () => {
  document.body.innerHTML = `<main role="main" aria-label="Settings">
    <h3>Raycast is paired</h3>
    <div data-sensitive role="${SECRET}" aria-label="${SECRET}" title="${SECRET}" data-value="${SECRET}">
      ${SECRET}
      <span role="note" aria-label="${SECRET}" title="${SECRET}">${SECRET}</span>
      <a href="https://example.test/${SECRET}" title="${SECRET}">${SECRET}</a>
      <section><p>${SECRET}</p></section>
    </div>
    <button>Done</button>
  </main>`;

  const view = outline();

  expect(view).not.toContain(SECRET.slice(0, 16));
  expect(view).not.toContain("note");
  expect(view).toContain(" div: [sensitive, not shown]");
  expect(view).toContain("h3: Raycast is paired");
  expect(view).toContain("button: Done");
});

test("a sensitive element out of view is not listed at all", () => {
  document.body.innerHTML = `<div data-sensitive hidden>${SECRET}</div><p>Shown</p>`;

  const view = outline();

  expect(view).not.toContain("sensitive");
  expect(view).toContain("p: Shown");
});
