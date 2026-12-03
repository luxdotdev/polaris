// Dev evidence only: real viewers and Main admission/protocol, a fake Host at the read boundary.
import "../../../../styles.css";
import { createRoot } from "react-dom/client";
import { Match } from "effect";
import { useState } from "react";
import { TooltipProvider } from "@polaris/ui";
import type { RequestInput, RequestMethod } from "../../../../../shared/contract.ts";
import { standInBridge } from "../../../bridge.ts";
import ImageViewer from "./index.tsx";
import MediaViewer from "../media/index.tsx";
import type { BinaryFile } from "../index.ts";

declare global {
  interface Window {
    viewerEvidence: {
      request: (method: string, input: RequestInput<RequestMethod>) => Promise<never>;
    };
  }
}

standInBridge({
  request: (method, input) => window.viewerEvidence.request(method, input),
  subscribe: () => () => {},
  onAppEvent: () => () => {},
});

const metadata = (kind: string) =>
  Match.value(kind).pipe(
    Match.when("image", () => ({
      path: "/fixture/transparency.svg",
      size: 428,
      mimeType: "image/svg+xml",
    })),
    Match.when("audio", () => ({
      path: "/fixture/sample.wav",
      size: 176444,
      mimeType: "audio/wav",
    })),
    Match.orElse(() => ({
      path: `/fixture/${kind === "video" ? "sample" : "unsupported"}.webm`,
      size: 176444,
      mimeType: "video/webm",
    }))
  );

const file = (kind: string): BinaryFile => ({
  hostKey: "fake-remote",
  ...metadata(kind),
  read: () => {
    throw new Error("Viewer must use Main admission or range protocol");
  },
  blob: () => {
    throw new Error("Whole-file blob forbidden");
  },
});

function Evidence() {
  const [kind, setKind] = useState("image");

  return (
    <TooltipProvider>
      <main className="bg-surface-sunken text-text-default flex h-full flex-col">
        <div className="gap-gap p-gap border-hairline flex border-b">
          {["image", "audio", "video", "unsupported", "closed"].map((name) => (
            <button className="px-row-x py-gap" key={name} onClick={() => setKind(name)}>
              {name}
            </button>
          ))}
          <span className="text-caption text-text-subtle ml-auto">Fake remote host · /fixture</span>
        </div>
        <div className="min-h-0 flex-1">
          {Match.value(kind).pipe(
            Match.when("closed", () => <p className="p-panel">Viewer closed</p>),
            Match.when("image", () => (
              <ImageViewer key={kind} file={file(kind)} onClose={() => setKind("closed")} />
            )),
            Match.orElse(() => (
              <MediaViewer key={kind} file={file(kind)} onClose={() => setKind("closed")} />
            ))
          )}
        </div>
      </main>
    </TooltipProvider>
  );
}

const root = document.getElementById("root");

if (root !== null) createRoot(root).render(<Evidence />);
