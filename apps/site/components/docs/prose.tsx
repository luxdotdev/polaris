import { Predicate } from "effect";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { Children, isValidElement } from "react";

/** The plain text of a heading, for its anchor id and the "On this page" list. */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? textOf(child.props.children)
        : Predicate.isString(child) || Predicate.isNumber(child)
          ? String(child)
          : ""
    )
    .join("");
}

export function slugify(text: string) {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s-]/g, "")
    .trim()
    .replaceAll(/\s+/g, "-");
}

export function H2({ children }: { readonly children?: ReactNode }) {
  const id = slugify(textOf(children));

  return (
    <h2
      id={id}
      data-toc
      className="text-text-strong group mt-14 mb-4 scroll-mt-28 text-[24px] leading-8 tracking-[-0.01em] text-balance first:mt-0"
    >
      <a href={`#${id}`} className="no-underline">
        {children}
      </a>
    </h2>
  );
}

export function H3({ children }: { readonly children?: ReactNode }) {
  const id = slugify(textOf(children));

  return (
    <h3
      id={id}
      className="text-text-strong mt-10 mb-3 scroll-mt-28 text-[18px] leading-7 font-medium text-balance"
    >
      {children}
    </h3>
  );
}

export function P(props: ComponentPropsWithoutRef<"p">) {
  return <p className="text-site-copy my-4 text-[16px] leading-[26px] text-pretty" {...props} />;
}

export function A({ href = "", ...props }: ComponentPropsWithoutRef<"a">) {
  const external = /^https?:/.test(href);

  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      className="text-text-strong decoration-site-rule hover:decoration-text-strong underline decoration-1 underline-offset-[3px] transition-colors"
      {...props}
    />
  );
}

export function Ul(props: ComponentPropsWithoutRef<"ul">) {
  return (
    <ul
      className="text-site-copy marker:text-site-kicker my-4 flex list-disc flex-col gap-2 pl-5 text-[16px] leading-[26px]"
      {...props}
    />
  );
}

export function Ol(props: ComponentPropsWithoutRef<"ol">) {
  return (
    <ol
      className="text-site-copy marker:text-site-kicker my-4 flex list-decimal flex-col gap-2 pl-5 text-[16px] leading-[26px]"
      {...props}
    />
  );
}

export function Code(props: ComponentPropsWithoutRef<"code">) {
  return (
    <code
      className="bg-site-row border-site-rule text-text-strong rounded-[5px] border px-1.5 py-px font-mono text-[0.875em]"
      {...props}
    />
  );
}

/** A code block; the inner <code> drops its inline chip through the [&_code] reset. */
export function Pre(props: ComponentPropsWithoutRef<"pre">) {
  return (
    <pre
      tabIndex={0}
      className="bg-site-card border-site-rule text-site-copy my-5 overflow-x-auto rounded-[10px] border px-4 py-3.5 font-mono text-[13.5px] leading-[22px] [&_code]:border-0 [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[inherit]"
      {...props}
    />
  );
}

export function Table(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div className="my-6 overflow-x-auto" role="region" aria-label="Table" tabIndex={0}>
      <table className="w-full border-collapse text-left text-[15px] leading-6" {...props} />
    </div>
  );
}

export function Th(props: ComponentPropsWithoutRef<"th">) {
  return (
    <th
      className="border-site-rule text-site-kicker border-b py-2.5 pr-6 text-[13px] leading-[18px] font-normal"
      {...props}
    />
  );
}

export function Td(props: ComponentPropsWithoutRef<"td">) {
  return (
    <td
      className="border-site-rule text-site-copy [&:first-child]:text-text-strong border-b py-3 pr-6 align-top"
      {...props}
    />
  );
}

export function Hr() {
  return <hr className="border-site-rule my-10" />;
}

export function Strong(props: ComponentPropsWithoutRef<"strong">) {
  return <strong className="text-text-strong font-medium" {...props} />;
}
