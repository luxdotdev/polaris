/**
 * A site's favicon in a fixed 16px box (DESIGN.md, Sources pill): the site's own colours, or a
 * neutral mark while it loads and where there is none, so nothing moves when it arrives. A site
 * is asked for its icon only once its box is on screen.
 */
import { cn } from "@polaris/ui";
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import type { Favicon, FaviconTone } from "../../../../shared/faviconContract.ts";
import { hasBridge, polaris } from "../../bridge.ts";
import { createFaviconStore } from "../model/sources/favicons.ts";

const store = createFaviconStore(async (host) => {
  if (!hasBridge()) return null;
  const reply = await polaris().request("favicon.get", { host });

  return reply.ok ? reply.value : null;
});

/** An icon drawn in one tone gets a plate where the theme's ground is like it. */
const PLATE: Readonly<Record<FaviconTone, string>> = {
  dark: "bg-[light-dark(transparent,var(--color-text-default))] p-px",
  light: "bg-[light-dark(var(--color-text-default),transparent)] p-px",
  mixed: "",
};

const useFavicon = (host: string | null): Favicon | null =>
  useSyncExternalStore(store.subscribe, () => (host === null ? null : store.get(host)));

/** Asks for `host`'s icon once `ref`'s element is on screen. */
const useAskWhenShown = (host: string | null) => {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const element = ref.current;

    if (host === null || element === null) return;

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      store.load(host);
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, [host]);

  return ref;
};

export const SiteIcon = ({
  host,
  fallback,
  className,
}: {
  /** Null for an address that isn't a public site's: the fallback stays. */
  readonly host: string | null;
  readonly fallback: ReactNode;
  readonly className?: string;
}) => {
  const icon = useFavicon(host);
  const ref = useAskWhenShown(host);

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-testid="site-icon"
      data-loaded={icon !== null}
      className={cn("flex size-4 shrink-0 items-center justify-center", className)}
    >
      {icon === null ? (
        fallback
      ) : (
        <img
          src={icon.src}
          alt=""
          draggable={false}
          className={cn("size-4 rounded-[4px] object-contain", PLATE[icon.tone])}
        />
      )}
    </span>
  );
};
