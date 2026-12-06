# Output's front tab

Which tab a session's Output shows is one XState machine per session (`machine.ts`), kept as
snapshots by `uiKey` (`store.ts`). Pickers send it events; nothing else stores a tab's "shown"
flag. The Browser and Simulator keep only their activity dots, and the Aside its draft and history.

- **States**: one per tab. `home` is the session's first tab: a Lead's Constellation, otherwise
  Changes.
- **Context**: the kept Subagent, whose tab covers every other tab until it closes, and the
  Subagent ↓'s list previews over both (`subagent.preview`; null ends it). A pick, a kept
  Subagent or an agent moving Output to its tool ends the preview.
- **Shown tab**: `shownTab` resolves `home`, and turns a tab the session can't show now (Data or
  Traces for a Turn without them, the Simulator on a Host without one, a Lead's tabs elsewhere)
  into `home`. The pick stays, so the tab comes back when it can show again.
- **Agent tools**: `agent.opened` does nothing when the tool is already shown (no Subagent or
  preview over it). It emits `dot`
  when Output is open on another tab or the user closed it. Otherwise it emits `offer` and moves
  to the tool.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> home
  state "any tab" as tab
  home --> tab: pick
  tab --> tab: pick (closes a Subagent)
  tab --> browser: agent.opened browser, Output closed and not held closed
  tab --> simulator: agent.opened simulator, Output closed and not held closed
  note right of tab
    subagent.show / subagent.close / subagent.preview / subagent.reportShown
    change only the context
  end note
```

`machine.test.ts` walks every reachable state with `xstate/graph` and checks each event's rule.
