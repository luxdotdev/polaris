/**
 * The accept popover (built like Paper R7's Submit review popover, 8XC-0): what is accepted,
 * the drafted commit message (editable), where it's committed, the pull request text, and
 * the account it opens as. ⌘↵ runs it; a failed step can be retried from where it stopped.
 */
import { cn, Input, Textarea } from "@polaris/ui";
import type { ReactNode } from "react";
import type { AcceptBranchChoice } from "../../../../shared/acceptBranch.ts";
import { branchCaption, SUBMIT_LABELS, turnsLabel } from "../model/action.ts";
import { type AcceptProgress, STEP_LABELS } from "../model/flow.ts";
import { PanelView } from "../model/panel.ts";
import type { AcceptPanelState, Fields, Plain, AcceptPlan } from "./useAcceptPanel.ts";
import { shortcutLabel } from "../../../../shared/chord.ts";
import { FIELD_CHORDS } from "../../../../shared/keymap.ts";

const Radio = ({ on }: { readonly on: boolean }) => (
  <span
    aria-hidden="true"
    className={cn(
      "mt-[2px] size-[14px] shrink-0 rounded-full border-solid",
      on ? "border-text-strong border-[4.5px]" : "border-text-faint border-[1.5px]"
    )}
  />
);

const Choice = ({
  on,
  title,
  caption,
  onPick,
  children,
}: {
  readonly on: boolean;
  readonly title: string;
  readonly caption: string;
  readonly onPick: () => void;
  readonly children?: ReactNode;
}) => (
  <div
    role="radio"
    aria-checked={on}
    tabIndex={0}
    onClick={onPick}
    onKeyDown={(e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        onPick();
      }
    }}
    className={cn(
      "rounded-control px-gap gap-row-x flex items-start py-[7px]",
      on && "bg-fill-selected"
    )}
  >
    <Radio on={on} />
    <div className="flex min-w-0 flex-1 flex-col gap-px">
      <span className={cn("text-body", on ? "text-text-strong font-medium" : "text-text-default")}>
        {title}
      </span>
      <span className="text-caption text-text-subtle">{caption}</span>
      {children}
    </div>
  </div>
);

const Check = ({
  checked,
  label,
  caption,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly caption: string;
  readonly onChange: (next: boolean) => void;
}) => (
  <label className="rounded-control px-gap gap-row-x flex items-start py-[7px]">
    <input
      type="checkbox"
      className="mt-[3px] size-3.5 shrink-0 accent-current"
      checked={checked}
      onChange={(e) => onChange(e.currentTarget.checked)}
    />
    <span className="flex flex-col gap-px">
      <span className="text-body text-text-default">{label}</span>
      <span className="text-caption text-text-subtle">{caption}</span>
    </span>
  </label>
);

const Section = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div className="border-hairline flex flex-col gap-[2px] border-t px-[6px] py-2.5">
    <div className="px-gap text-caption text-text-subtle pb-[6px]">{label}</div>
    {children}
  </div>
);

/** The message well: title on one line, body under it (R7's sunken summary). */
const MessageWell = ({
  title,
  body,
  onChange,
  label,
}: {
  readonly title: string;
  readonly body: string;
  readonly onChange: (title: string, body: string) => void;
  readonly label: string;
}) => (
  <div className="bg-well border-hairline flex flex-col gap-1 rounded-[12px] border px-3 py-2">
    <Input
      aria-label={`${label} title`}
      data-testid={`accept-${label.replace(/\s+/g, "-")}-title`}
      value={title}
      onChange={(e) => onChange(e.currentTarget.value, body)}
      className="text-body text-text-strong h-auto border-0 bg-transparent px-0 py-0 font-medium shadow-none focus-visible:ring-0"
    />
    <Textarea
      bare
      aria-label={`${label} body`}
      value={body}
      placeholder="Add a description"
      onChange={(e) => onChange(title, e.currentTarget.value)}
      className="text-caption max-h-40 min-h-9"
    />
  </div>
);

type Drafting = Exclude<AcceptPanelState["draft"], { readonly kind: "failed" }>;

const draftCaption = (draft: Drafting, harness: string) => {
  if (draft.kind === "loading") return `${harness} is drafting the message…`;

  return draft.value.source === "harness"
    ? `Drafted by ${harness}`
    : `From the turns' prompts${draft.value.note === null ? "" : ` · ${draft.value.note}`}`;
};

