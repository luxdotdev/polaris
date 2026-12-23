/**
 * A command's output with its web URLs and file paths as links (`model/outputLinks.ts`), opened
 * as prose's are: a Host address in the session's Browser, any other URL in the user's browser
 * through main's check, a path in the editor. Outside a session it is plain text.
 */
import { useMemo } from "react";
import { resolvePath } from "../../../routes/editor.ts";
import { hasClientCapability } from "../../bridge.ts";
import { browserLinkOf } from "../../browser/index.ts";
import { type EditorPlace, useEditorPlace, useOpenInEditor } from "../../editor-links/index.ts";
import { type FileRun, type OutputRun, outputRuns } from "../model/outputLinks.ts";
import { BrowserLink } from "./markdown/BrowserLink.tsx";

const LINK =
  "decoration-text-faint hover:text-text-strong hover:decoration-text-subtle focus-visible:outline-starlight cursor-pointer underline underline-offset-2 focus-visible:outline-2";

const UrlLink = ({ text, url }: { readonly text: string; readonly url: string }) => {
  const local = browserLinkOf(url);

  if (local !== null)
    return (
      <BrowserLink url={local} className={LINK}>
        {text}
      </BrowserLink>
    );

  return (
    <a href={url} title={url} target="_blank" rel="noreferrer" className={LINK}>
      {text}
    </a>
  );
};

/** A span, not a button, so the text still selects and wraps as the output does. */
const PathLink = ({
  run,
  place,
  cwd,
}: {
  readonly run: FileRun;
  readonly place: EditorPlace;
  readonly cwd: string | undefined;
}) => {
  const openInEditor = useOpenInEditor();
  const path = resolvePath(run.path, cwd ?? place.root);

  const open = () =>
    openInEditor({
      hostKey: place.hostKey,
      path,
      root: place.root,
      workspaceId: place.workspaceId ?? null,
      line: run.line,
      column: run.column,
    });

  return (
    <span
      role="link"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === "Enter") open();
      }}
      title={`Open ${path} in the editor`}
      data-testid="output-file-link"
      data-menu-path={path}
      data-menu-line={run.line ?? undefined}
      className={LINK}
    >
      {run.text}
    </span>
  );
};

const Run = ({
  run,
  place,
  cwd,
}: {
  readonly run: OutputRun;
  readonly place: EditorPlace;
  readonly cwd: string | undefined;
}) => {
  switch (run.kind) {
    case "text":
      return run.text;
    case "url":
      return <UrlLink text={run.text} url={run.url} />;
    case "file":
      return hasClientCapability("editor") ? (
        <PathLink run={run} place={place} cwd={cwd} />
      ) : (
        run.text
      );
  }
};

export const OutputText = ({
  text,
  cwd,
}: {
  readonly text: string;
  /** Where the command ran; the session's directory when unknown. */
  readonly cwd: string | undefined;
}) => {
  const place = useEditorPlace();
  const windows = place?.windows === true;
  const runs = useMemo(() => outputRuns(text, windows), [text, windows]);

  if (place === null) return text;

  // A run's position is its identity: output only appends, and a new tail is new text.
  return runs.map((run, at) => <Run key={at} run={run} place={place} cwd={cwd} />);
};
