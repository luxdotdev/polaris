/**
 * A write's card as the gate sees it in the app (V-392): the window shown and focused, every
 * element laid out in view, and what the page hits there the card's own. Teardown restores it.
 */
import type { ApprovalRequest } from "@polaris/protocol";
import { render } from "@testing-library/react";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { APPROVAL_PART, useShownApproval } from "../../../shell/approvalInView.ts";

const DOCUMENT = ["visibilityState", "hasFocus", "elementFromPoint", "elementsFromPoint"] as const;

/** Makes every mounted write card seen; returns what puts the page back. */
export const seeWrites = () => {
  const saved = DOCUMENT.map((name): readonly [string, PropertyDescriptor | undefined] => [
    name,
    Object.getOwnPropertyDescriptor(document, name),
  ]);

  const rect = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");

  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => document.querySelector(`[${APPROVAL_PART}="run"]`),
  });
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: (x: number, y: number) => [document.elementFromPoint(x, y)].filter((e) => e !== null),
  });
  // Not spyOn: its restore leaves an own copy that shadows later prototype fakes.
  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 10, 600, 100);

  return () => {
    for (const [name, descriptor] of saved)
      if (descriptor === undefined) Reflect.deleteProperty(document, name);
      else Object.defineProperty(document, name, descriptor);

    if (rect === undefined) Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
    else Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", rect);
  };
};

const ShownWrite = ({ approval }: { readonly approval: string }) => {
  const ref = useShownApproval(approval);

  return (
    <section ref={ref} tabIndex={-1}>
      <pre {...{ [APPROVAL_PART]: "statement" }}>UPDATE …</pre>
      <div {...{ [APPROVAL_PART]: "run" }}>Run</div>
    </section>
  );
};

/** A bare card of the write mounted where the gate finds it, for tests that answer it by path. */
export const mountWrite = (hostKey: string, request: ApprovalRequest) =>
  render(<ShownWrite approval={hostApprovalKey(hostKey, request)} />);
