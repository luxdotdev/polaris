"use client";

import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  type CopyState,
  useCopy,
} from "@polaris/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { links, site } from "../links";
import { watchDocsLaunch } from "./docs-launch";

type Copied = "page" | "link" | "markdown-link" | "mcp";

const DONE: Record<Copied, string> = {
  page: "Copied",
  mcp: "Server URL copied",
  link: "Link copied",
  "markdown-link": "Link copied",
};

async function writeText(text: string) {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return false;
  }
}

/** Copies the page's Markdown; ClipboardItem takes the fetch as a promise, so Safari keeps the click's permission. */
async function writeMarkdown(href: string) {
  const blob = fetch(href).then(async (response) => {
    if (!response.ok) throw new Error(`${response.status}`);

    return new Blob([await response.text()], { type: "text/plain" });
  });

  try {
    if (typeof ClipboardItem === "undefined") throw new Error("no ClipboardItem");
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);

    return true;
  } catch {
    return blob.then(async (b) => writeText(await b.text())).catch(() => false);
  }
}

function labelOf(state: CopyState, kind: Copied) {
  if (state === "copied") return DONE[kind];

  return state === "failed" ? "Couldn't copy" : "Copy page";
}

const ITEM = "flex items-start gap-2.5 py-1.5";

function Entry({
  icon,
  title,
  detail,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <span className={ITEM}>
      <span className="text-text-subtle mt-px flex size-4 items-center justify-center">{icon}</span>
      <span className="flex flex-col gap-0.5">
        <span className="text-text-strong text-[13px] leading-[18px]">{title}</span>
        <span className="text-text-subtle text-[12px] leading-4">{detail}</span>
      </span>
    </span>
  );
}

const MD = (
  <span aria-hidden="true" className="font-mono text-[10px] leading-none">
    md
  </span>
);

/** "Copy page" and its menu: the page as Markdown, its links, and the page opened in an assistant. */
export function PageActions({ slug, title }: { readonly slug: string; readonly title: string }) {
  const pageUrl = `${site.origin}/docs/${slug}`;
  const markdownPath = `/docs/${slug}.md`;
  const markdownUrl = `${site.origin}${markdownPath}`;
  const prompt = `Read ${markdownUrl}, the Polaris docs page "${title}", so I can ask questions about it.`;
  const copied = useRef<Copied>("page");

  const { state, copy } = useCopy(async (text) =>
    copied.current === "page" ? writeMarkdown(markdownPath) : writeText(text)
  );

  const [menuContainer, setMenuContainer] = useState<HTMLElement | null>(null);

  const anchorMenu = useCallback((element: HTMLDivElement | null) => {
    setMenuContainer(element?.closest("main") ?? null);
  }, []);

  const [download, setDownload] = useState(false);
  const cancelLaunch = useRef<(() => void) | null>(null);

  useEffect(() => () => cancelLaunch.current?.(), []);

  const askPolaris = () => {
    cancelLaunch.current?.();
    setDownload(false);
    cancelLaunch.current = watchDocsLaunch({
      windowEvents: window,
      page: document,
      fallback: setDownload,
    });
  };

  const [shown, setShown] = useState<Copied>("page");

  const run = (kind: Copied, text = "") => {
    copied.current = kind;
    setShown(kind);
    copy(text);
  };

  const label = labelOf(state, shown);

  const open = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

  return (
    <div ref={anchorMenu} className="flex shrink-0 flex-col items-start gap-2">
      <div className="border-site-rule flex h-8 w-fit items-stretch rounded-[8px] border text-[13px] leading-[18px]">
        <button
          type="button"
          onClick={() => run("page")}
          className="text-site-muted hover:text-text-strong flex cursor-pointer items-center gap-1.5 rounded-l-[7px] px-2.5 transition-colors"
        >
          {state === "copied" ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
          <span aria-live="polite">{label}</span>
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="More ways to copy or share this page"
            className="border-site-rule text-site-muted hover:text-text-strong data-[state=open]:text-text-strong flex cursor-pointer items-center rounded-r-[7px] border-l px-2 transition-colors"
          >
            <ChevronDownIcon size={14} />
          </DropdownMenuTrigger>
          <DropdownMenuContent container={menuContainer} align="end" className="w-80">
            <DropdownMenuItem onSelect={() => run("page")}>
              <Entry
                icon={<CopyIcon size={14} />}
                title="Copy page"
                detail="The page as Markdown, to paste into an agent."
              />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("link", pageUrl)}>
              <Entry
                icon={<CopyIcon size={14} />}
                title="Copy link"
                detail="The address of this page."
              />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("markdown-link", markdownUrl)}>
              <Entry
                icon={MD}
                title="Copy Markdown link"
                detail="An address that agents can read as plain text."
              />
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a href={markdownPath} type="text/markdown">
                <Entry icon={MD} title="View as Markdown" detail="Open the page as plain text." />
              </a>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <a href={`polaris://docs/${encodeURIComponent(slug)}`} onClick={askPolaris}>
                <Entry
                  icon={<ArrowUpRightIcon size={14} />}
                  title="Ask Polaris"
                  detail="Ask an agent about this page in Polaris."
                />
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run("mcp", `${site.origin}/docs/mcp`)}>
              <Entry
                icon={<CopyIcon size={14} />}
                title="Add the docs MCP server"
                detail={`${site.origin}/docs/mcp`}
              />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => open(`https://claude.ai/new?q=${encodeURIComponent(prompt)}`)}
            >
              <Entry
                icon={<ArrowUpRightIcon size={14} />}
                title="Open in Claude"
                detail="Ask Claude questions about this page."
              />
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => open(`https://chatgpt.com/?q=${encodeURIComponent(prompt)}`)}
            >
              <Entry
                icon={<ArrowUpRightIcon size={14} />}
                title="Open in ChatGPT"
                detail="Ask ChatGPT questions about this page."
              />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {download ? (
        <p role="status" className="text-site-muted max-w-56 text-[12px] leading-4">
          Don't have Polaris?{" "}
          <a href={links.download} className="text-site-link underline underline-offset-4">
            Download it
          </a>
        </p>
      ) : null}
    </div>
  );
}
