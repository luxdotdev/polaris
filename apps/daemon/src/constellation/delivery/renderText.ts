import type { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { admitAttributedText } from "../../store/attributedText.ts";
import type { ProtectTransfer } from "../../store/EventStore.ts";
import type { WorkerText } from "../statusPrivacy.ts";

/** Under the writer, admit the sources requested by the renderer, not every Session in the graph. */
export const renderLocalText = Effect.fnUntraced(function* (
  recipient: SessionId,
  protect: ProtectTransfer,
  render: (allow: WorkerText) => string
) {
  const requested = new Set<SessionId>();

  const text = render((source, hasText) => {
    if (!hasText || source === recipient) return true;

    if (source === undefined) return false;
    requested.add(source);

    return true;
  });

  const visible = new Set(
    yield* Effect.filter(requested, (source) =>
      admitAttributedText([source], recipient, protect, true)
    )
  );

  return visible.size === requested.size
    ? text
    : render(
        (source, hasText) =>
          !hasText || source === recipient || (source !== undefined && visible.has(source))
      );
});
