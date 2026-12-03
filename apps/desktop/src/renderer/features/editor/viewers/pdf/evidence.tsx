import "../../../../styles.css";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { TooltipProvider } from "@polaris/ui";
import encryptedUrl from "./encrypted.testing.pdf?url&no-inline";
import Viewer from "./index.tsx";
import { fixturePdf } from "./fixture.ts";
import type { BinaryFile } from "../index.ts";

const bytes = fixturePdf();

const encrypted = new Uint8Array(await (await fetch(encryptedUrl)).arrayBuffer());

const file: BinaryFile = {
  hostKey: "fixture",
  path: "/workspace/Polaris.pdf",
  size: bytes.length,
  mimeType: "application/pdf",
  read: async (offset, length, signal) => {
    signal?.throwIfAborted();

    return bytes.slice(offset, offset + length);
  },
  blob: async () => new Blob([bytes]),
};

const encryptedFile: BinaryFile = {
  ...file,
  path: "/workspace/Encrypted.pdf",
  size: encrypted.length,
  read: async (offset, length) => encrypted.slice(offset, offset + length),
};

const corruptBytes = new TextEncoder().encode("%PDF-1.7 Invalid PDF");

const corrupt: BinaryFile = {
  ...file,
  path: "/workspace/Corrupt.pdf",
  size: corruptBytes.length,
  read: async (offset, length) => corruptBytes.slice(offset, offset + length),
};

const changed: BinaryFile = {
  ...file,
  path: "/workspace/Changed.pdf",
  read: async () => new Uint8Array(),
};

const slow: BinaryFile = {
  ...file,
  path: "/workspace/Slow.pdf",
  read: async (offset, length, signal) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    signal?.throwIfAborted();

    return bytes.slice(offset, offset + length);
  },
};

function Evidence() {
  const [opened, setOpened] = useState<BinaryFile | null>(null);

  return (
    <TooltipProvider>
      <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", gap: 8, padding: 8, fontSize: 12 }}>
          <button onClick={() => setOpened(file)}>Open fixture</button>
          <button onClick={() => setOpened(null)}>Close fixture</button>
          <button onClick={() => setOpened(encryptedFile)}>Encrypted fixture</button>
          <button onClick={() => setOpened(corrupt)}>Corrupt fixture</button>
          <button onClick={() => setOpened(changed)}>Changed fixture</button>
          <button onClick={() => setOpened(slow)}>Slow fixture</button>
        </div>
        {opened && <Viewer key={opened.path} file={opened} onClose={() => setOpened(null)} />}
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Evidence />);
