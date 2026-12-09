/**
 * The open Profile's colours resolved once for the flame chart, the minimap and the swatches, and
 * again whenever the theme changes (the System theme follows macOS; Moonlit ↔ Midnight changes no
 * theme type, so the root's attributes are watched too).
 */
import { useEffect, useState } from "react";
import { useThemeType } from "../../../diffs/useThemeType.ts";
import { type Palette, paletteOf } from "./flameDraw.ts";

/** Resolves the palette on a hidden probe under the root, so light-dark() picks the root's look. */
const resolve = (): Palette => {
  const probe = document.createElement("span");

  probe.className = "invisible absolute font-mono";
  probe.setAttribute("aria-hidden", "true");
  document.body.append(probe);

  try {
    return paletteOf(probe);
  } finally {
    probe.remove();
  }
};

export const useFlamePalette = (): Palette => {
  const theme = useThemeType();
  const [state, setState] = useState(() => ({ theme, palette: resolve() }));

  // A new theme setting re-resolves during render, before anything paints with the old colours.
  if (state.theme !== theme) setState({ theme, palette: resolve() });

  useEffect(() => {
    // The root's theme attributes land after the setting the hook reads.
    const observer = new MutationObserver(() => setState((s) => ({ ...s, palette: resolve() })));

    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-theme-dark"],
    });

    return () => observer.disconnect();
  }, []);

  return state.palette;
};
