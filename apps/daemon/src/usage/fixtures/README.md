# Synthetic Usage fixtures (ENG-1371)

All files here are **100% synthetic** (fake IDs, workspaces, timestamps, prompts, and token counts) matching the on-disk contracts documented in [`docs/research/usage-sources.md`](../../../../../docs/research/usage-sources.md).

- `fx-v2-root.jsonl` + `fx-v2-child.jsonl`: `fx` v2 session logs (`~/.fx/sessions/v2/<id>/log.jsonl`) covering `--model` override over `set:prefs`, `fast_mode: true`, cached input subtraction, batched `set:usage` -> `item:model_call` flush in a child session, `purpose: "compaction"` without `set:usage`, `turn_interrupted` duplicate `generation_id` replay, and child `parent` attribution (`fxSess000001`).
- `antigravity-transcript.jsonl`: Antigravity CLI transcript (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`) covering skipped `USER_INPUT`/`GENERIC` steps, cold and cached `PLANNER_RESPONSE` rows (`input_tokens` exclusive of `cache_read_tokens`, `output_tokens` inclusive of thinking), and an `ERROR` step with billed tokens.
- `opencode-v2-rows.json`: OpenCode 2 SQLite rows (`session_v2`, `session_message`, plus a migrated duplicate in legacy `message`) covering reasoning folded into `output`, `cost: 0` -> `null` vs positive `cost`, error row skipping, Subagent `parent_id` attribution, `fork_boundary` replay skipping, and ignoring legacy `message` when `session_message` exists.
