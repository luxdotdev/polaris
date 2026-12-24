import "../../test/dom.testing.ts";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { clientCopy } from "../../../shared/clientCopy.ts";
import { Approval } from "./Attention.tsx";
import { machinesFor } from "./preview/fixtures.ts";

afterEach(cleanup);

const here = clientCopy().machine;

test.each([
  ["Vega Studio", `Copied from ${here}, nothing downloaded.`],
  ["Raspberry Pi", "Downloaded on Raspberry Pi from the Polaris release."],
  ["Build VM", `Downloaded to ${here} from the Polaris release, then copied to Build VM.`],
])("the approval for %s says where its build comes from", (label, source) => {
  const machine = machinesFor("approval", 0).find((m) => m.label === label);

  if (machine === undefined) throw new Error(`no ${label}`);

  const { container } = render(<Approval machine={machine} />);

  expect(container.textContent).toContain(source);
});