const DraftFailed = ({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) => (
  <div className="bg-well border-hairline text-caption gap-gap flex items-center rounded-[12px] border px-3 py-2">
    <span role="alert" className="text-failed-text min-w-0 flex-1">
      {message}
    </span>
    <button
      type="button"
      onClick={onRetry}
      className="text-text-default shrink-0 font-medium underline-offset-2 hover:underline"
    >
      Draft again
    </button>
  </div>
);

const BranchChoices = ({
  plan,
  choice,
  newName,
  onPick,
}: {
  readonly plan: Plain<AcceptPlan>;
  readonly choice: AcceptBranchChoice;
  readonly newName: string;
  readonly onPick: (choice: AcceptBranchChoice) => void;
}) => {
  if (plan.worktree) {
    return (
      <Choice
        on
        title={`Commit to ${plan.branch ?? "HEAD"}`}
        caption="The session works in its own worktree"
        onPick={() => {}}
      />
    );
  }

  const name = choice.kind === "create" ? choice.name : newName;

  return (
    <div role="radiogroup" aria-label="Branch" className="flex flex-col gap-[2px]">
      {plan.branch !== null && (
        <Choice
          on={choice.kind === "current"}
          title={`Commit to ${plan.branch}`}
          caption={
            plan.branch === plan.defaultBranch
              ? "The default branch: no pull request"
              : "The branch checked out now"
          }
          onPick={() => onPick({ kind: "current" })}
        />
      )}
      <Choice
        on={choice.kind === "create"}
        title="New branch"
        caption={`From ${plan.branch ?? "HEAD"}, checked out in place`}
        onPick={() => onPick({ kind: "create", name })}
      >
        {choice.kind === "create" && (
          <Input
            aria-label="Branch name"
            data-testid="accept-branch-name"
            value={choice.name}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onPick({ kind: "create", name: e.currentTarget.value })}
            className="text-micro mt-1 h-6 font-mono"
          />
        )}
      </Choice>
    </div>
  );
};

const Footer = ({
  account,
  label,
  disabled,
  onSubmit,
}: {
  readonly account: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onSubmit: () => void;
}) => (
  <div className="gap-gap bg-surface-sunken border-hairline flex items-center border-t px-[14px] py-2.5">
    <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">{account}</span>
    <button
      type="button"
      data-testid="accept-submit"
      disabled={disabled}
      onClick={onSubmit}
      className="h-tree-row px-row-x rounded-control gap-gap bg-text-strong text-bg text-caption flex items-center font-medium disabled:opacity-(--opacity-dimmed)"
    >
      {label}
      <span className="text-micro opacity-60">{shortcutLabel(FIELD_CHORDS.submit)}</span>
    </button>
  </div>
);

export interface AcceptPanelProps {
  readonly state: AcceptPanelState;
  readonly harness: string;
  readonly turns: ReadonlyArray<{ readonly number: number }>;
  /** Turns after the one accepted through, as the UI numbers them (the plan counts the Daemon's). */
  readonly later: number;
  readonly newBranchName: string;
}

const laterLabel = (later: number) =>
  `Undo the ${later === 1 ? "later turn" : `${later} later turns`}`;

/** The commit message: a refused draft offers another, else the drafted (or edited) message. */
const DraftWell = ({
  state,
  fields,
  harness,
}: {
  readonly state: AcceptPanelState;
  readonly fields: Fields | null;
  readonly harness: string;
}) => {
  const { draft } = state;

  if (draft.kind === "failed")
    return <DraftFailed message={draft.message} onRetry={state.redraft} />;

  if (fields === null) {
    return (
      <div className="bg-well border-hairline text-caption text-text-subtle rounded-[12px] border px-3 py-2">
        {draftCaption(draft, harness)}
      </div>
    );
  }

  return (
    <>
      <MessageWell
        label="commit"
        title={fields.title}
        body={fields.body}
        onChange={(title, body) => state.setFields({ title, body })}
      />
      <span className="text-micro text-text-subtle">{draftCaption(draft, harness)}</span>
    </>
  );
};

const PlanBody = ({
  state,
  plan,
  fields,
  harness,
  later,
  newBranchName,
}: {
  readonly state: AcceptPanelState;
  readonly plan: Plain<AcceptPlan>;
  readonly fields: Fields | null;
  readonly harness: string;
  readonly later: number;
  readonly newBranchName: string;
}) => (
  <>
    <div className="flex flex-col gap-1 px-[14px] pb-3">
      <DraftWell state={state} fields={fields} harness={harness} />
    </div>
    <div className="flex flex-col gap-[2px] px-[6px] pb-2.5">
      {state.choice !== null && (
        <BranchChoices
          plan={plan}
          choice={state.choice}
          newName={newBranchName}
          onPick={state.setChoice}
        />
      )}
      {plan.turns.length > 1 && (
        <Check
          checked={state.perTurn}
          onChange={state.setPerTurn}
          label="One commit per turn"
          caption={`${plan.turns.length} commits, titled per turn`}
        />
      )}
      {plan.laterTurns > 0 && (
        <Check
          checked={state.revertLater}
          onChange={state.setRevertLater}
          label={laterLabel(later > 0 ? later : plan.laterTurns)}
          caption="Restores the files they changed to this turn's checkpoint"
        />
      )}
    </div>
    {state.end === "pull" && fields !== null && (
      <Section label="Opens with it">
        <div className="px-gap pb-1">
          <MessageWell
            label="pull request"
            title={fields.prTitle}
            body={fields.prBody}
            onChange={(prTitle, prBody) => state.setFields({ prTitle, prBody })}
          />
        </div>
      </Section>
    )}
  </>
);

