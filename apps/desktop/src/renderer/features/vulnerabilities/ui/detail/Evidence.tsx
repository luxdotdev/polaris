/**
 * Evidence (Paper V1, V2): Proved shows what shows it happening, a reproduction in a code well,
 * a failing test, a transcript excerpt; Reasoned says it was argued from the code.
 */
import type { EvidenceAttachment, SessionId, Vulnerability } from "@polaris/protocol";
import { CodeWell } from "@polaris/ui";
import { Match } from "effect";
import { Kicker } from "../bits.tsx";

const Attachment = ({
  attachment,
  onOpenSession,
}: {
  readonly attachment: EvidenceAttachment;
  readonly onOpenSession: (sessionId: SessionId) => void;
}) =>
  Match.valueTags(attachment, {
    Repro: ({ command, output }) => (
      <CodeWell data-testid="vulnerability-repro">{`$ ${command}\n${output}`}</CodeWell>
    ),
    Test: ({ path, name }) => (
      <p className="text-caption text-text-subtle">
        Failing test{" "}
        <span className="text-code-inline text-text-default font-mono">
          {name === null ? path : `${path} › ${name}`}
        </span>
      </p>
    ),
    Transcript: ({ sessionId, excerpt }) => (
      <div className="flex flex-col gap-1">
        <CodeWell size="sm">{excerpt}</CodeWell>
        {sessionId === null ? null : (
          <button
            type="button"
            onClick={() => onOpenSession(sessionId)}
            className="text-caption text-text-default hover:text-text-strong cursor-default self-start"
          >
            Open transcript
          </button>
        )}
      </div>
    ),
  });

const KINDS = {
  Repro: "a reproduction",
  Test: "a failing test",
  Transcript: "a transcript",
} as const;

export const Evidence = ({
  v,
  onOpenSession,
}: {
  readonly v: Vulnerability;
  readonly onOpenSession: (sessionId: SessionId) => void;
}) =>
  Match.valueTags(v.evidence, {
    Proved: ({ attachments }) => (
      <section className="flex flex-col gap-2" aria-label="Evidence">
        <Kicker>Evidence · {KINDS[attachments[0]._tag]}</Kicker>
        {attachments.map((attachment, i) => (
          <Attachment key={i} attachment={attachment} onOpenSession={onOpenSession} />
        ))}
      </section>
    ),
    Reasoned: () => (
      <section className="flex flex-col gap-2" aria-label="Evidence">
        <Kicker
          trailing={
            <span className="text-caption text-text-subtle shrink-0">Reasoned from the code</span>
          }
        >
          Evidence
        </Kicker>
        <p className="text-body text-text-default">{v.attackScenario}</p>
        <p className="text-caption text-text-subtle">
          Nothing shows it happening yet: a failing test or a reproduction would make it Proved.
        </p>
      </section>
    ),
  });
