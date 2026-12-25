/**
 * A popped-out Browser's page (ADR 0170): its session's tabs and bar, and nothing else of the
 * app. It has its own entry so it loads neither the shell nor the session feature.
 */
import "../../../styles.css";
import { createRoot } from "react-dom/client";
import { WindowRoot } from "./BrowserWindow.tsx";

const root = document.getElementById("root");

if (root !== null) createRoot(root).render(<WindowRoot />);
