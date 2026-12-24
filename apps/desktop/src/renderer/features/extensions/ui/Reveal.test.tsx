import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { encodePairingString, HostId, Pairing, PairingId } from "@polaris/protocol";
import { CopyProvider } from "@polaris/ui";
import { Schema } from "effect";
import { inspectionView } from "../../../../shared/inspectionView.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { writeClipboard } from "../../clipboard.ts";
import { Reveal } from "./Reveal.tsx";

const TOKEN = "pol_ext_syntheticTestToken0123456789";

const pairingString = encodePairingString({
  hostId: HostId.make("h1"),
  hostName: "test-host",
  url: "wss://test-host.example.ts.net/polaris/rpc",
  token: TOKEN,
  name: "Phone shortcuts",
});

const paired = {
  pairing: new Pairing({
    id: PairingId.make("pair_new"),
    name: "Phone shortcuts",
    grant: ["read"],
    createdAt: "2026-10-01T00:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
  }),
  token: TOKEN,
  pairingString,
};

let previous: PropertyDescriptor | undefined;

beforeEach(() => {
  previous = Object.getOwnPropertyDescriptor(Element.prototype, "getClientRects");
  Object.defineProperty(Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [{ width: 100, height: 20 }],
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);

  if (previous === undefined) Reflect.deleteProperty(Element.prototype, "getClientRects");
  else Object.defineProperty(Element.prototype, "getClientRects", previous);
});

const substrings = (text: string, size: number) =>
  Array.from({ length: text.length - size + 1 }, (_, index) => text.slice(index, index + size));

test("the inspection outline of a pairing reveal never carries the pairing string or its token", () => {
  render(<Reveal paired={paired} hostLabel="Test Host" onDone={() => {}} />);

  const view = Schema.decodeUnknownSync(Schema.String)(
    window.eval(`(${inspectionView.toString()}).call(globalThis)`)
  );

  expect(view).not.toContain("pol_ext_");
  expect(substrings(pairingString, 16).filter((part) => view.includes(part))).toEqual([]);
  expect(view).toContain("span: [sensitive, not shown]");
  expect(view).toContain("div: [sensitive, not shown]");
  expect(view).toContain("Phone shortcuts is paired with Test Host");
  expect(view).toContain("[Copy]");
});

test("Copy writes the pairing string as a secret, never to the plain clipboard (V-333)", async () => {
  const fake = installFakeBridge();

  fake.answerOk("clipboard.write", null);
  fake.answerOk("clipboard.writeSecret", null);

  const view = render(
    <CopyProvider write={writeClipboard}>
      <Reveal paired={paired} hostLabel="Test Host" onDone={() => {}} />
    </CopyProvider>
  );

  fireEvent.click(view.getByRole("button", { name: "Copy" }));
  await view.findByText("Copied", { selector: "[role=status]" });

  expect(fake.sent("clipboard.writeSecret")).toEqual([{ text: pairingString }]);
  expect(fake.sent("clipboard.write")).toEqual([]);
});