const Done = ({ progress }: { readonly progress: AcceptProgress }) => {
  const commits = progress.commits.length;

  return (
    <div data-testid="accept-done" className="flex flex-col gap-1 px-[14px] pt-2 pb-[14px]">
      <span className="text-body text-text-default">
        {commits === 0
          ? "Nothing new to commit"
          : `${commits} ${commits === 1 ? "commit" : "commits"} on ${progress.branch ?? "HEAD"}`}
        {progress.done.includes("push") ? ", pushed" : ""}
      </span>
      {progress.pull !== null && (
        <a
          href={progress.pull.url}
          target="_blank"
          rel="noreferrer"
          className="text-caption text-text-subtle underline-offset-2 hover:underline"
        >
          Pull request #{progress.pull.number} opened
        </a>
      )}
    </div>
  );
};

const Caption = ({
  text,
  failed = false,
}: {
  readonly text: string;
  readonly failed?: boolean;
}) => (
  <p
    className={cn(
      "text-caption px-[14px] pb-2.5",
      failed ? "text-failed-text" : "text-text-subtle"
    )}
  >
    {text}
  </p>
);

type BodyProps = Omit<AcceptPanelProps, "turns">;

/** The plan's caption and body, or "Reading the turns…" while a reopened panel reads it again. */
const Planned = ({
  props,
  plan,
  children,
}: {
  readonly props: BodyProps;
  readonly plan: Plain<AcceptPlan> | null;
  readonly children: ReactNode;
}) => {
  const { state } = props;

  if (plan === null) {
    return (
      <>
        <Caption text="Reading the turns…" />
        {children}
      </>
    );
  }

  const counts = `${plan.files} ${plan.files === 1 ? "file" : "files"} · +${plan.additions} −${plan.deletions}`;

  return (
    <>
      <Caption
        text={
          state.choice === null
            ? counts
            : `${counts} · ${branchCaption(state.choice, plan.branch, plan.worktree)}`
        }
      />
      <PlanBody
        state={state}
        plan={plan}
        fields={state.fields}
        harness={props.harness}
        later={props.later}
        newBranchName={props.newBranchName}
      />
      {children}
    </>
  );
};

const submitOf = (state: AcceptPanelState) => () => void state.submit();

/** Everything under the heading, from the panel's one view. */
const PanelBody = (props: BodyProps) => {
  const { state } = props;

  return PanelView.$match(state.view, {
    Reading: () => <Caption text="Reading the turns…" />,
    PlanFailed: ({ message }) => <Caption text={message} failed />,
    Ready: ({ plan }) => (
      <Planned props={props} plan={plan}>
        <Footer
          account={state.account}
          label={state.end === null ? "Accept" : SUBMIT_LABELS[state.end]}
          disabled={!state.canSubmit}
          onSubmit={submitOf(state)}
        />
      </Planned>
    ),
    Running: ({ step, plan, sent }) => (
      <Planned props={props} plan={plan}>
        <Footer
          account={sent.account}
          label={`${STEP_LABELS[step]}…`}
          disabled
          onSubmit={() => {}}
        />
      </Planned>
    ),
    RunFailed: ({ step, message, plan, sent }) => (
      <Planned props={props} plan={plan}>
        <p role="alert" className="text-caption text-failed-text px-[14px] pb-2">
          {STEP_LABELS[step]} failed: {message}
        </p>
        <Footer
          account={plan === null ? sent.account : state.account}
          label="Try again"
          disabled={!state.canSubmit}
          onSubmit={submitOf(state)}
        />
      </Planned>
    ),
    Done: ({ progress }) => <Done progress={progress} />,
  });
};

export const AcceptPanel = ({ turns, ...props }: AcceptPanelProps) => (
  <div
    data-testid="accept-panel"
    className="flex flex-col"
    onKeyDown={(e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void props.state.submit();
      }
    }}
  >
    <h2 className="text-heading-sm text-text-strong px-[14px] pt-[14px] pb-[2px] font-medium">
      Accept {turnsLabel(turns)}
    </h2>
    <PanelBody {...props} />
  </div>
);
