/** The quiet line naming the hosts a Daybreak pick isn't saved on (ADR 0147); nothing without one. */
export const LeftOutNote = ({ line }: { readonly line: string | null }) =>
  line === null ? null : (
    <p data-testid="left-out" className="text-caption text-text-subtle basis-full">
      {line}
    </p>
  );
