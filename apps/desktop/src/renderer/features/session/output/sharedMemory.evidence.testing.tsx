import "../../../styles.css";
import "../../../app/slots.tsx";
import { createRoot } from "react-dom/client";
import { MemoryTranscriptEvidence } from "./sharedMemoryEvidence.testing.tsx";

const params = new URLSearchParams(window.location.search);

document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";

document.documentElement.dataset.density = params.get("density") ?? "balanced";

const root = document.getElementById("root");

if (root === null) throw new Error("No evidence root");

createRoot(root).render(
  <main className="bg-bg text-text-default min-h-screen p-6">
    <div className="mx-auto flex max-w-[584px] flex-col gap-4">
      <p className="text-caption text-text-faint">Transcript · synthetic Shared Memory activity</p>
      <MemoryTranscriptEvidence />
    </div>
  </main>
);
