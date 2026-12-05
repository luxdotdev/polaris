import type { ReactNode } from "react";
import { Children } from "react";

const calloutBar = {
  note: "bg-site-kicker",
  tip: "bg-starlight",
  caution: "bg-[light-dark(#d9a14e,#f2c27a)]",
  warning: "bg-failed",
} as const;

const calloutLabel = { note: "Note", tip: "Tip", caution: "Caution", warning: "Warning" } as const;

/**
 * A callout. `caution` is recoverable harm, `warning` irreversible harm; place either before the step it protects.
 * `title` replaces the signal word with a short bold lead.
 */
export function Callout({
  kind = "note",
  title,
  children,
}: {
  readonly kind?: keyof typeof calloutBar;
  readonly title?: string;
  readonly children: ReactNode;
}) {
  return (
    <aside
      className="bg-site-card border-site-rule my-6 flex gap-3 rounded-[10px] border px-4 py-3.5"
      role={kind === "warning" || kind === "caution" ? "alert" : "note"}
    >
      <span
        aria-hidden="true"
        className={`w-0.5 shrink-0 self-stretch rounded-full ${calloutBar[kind]}`}
      />
      <div className="text-site-copy text-[15px] leading-6 [&>p]:my-0 [&>p+p]:mt-2">
        <span className="text-text-strong font-medium">{title ?? calloutLabel[kind]}. </span>
        {children}
      </div>
    </aside>
  );
}

/** A numbered procedure. Each child <Step> is one instruction. */
export function Steps({ children }: { readonly children: ReactNode }) {
  return (
    <ol className="my-6 flex flex-col gap-4">
      {Children.toArray(children).map((child, index) => (
        <li key={index} className="flex gap-3.5">
          <span className="border-site-pill-border text-site-link flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[12px] leading-4">
            {index + 1}
          </span>
          <div className="text-site-copy min-w-0 grow pt-px text-[16px] leading-6 [&>p]:my-0 [&>p+p]:mt-2">
            {child}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Step({ children }: { readonly children: ReactNode }) {
  return <>{children}</>;
}

/** A key or key chord, like <Kbd>⌘1</Kbd>. */
export function Kbd({ children }: { readonly children: ReactNode }) {
  return (
    <kbd className="border-site-pill-border text-site-link rounded-[4px] border px-1.5 py-px font-mono text-[0.8em] whitespace-nowrap">
      {children}
    </kbd>
  );
}

/** A label from the app's UI, like <Ui>Approve and install</Ui>. */
export function Ui({ children }: { readonly children: ReactNode }) {
  return <span className="text-text-strong font-medium">{children}</span>;
}

/** A definition list of terms. */
export function Terms({ children }: { readonly children: ReactNode }) {
  return <dl className="border-site-rule my-6 border-t">{children}</dl>;
}

export function Term({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div className="border-site-rule flex flex-col gap-1 border-b py-3.5 md:flex-row md:gap-6">
      <dt className="text-text-strong shrink-0 text-[15px] leading-6 font-medium md:w-36">
        {name}
      </dt>
      <dd className="text-site-copy text-[15px] leading-6 [&>p]:my-0">{children}</dd>
    </div>
  );
}

/** A figure around a diagram or screenshot, with a caption under it. */
export function Figure({
  caption,
  children,
}: {
  readonly caption?: string;
  readonly children: ReactNode;
}) {
  return (
    <figure className="my-8">
      {children}
      {caption ? (
        <figcaption className="text-site-kicker mt-3 text-[13px] leading-5">{caption}</figcaption>
      ) : null}
    </figure>
  );
}
