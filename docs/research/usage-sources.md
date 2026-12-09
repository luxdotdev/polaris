# Usage and Plan Limit sources

This is the research for Linear [ENG-198](https://linear.app/luxdev/issue/ENG-198). The question is how the Daemon can give one view of token Usage, cost and subscription Plan Limits across Claude Code, Codex and OpenCode on every Host, using only what each Harness exposes or writes to disk. [ADR 0001](../adr/0001-polaris-never-touches-provider-credentials.md) forbids reading credentials. It was researched on 2026-09-28. Tags used below:

- **[src]** means read in source or in docs files.
- **[web]** means taken from websites.
- **[inferred]** means our conclusion.

Source pins:

- `steipete/CodexBar` @ `bd77ea6` (MIT)
- `ccusage/ccusage` @ `0dd85c1` (MIT)
- `pingdotgg/t3code` @ `ba79610` (MIT)
- `openai/codex` @ `33a0f76`
- `anomalyco/opencode` @ `8d05153` (MIT)
- `@anthropic-ai/claude-agent-sdk` 0.3.284

## TL;DR

1. **Every Harness exposes Plan Limits without Polaris touching credentials, except OpenCode.**
   - **Claude:** the Agent SDK's `rate_limit_event` messages, plus its experimental `get_usage`.
   - **Codex:** app-server `account/rateLimits/*`.
   - **OpenCode:** only reports a limit when a request is refused.
2. **CodexBar's easy paths are exactly what the ADR forbids.** It reads Claude Code's OAuth token from the Keychain or `~/.claude/.credentials.json` and calls `api.anthropic.com/api/oauth/usage`. It also decrypts browser cookies for claude.ai and chatgpt.com.
3. **Usage comes from the Harnesses' own logs.** The three log formats each have known traps, and ccusage (MIT) documents and handles all of them.
4. **Cost comes from Harness-reported values first (OpenCode), then from a price list.** Use LiteLLM for coverage (1-hour cache writes, pricing above 200k/272k tokens, priority and flex tiers), and models.dev as the fallback. Both are MIT.

## How CodexBar gets limits [src]

| Harness | Strategy | Allowed for Polaris? |
|---|---|---|
| Claude | Reads the OAuth token (Keychain `Claude Code-credentials` or `~/.claude/.credentials.json`), refreshes it itself, and calls `GET api.anthropic.com/api/oauth/usage` and `/profile` | No |
| Claude | Decrypts browser cookies, then calls `claude.ai/api/organizations/{org}/usage` and related endpoints | No |
| Claude | Runs `claude` in a PTY, sends `/usage` and `/status`, parses the screen, then deletes the probe's transcripts | Allowed, but fragile and wakes the Host |
| Claude | Admin API with an `sk-ant-admin` key the user supplies | Not relevant (org billing) |
| Codex | Reads `~/.codex/auth.json` and calls `chatgpt.com/backend-api/wham/usage` | No |
| Codex | Runs `codex app-server` and calls `account/read` and `account/rateLimits/read` | **Yes** |
| OpenCode | opencode.ai cookies, or the Go usage API with a key | No |

## What each Harness exposes itself

### Claude Code [src]

- **`SDKRateLimitEvent`**, streamed during a Turn:
  - `{type:'rate_limit_event', rate_limit_info:{status, resetsAt, rateLimitType, utilization, …}}`
  - `status` is one of `allowed | allowed_warning | rejected`.
  - `rateLimitType` is one of `five_hour | seven_day | seven_day_opus | seven_day_sonnet | seven_day_overage_included | overage`.
- **`query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()`** (control request `get_usage`) returns:
  - `subscription_type`
  - `rate_limits` with the `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet` and `model_scoped[]` windows, each with `utilization` (0–100) and `resets_at`
  - session cost and `model_usage`

  It needs a live query, so it can only be called while a Claude session is open.
- **`SDKUsageReport`:** the structured twin of `/usage`.
- **Statusline stdin JSON** ([docs](https://code.claude.com/docs/en/statusline)):
  - `rate_limits.five_hour`, `seven_day` and `spend_limit`, each with `used_percentage` and `resets_at` (epoch seconds). These appear only on Pro and Max, and only after the first API response.
  - It also carries `context_window.*` and `cost.total_cost_usd`.
  - A statusline in Polaris's own `--settings` file keeps limits updating while the user is In Terminal. [inferred]
- **Hooks** carry no rate-limit data. `StopFailure` only reports `rate_limit` as an error type.
- **Prior art:** T3 Code's `apps/server/src/provider/Layers/claudeUsageLimits.ts` merges `get_usage` with streamed `rate_limit_event`s.

### Codex [src]

These are in `app-server-protocol/src/protocol/common.rs` and `v2/account.rs`:

- **`account/rateLimits/read`** returns:
  - `rateLimits`: a `RateLimitSnapshot` with `primary` and `secondary` windows, each `{usedPercent, windowDurationMins, resetsAt}`, plus `credits`, `planType` and `rateLimitReachedType`.
  - `rateLimitsByLimitId`
  - `ordinaryUsageAllowed`
- **`account/rateLimits/updated`** is a sparse notification. Merge it into the last read.
- **`thread/tokenUsage/updated`** carries per-thread tokens.
- **Rollout JSONL:** an `event_msg` with `payload.type: "token_count"` carries `info{total_token_usage, last_token_usage, model_context_window}` and `rate_limits`. This is the offline fallback.
- **Prior art:** T3 Code's `codexUsageLimits.ts`.

### OpenCode [src]

- There is no proactive limit API.
- `packages/llm/src/route/executor.ts` parses the `x-ratelimit-*` and `anthropic-ratelimit-*` headers, but only onto errors.
- `session/retry.ts` tags retries as `account_rate_limit` or `free_tier_limit`, with `limitName` and `retry-after`.
- So OpenCode gives us "limit reached, resets in X" and nothing else.

## Where Usage lives on disk

**Claude Code** [src: ccusage `ccusage-config/src/config.rs`, CodexBar `docs/claude.md`]
- **Location:**
  - `$CLAUDE_CONFIG_DIR` (ccusage treats it as a comma-separated list)
  - else `~/.config/claude/projects` and `~/.claude/projects/**/*.jsonl`
- **Rows:** `type: "assistant"` lines with `message.usage`:
  - `input_tokens`, `output_tokens`
  - `cache_creation_input_tokens` (split into `ephemeral_5m` and `ephemeral_1h`, which are priced differently)
  - `cache_read_input_tokens`
- **Traps:**
  - Streaming writes repeated snapshots of one response. Dedup on `message.id` + `requestId`, with the last one winning, or on `sessionId` + `message.id` when there's no `requestId`.
  - Skip the `<synthetic>` model.
  - Watch for sidechain and copied records.

**Codex** [src: ccusage `adapters/codex/src/README.md`]
- **Location:** `${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-*.jsonl` and `archived_sessions/`. If the same file is in both, the active copy wins.
- **Traps:**
  - `total_token_usage` is cumulative, and `last_token_usage` is the per-Turn delta. Where only totals exist, diff them.
  - `cached_input_tokens` is part of `input_tokens`, and `reasoning_output_tokens` is part of `output_tokens`.
  - The Model comes from `turn_context`.
  - Forks and Subagents replay the parent's history. Skip up to `task_started` or `inter_agent_communication(_metadata).trigger_turn`.
  - The service tier comes from `thread_settings_applied.service_tier`.

**OpenCode** [src: `packages/core/src/database/database.ts`, `session/sql.ts`]
- **Location:** `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db` (or `opencode-<channel>.db`, or `$OPENCODE_DB`). Legacy JSON lives under `storage/message/`.
- **Tables:**
  - `message.data` (JSON) has `cost` and `tokens{input, output, reasoning, cache{read, write}}`.
  - `session` has aggregate columns.
- **Trap:** forks copy the parent's rows. Skip rows with `seq` at or below `fork_boundary`.

## Price lists [src]

| List | Licence | Coverage | Cadence |
|---|---|---|---|
| LiteLLM `model_prices_and_context_window.json` | MIT (outside `enterprise/`) | About 4.4k entries. Has per-token keys for cache read and creation, `_above_1hr`, `_above_200k_tokens` and `_above_272k_tokens`, `_priority`, `_flex` and `_batches`. | Several commits a day |
| models.dev (`anomalyco/models.dev`, `https://models.dev/api.json`) | MIT | `cost.{input, output, cache_read, cache_write}` per million tokens, plus `tiers[]`. Some Anthropic entries have no >200k tier and no 1-hour cache-write price. | Many commits a day |

ccusage now prices from models.dev. OpenCode uses it too.

## Code we may adapt

Adapting code from any of these is fine with attribution under AGENTS.md:
- ccusage (Rust)
- CodexBar (Swift)
- T3 Code (TS)
- OpenCode (TS)

The Claude Agent SDK is not open source. We depend on it, but don't copy from it.

---

## Per-Harness Usage contracts: fx, Antigravity, OpenCode (ENG-1371)

Researched on 2026-12-09 on a Mac Studio against installed Harnesses (`fx 0.0.19`, `agy 1.5.27`, `opencode 2.4.3`), the Daemon's existing drivers (`apps/daemon/src/harness/{acp,opencode}`), `@agentclientprotocol/sdk@1.5.1`, and `anomalyco/opencode` (MIT). Tag **[observed]** marks facts verified directly against on-disk logs on this Host (read-only).

### Decided source per Harness

The three ENG-1371 Harnesses and Muse Code (ENG-1420) write usable, per-request token usage to disk covering both Polaris Agent Sessions and outside-Polaris work. None needs the ACP fallback.

| Harness | Decided source | Format | Incremental scan | `harnessCursor` match | ACP fallback needed? |
|---|---|---|---|---|---|
| `fx` | `${FX_HOME:-~/.fx}/sessions/v2/<id>/log.jsonl` | Append-only JSONL | Byte offset + per-file `files.state` | `session_created.parent ?? session_created.id` | No |
| `antigravity` | `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl` | Append-only JSONL | Byte offset (`scanLines`) | `<id>` directory UUID (optional parent walk via `conversation_summaries.db`) | No |
| `opencode` | `$OPENCODE_DB` else `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode*.db` | SQLite WAL (`session_message` + `session_v2`) | Read-only SQL query by `time_updated >= cursor` | `session_message.session_id` (walk `session_v2.parent_id` to root) | No |
| `muse` | `${XDG_DATA_HOME:-~/.local/share}/muse/sessions/YYYY/MM/DD/<id>/session.jsonl` | Append-only JSONL | Byte offset (`scanLines`) | Session UUID from `stream.id` | No |

Synthetic fixtures for HU2 live under `apps/daemon/src/usage/fixtures/` (`fx-v2-root.jsonl`, `fx-v2-child.jsonl`, `antigravity-transcript.jsonl`, `opencode-v2-rows.json`).

---

### fx / Codex double-count answer [observed] [src]

**No double-count occurs.** `fx` does **not** write Codex-format rollouts under `~/.codex` or `$CODEX_HOME`, even when its `model_call` records report `"provider": "codex"`.

Evidence observed on this Host (2026-12-06 through 2026-12-09):

- All **411** Codex rollouts under `~/.codex/sessions` carry `session_meta.payload.originator` in `{"polaris": 265, "Claude Code": 136, "Codex Desktop": 7, "codex_exec": 3}` — **0** from `fx`.
- Between `2026-12-08T00:00Z` and `2026-12-09T05:10Z`, `fx` wrote **232** sessions under `~/.fx/sessions/v2` (**42** in the last 4 hours alone), while `~/.codex/sessions` had **66** rollouts (**5** in the last 4 hours, all `originator: "polaris"`).
- **0** of `fx`'s 12-char session IDs appear in Codex thread IDs.
- Cross-checking all **17,379** `fx` v2 `model_call` records against all **7,046** Codex `token_count` events from Dec 6–9 yields **0** exact `(epoch_second, input_tokens, output_tokens)` matches.
- In `fx`, `"provider": "codex"` identifies the ChatGPT/Codex OAuth API backend (using `~/.fx/chatgpt-auth.json`), never Codex CLI's `$CODEX_HOME/sessions` store. Indexing `~/.fx/sessions/v2` alongside `$CODEX_HOME/sessions` is safe.

---

### fx (`harness: "fx"`) [observed] [src]

- **Path and discovery:**
  - Root: `${FX_HOME:-~/.fx}/sessions/v2` (matches `FX.configDir` in `apps/daemon/src/harness/acp/harnesses.ts`).
  - Files: `<root>/<session_id>/log.jsonl`, skipping hidden directories such as `.tmp` (session IDs match `/^[A-Za-z0-9_-]{1,64}$/`, same regex as `apps/daemon/src/harness/acp/fxProviderJournal.ts`).
  - **Legacy v1 files (do not index by default):** `~/.fx/usage.jsonl` (`kind: "generation"`) and `~/.fx/sessions/<v1-id>/usage-v2.json` stopped updating in September 2026 when `fx` moved to `sessions/v2`. Reading only `sessions/v2` avoids double-counting any migrated sessions and matches the `fx >= 0.0.18` driver requirement (`packages/protocol/src/harnesses.ts`).
  - **Watcher root:** `${FX_HOME:-~/.fx}/sessions/v2`.
- **Record format:** Compact append-only JSONL (`v: 1`, `seq`, `ts` in epoch ms, `kind`, optional `turn`/`key`/`type`/`data`/`value`, `crc`).
- **Fast-path `scanLines` markers:** `'"kind":"session_created"'`, `'"key":"prefs"'`, `'"key":"usage"'`, `'"kind":"snapshot"'`, `'"type":"model_call"'`.
- **Which lines carry usage, and how they pair (verified exact across 382 / 382 sessions, 17,069 turn calls, 46 compaction calls, 256 replayed duplicates):**
  1. `kind: "session_created"`: establishes `sessionId = id` (fallback: parent directory name) and `native = parent ?? id` (`role: "child"` sessions carry their parent's 12-char session ID in `parent`).
  2. `kind: "set", key: "prefs"` (and `kind: "snapshot"` `state.prefs`): tracks `fast_mode: boolean` (`true` -> append `-fast` suffix). **Trap:** do **not** take `model` from `set:prefs` — when Polaris launches `fx acp --model <id>`, `set:prefs` stays at the user's default model (`107` calls differed on this Host, e.g., `gpt-6.2-sol` in `prefs` vs `gpt-daybreak-blue-latest` in `model_call`).
  3. `kind: "set", key: "usage"`: carries **cumulative session totals** `{ input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens }` for `purpose: "turn"` calls only. Diff against the previous `set:usage` in `files.state` to get the per-call delta `(dIn, dOut, dCR, dCW, dReas)`. If all deltas are `0`, ignore; otherwise push `{ ts, dIn, dOut, dCR, dCW, dReas, fast }` onto a FIFO `pending` queue in `files.state`.
  4. `kind: "item", type: "model_call"`: carries authoritative `data.model` (`data.served_model ?? data.model`), `data.generation_id`, `data.at_ms`, `data.purpose` (`"turn"` | `"compaction"`), `data.outcome`, `data.finish`, `data.input_tokens`, and `data.output_tokens`.
     - Skip lines where `input_tokens` and `output_tokens` are both null/absent or both `0` (failed/cancelled calls with no billed tokens).
     - **Compaction calls (`data.purpose === "compaction"`):** `fx` never increments `set:usage` for compaction calls (`46` observed). Emit directly from `model_call` with `cacheRead = 0`, `cacheWrite = 0`, `reasoning = 0`.
     - **Turn calls (`data.purpose !== "compaction"`):**
       - First check if `generation_id` was already seen (or rely on SQLite's `dedupe` key + a per-file `seen` check before popping `pending`): **Trap (`turn_interrupted` replay):** when `fx` supersedes and restarts an interrupted turn (`item:superseded` + `turn_interrupted`), it re-emits the interrupted turn's `item:model_call` lines into the new turn with identical `generation_id` and `at_ms`, without updating `set:usage` (`256` duplicates across `9` sessions). Replayed `model_call`s must not consume `pending` entries or insert duplicate rows.
       - Pop the first entry in `pending` where `dIn === data.input_tokens && dOut === data.output_tokens`. **Trap (batched flush):** `3,113` of `17,050` calls flushed `item:model_call` in a batch at turn end while `set:usage` wrote live (`at_ms` matches `set:usage.ts` within milliseconds). Keeping unpaired `pending` deltas in `files.state` across incremental passes handles mid-turn reads cleanly without losing or duplicating calls.
       - Emit the row combining `pending`'s 5-field breakdown with `model_call`'s authoritative `model`, `generation_id`, and `at_ms`.
- **Child / subagent sessions [observed]:** `role: "child"` sessions write their own `sessions/v2/<child_id>/log.jsonl`. Parent `set:usage` does **not** roll up child usage (verified exact: parent `last(set:usage)` equals sum of unique parent turn `model_call`s alone). Index every `sessions/v2/<id>/log.jsonl` file; set `native` to the root ancestor (walking `parent` if nested) so subagent tokens attribute to the parent Agent Session.
- **Field mapping to `usage` columns:**
  - Verified on `provider: "codex"` (`382` sessions): `dIn` includes `dCR` and `dCW`; `dOut` includes `dReas` (same convention as OpenAI/Codex). Clamp `cacheRead = Math.min(dCR, dIn)` and `cacheWrite = Math.min(dCW, dIn - cacheRead)` as in `codex.ts`. *[inferred]* If a future non-Codex `fx` provider logs exclusive `input_tokens` (where `dCR + dCW > dIn`), check live logs for that provider before assuming inclusive input.
  - `input`: `dIn - cacheRead - cacheWrite` (for compaction: `data.input_tokens`)
  - `cache_read`: `cacheRead` (compaction: `0`)
  - `cache_write`: `cacheWrite` (compaction: `0`)
  - `cache_write_1h`: `0` (`fx` does not split 5m vs 1h cache writes)
  - `output`: `dOut` (already includes `reasoning_tokens`; compaction: `data.output_tokens`)
  - `reasoning`: `dReas` (compaction: `0`)
  - `context`: `dIn` (whole prompt; compaction: `data.input_tokens`)
  - `cost`: `null` (`v2` logs carry no USD cost; Client estimates from price table)
- **Model and service tier:** `base = data.served_model ?? data.model ?? "unknown"`; `model = fast ? `${base}-fast` : base` (when `fast_mode === true` in `set:prefs`; matches `packages/client/src/usage/prices.ts`).
- **Timestamp:** `data.at_ms ?? setUsage.ts` (epoch ms UTC).
- **Dedup key:** `fx\u0000${sessionId}\u0000${generation_id}` when `generation_id` is non-empty; else `fx\u0000${sessionId}\u0000${ts}\u0000${base}\u0000${dIn}\u0000${dOut}`.
- **Native session link:** `AcpSession.ts` emits `CursorAssigned({ cursor: agent.sessionId })`, which is the 12-char `sessions/v2/<id>` directory / `session_created.id` (`FX.resumeArgs` passes `--resume <cursor>`). Setting `native = rootParent ?? sessionId` matches `session_map(harness = 'fx', native)` directly.

---

### Antigravity CLI (`harness: "antigravity"`) [observed] [src]

- **Path and discovery:**
  - Root: `~/.gemini/antigravity-cli/brain` (matches `ANTIGRAVITY.configDir` in `apps/daemon/src/harness/acp/harnesses.ts`; `agy acp --help` confirms default `--gemini-dir .gemini` and `--app-data-dir antigravity-cli` with no env override).
  - Files: `<root>/<conversation_id>/.system_generated/logs/transcript.jsonl`.
  - **Completeness verified [observed]:** across all **211** rows in `conversation_summaries.db`, **109 / 109** conversations with `step_count > 0` have `transcript.jsonl`; **0** non-empty conversations lack it.
  - **What NOT to index:**
    - Do **not** index `transcript_full.jsonl`: it carries identical `PLANNER_RESPONSE` token fields alongside untruncated tool payloads and would double-count.
    - Do **not** decode `conversations/<id>.db` protobuf blobs (`gen_metadata` / `steps`): undocumented binary schema; `transcript.jsonl` is the stable JSONL projection written live step-by-step during each Turn (verified on a live session).
    - `~/.gemini/antigravity` on this Host contains only `skills/` and `global_skills/` (no `brain/` or `conversations/`).
  - **Watcher root:** `~/.gemini/antigravity-cli/brain`.
- **Record format:** Append-only JSONL, one JSON object per step (`step_index`, `source`, `type`, `status`, `created_at`, plus type-specific fields).
- **Fast-path `scanLines` markers:** `'"PLANNER_RESPONSE"'`.
- **Which lines carry usage:** `type === "PLANNER_RESPONSE"` lines with at least one positive token count (`input_tokens`, `cache_read_tokens`, `output_tokens`).
  - Observed across 109 files / **1,519** `PLANNER_RESPONSE` lines: `1,519 / 1,519` carried token fields, `0` lacked `model` or `created_at`, `0` had duplicate `step_index` within a file.
  - Include `status === "ERROR"` when it carries tokens (`1` observed: `3,586` input, `178` output — real provider tokens billed before the error).
- **Field mapping to `usage` columns (verified against `transcript.jsonl`, `conversations/<id>.db` `gen_metadata` protobuf, and recorded `agy acp` `PromptResponse.usage` in `apps/daemon/src/harness/acp/testing/fixtures/antigravity-turn.jsonl`):**
  - **Uncached `input_tokens` proof:** consecutive steps satisfy `prev.input_tokens + prev.cache_read_tokens ≈ next.cache_read_tokens` (e.g., `42729 + 0 -> 42730`, `14458 + 42730 = 57188 -> 57186`), and `antigravity-turn.jsonl` satisfies `inputTokens (31884) + cachedReadTokens (84951) + outputTokens (391) === totalTokens (117226)`. Therefore `input_tokens` is **exclusive** of `cache_read_tokens`.
  - **Reasoning folded in `output_tokens` proof:** `gen_metadata` protobuf breaks output into response + thinking fields summing identically to `transcript.jsonl`'s `output_tokens` (e.g., `423 + 246 = 669`, `335 + 306 = 641`), matching `antigravity-turn.jsonl` where `thoughtTokens (244)` is already inside `outputTokens (391)`.
  - `input`: `input_tokens ?? 0`
  - `cache_read`: `cache_read_tokens ?? 0`
  - `cache_write`: `cache_write_tokens ?? 0` (absent in current `agy 1.5.27` logs; Gemini implicit caching reports no cache-write count)
  - `cache_write_1h`: `0`
  - `output`: `output_tokens ?? 0` (already includes thinking/reasoning tokens)
  - `reasoning`: `thought_tokens ?? thinking_tokens ?? reasoning_tokens ?? 0` (`0` in current `transcript.jsonl`, which omits the thinking-token split; never add it onto `output`)
  - `context`: `(input_tokens ?? 0) + (cache_read_tokens ?? 0) + (cache_write_tokens ?? 0)`
  - `cost`: `null` (not logged)
- **Model and service tier:** `model` as logged (e.g., `gemini-4-neon-high`, `gemini-4-neon-medium`, `gemini-4-neon-low`). No service tier field.
- **Timestamp:** `Date.parse(created_at)` (RFC 3339 UTC string, e.g. `"2026-12-09T05:05:17Z"`). Skip lines with invalid/missing `created_at`.
- **Dedup key:** `antigravity\u0000${conversationId}\u0000${step_index}` (verified 0 collisions across all 1,519 responses).
- **Native session link and subagents:**
  - `AcpSession.ts` emits `CursorAssigned({ cursor: agent.sessionId })`, which is the `<conversation_id>` UUID directory name under `brain/` (`ANTIGRAVITY.resumeArgs` passes `--conversation <cursor>`).
  - Subagent conversations (`parent_conversation_id != ""` in `conversation_summaries.db`, `10` observed) write their own `brain/<child_id>/.system_generated/logs/transcript.jsonl` with **0** overlapping events in the parent's `transcript.jsonl`. Index all of them; HU2 may optionally read the `conversation_id -> parent_conversation_id` map read-only from `conversation_summaries.db` (opened with `file:<path>?mode=ro&immutable=1` to avoid touching WAL/SHM) and walk to the root UUID for `native` so subagent tokens attribute to the parent Agent Session.

---

### OpenCode (`harness: "opencode"`) [observed] [src]

- **Path and discovery:**
  - `$OPENCODE_DB` if set and non-empty.
  - Otherwise `${XDG_DATA_HOME:-~/.local/share}/opencode/`: `opencode.db` plus any channel databases matching `opencode-*.db` (e.g. `opencode-beta.db`), ignoring `-wal`/`-shm` sidecars as distinct DB paths.
  - **Watcher root:** `${XDG_DATA_HOME:-~/.local/share}/opencode` (or `dirname($OPENCODE_DB)`). Watching the directory rather than `opencode.db` alone is required because SQLite WAL writes append to `opencode.db-wal` without changing `opencode.db`'s mtime or size until checkpoint.
  - **Legacy `storage/message/` JSON:** obsolete on OpenCode >= 2.4.3 (Polaris's `minVersion` in `packages/protocol/src/harnesses.ts`; on this Host `storage/migration` = `1` and `storage/message/` does not exist). Do not scan it when `opencode.db` is present.
- **Record format:** SQLite database (WAL mode), opened strictly **read-only** (`new Database(path, { readonly: true })` with `PRAGMA busy_timeout = 2000`; if the directory is read-only or another process holds a lock preventing `-shm` open, retry with URI `file:<path>?mode=ro&immutable=1` only as a fallback — note `immutable=1` ignores uncheckpointed `-wal` frames, so plain `{ readonly: true }` is preferred when permitted).
- **Table selection (anti-double-count rule) [observed]:**
  - Check `sqlite_master` for `session_message` and `session_v2` (OpenCode 2.x).
  - **When `session_message` exists:** read **ONLY `session_message`** (joined with `session_v2`). **Never** also read legacy `message`: OpenCode 2 migrates all v1 `session` and `message` rows into `session_v2` and `session_message` (verified **11/11** sessions and **228/228** messages overlap on this Host).
  - **When only `message` exists (OpenCode 1.x):** fall back to `message` where `json_extract(data, '$.role') = 'assistant'`.
  - **Do not use `session_v2` aggregate columns** (`tokens_input`, etc.): they lack per-request timestamps, per-request Models, and per-request prompt `context` needed for long-context pricing, and include small auxiliary calls without message rows (e.g. 6–11 token title generation observed on `2.4.3` sessions).
- **Which rows carry usage:**
  - `session_message` rows with `type = 'assistant'` whose parsed JSON `data.tokens` has `(input + output + reasoning + cache.read + cache.write) > 0`.
  - Skip error/placeholder assistant rows with missing or all-zero `data.tokens` (e.g. `finish: "error"`).
  - **Fork deduplication (`session_v2.fork_boundary`) [src] [web]:** join `session_v2 s ON s.id = sm.session_id`. When `s.fork_boundary IS NOT NULL`, skip copied parent rows at or before the boundary:
    - If `fork_boundary` parses as a non-negative integer `N`: skip `sm.seq <= N`.
    - If `fork_boundary` parses as JSON `{ type: "through", messageID }` (OpenCode 2's JSON shape): resolve `boundarySeq` from `SELECT seq FROM session_message WHERE session_id = s.id AND id = ?` and skip `sm.seq <= boundarySeq`.
- **Incremental SQLite polling:**
  - OpenCode inserts a `session_message` row when streaming starts and `UPDATE`s the same row (`time_updated` advances) when the call finishes and writes `data.tokens` and `data.finish` (observed `time_updated - time_created` up to 48 s).
  - Do **not** skip indexing when `stat(opencode.db).size` is unchanged (WAL writes grow `opencode.db-wal`). Check `stat(dbPath)` + `stat(dbPath + "-wal")` (mtime/size/ino) or run the indexed watermark query directly.
  - Store `{ table, lastUpdatedMs }` in `files.state`. Query `WHERE sm.type = 'assistant' AND sm.time_updated >= $since ORDER BY sm.time_updated, sm.id`. Use `INSERT INTO usage ... ON CONFLICT(dedupe) DO UPDATE` (and touch the bucket if counts changed) so an assistant message first seen mid-stream is updated when its final token counts land.
- **Field mapping to `usage` columns (verified across 208/208 v1 rows with `tokens.total`, 212 v2 rows, and `apps/daemon/src/harness/opencode/context.ts`):**
  - `tokens.input` is **non-cached input only** (`input < cache.read` on both Anthropic and OpenAI providers, e.g., `input: 2, cache.read: 60633`, `input: 4832, cache.read: 46592`).
  - `tokens.reasoning` is **separate from `tokens.output`** (`reasoning > output` in `47 / 160` rows; `tokens.total === input + output + reasoning + cache.read + cache.write` in `208 / 208` rows). Fold reasoning into `output` to match `TokenCounts` and Codex:
  - `input`: `tokens.input ?? 0`
  - `cache_read`: `tokens.cache?.read ?? 0`
  - `cache_write`: `tokens.cache?.write ?? 0`
  - `cache_write_1h`: `0` (OpenCode does not split 5m vs 1h cache writes)
  - `output`: `(tokens.output ?? 0) + (tokens.reasoning ?? 0)`
  - `reasoning`: `tokens.reasoning ?? 0`
  - `context`: `input + cache_read + cache_write`
  - `cost`: `typeof data.cost === "number" && data.cost > 0 ? data.cost : null`. **Critical trap:** OpenCode writes `cost: 0` for subscription/OAuth providers (`openai`, `claude-agent` — `216 / 216` rows on this Host had `cost: 0`). Storing `0` instead of `null` marks all tokens as covered by `reportedCost` in `apps/daemon/src/usage/query.ts` (`u.cost IS NOT NULL`) and suppresses API-equivalent cost estimation in `packages/client/src/usage/cost.ts` (violating `CONTEXT.md`). Positive `cost` values (paid API providers) are preserved.
- **Model and service tier:**
  - `session_message` (v2): `data.model.providerID && data.model.id ? `${data.model.providerID}/${data.model.id}` : (data.model.id ?? "unknown")` (matches `OpenCodeSession.ts`; `packages/client/src/usage/prices.ts` already strips a `provider/` prefix during lookup).
  - Legacy `message` (v1): `data.providerID && data.modelID ? `${data.providerID}/${data.modelID}` : (data.modelID ?? "unknown")`.
  - `data.model.variant` (`"default"`, `"medium"`, `"high"`) is reasoning effort, not a fast/priority service tier; do not append `-fast`.
- **Timestamp:** `data.time?.completed ?? data.time?.created ?? sm.time_created` (epoch ms UTC).
- **Dedup key:** `opencode\u0000${sm.id}` (`sm.id` is a globally unique `msg_<ulid>`).
- **Native session link and subagents:**
  - `OpenCodeSession.ts` emits `CursorAssigned({ cursor: sessionId })`, matching `session_v2.id` (`ses_...`).
  - Subagent sessions have `session_v2.parent_id` pointing to their parent session (distinct from `fork_session_id`). Walk `parent_id` in `session_v2` to the root session ID (with a cycle guard) for `native` so Subagent usage attributes to the parent Agent Session.

---

### Muse Code (ENG-1420)

Measured on 2026-12-09 with Muse Code 1.4.28 in an isolated home and `XDG_DATA_HOME`. Two real `muse acp --provider echo` Turns confirmed the path, envelope and equality of the ACP `sessionId`, directory UUID and `stream.id`. Echo emits zero tokens. A real `muse exec` Turn against a loopback Responses stub confirmed nonzero usage, including cached input and reasoning, without signing in or spending provider quota. The fixture preserves the relevant lines from both runs.

- **Source:** `${XDG_DATA_HOME:-~/.local/share}/muse/sessions/YYYY/MM/DD/<id>/session.jsonl`. Only regular logs in dated UUID directories count. Do not read the `.msp-view-*` materializations, snapshots, `session-index.db`, or credentials.
- **Record:** v1 `runtime.session` envelope, `payload.kind = "run"`, `payload.event.kind = "model_completed"`. Each such completion holds one model call, with the Model in `payload.event.model` when available and its timestamp in `recorded_at` (Unix microseconds). Skip the parallel `goal_usage_attribution` records; they repeat the same usage.
- **Tokens:** Muse 1.4.28's exported MSP schema says the raw `input_tokens` can include cache or report it separately. Prefer the completion's counted-once `usage.prompt_tokens` when present; offline `view/page` projected a recorded prompt of 140 for a completion with 100 raw input, 30 cache reads and 10 cache writes. Subtract cache reads and writes from that prompt total for uncached input. The measured loopback Responses fixture omitted `prompt_tokens` and reported 100 inclusive input (30 cache reads) and 20 output (5 reasoning). For legacy completions, Muse's embedded usage contract identifies Anthropic's combined `cached_tokens` (reads plus writes), whereas Responses reports read hits; use that split when distinguishable. If cache exceeds raw input, count it separately rather than discarding the completion. Otherwise use the measured inclusive convention when legacy counters cannot distinguish the two. `output_tokens` includes `reasoning_tokens`. No cost was reported.
- **Incremental:** keep the byte offset of the last newline. On replacement or truncation, the stable `payload.source_run_record_id` deduplicates re-enveloped calls even if the outer record id changes. Reject a record when its stream UUID does not match the directory. The shared session map links `stream.id` to the Polaris Agent Session, or leaves it unlinked for usage outside Polaris. No ACP usage fallback.

---

### ACP fallback contract (for Harnesses with no usable disk log) [src]

Checked against `apps/daemon/src/harness/acp/protocol.ts`, `apps/daemon/src/harness/acp/translate.ts`, `@agentclientprotocol/sdk@1.5.1`, and the recorded fixtures `antigravity-turn.jsonl`, `fx-ask-turn.jsonl`, and `fx-auto-turn.jsonl`:

1. **`session/update` `usage_update` is NOT a token-usage source:** in ACP v1 (`zUsageUpdate`), `usage_update` carries only `{ used: number, size: number, cost?: { amount, currency } }` — current context-window fill, already translated into `HarnessEvent.ContextUsed`. It cannot produce per-request `input` / `cacheRead` / `cacheWrite` / `output` / `reasoning` counts (consecutive `used` diffs miss repeated cached prompt reads across tool loops and omit output/reasoning splits).
2. **`session/prompt` `PromptResponse.usage` is the real ACP fallback:** in ACP v1 (`zPromptResponse`), a finished prompt may carry Turn-aggregate `usage`: `{ inputTokens, outputTokens, cachedReadTokens?, cachedWriteTokens?, thoughtTokens?, totalTokens? }` (note `fx` sends `cacheReadTokens`/`cacheWriteTokens`/`reasoningTokens` spellings).
3. **When to apply:** only for an ACP Harness that has **no** disk indexer (never enabled alongside a disk indexer for `fx` or `antigravity`, or every Polaris Turn would double-count).
   - **Capture:** decode optional `usage` on `PromptResponse` in `AcpSession.ts` and report to `UsageIndex` at `TurnEnded` with `native = agent.sessionId`, `ts = Date.now()`, `model = currentModel ?? "unknown"`, `dedupe = acp\u0000${agent.sessionId}\u0000${turnId}`.
   - **Limits:** covers only Turns run through Polaris; reports one Turn-aggregate row rather than per-request rows, so `context` over-approximates single-request prompt size on multi-step Turns (do not apply long-context threshold pricing unless the Harness exposes single-request prompt size).

---

### Consumer handoff notes

- **HU2 (Daemon indexers — `apps/daemon/src/usage/`):**
  - Extend `UsageHarness` in `indexer.ts` and `HARNESSES` in `UsageIndex.ts` to `["claude", "codex", "fx", "antigravity", "opencode"]`.
  - Add watcher roots in `UsageIndex.ts`: `${FX_HOME:-~/.fx}/sessions/v2`, `~/.gemini/antigravity-cli/brain`, and `${XDG_DATA_HOME:-~/.local/share}/opencode` (or `dirname($OPENCODE_DB)`).
  - Prefix all new `usage.dedupe` keys with `<harness>\u0000` so they can never collide with Codex's unprefixed `dedupe` key in the shared `usage(dedupe TEXT UNIQUE)` column.
  - Existing `usage` table columns already fit all three Harnesses; no `SCHEMA_VERSION` bump is needed unless changing existing Claude/Codex rows.
  - `AcpSession.ts` and `OpenCodeSession.ts` already emit `CursorAssigned` -> `SessionCursorUpdated`, so `UsageSessions` and `session_map` link Polaris Agent Sessions automatically once the new Harnesses are in `HARNESSES`.
- **HU3 (Usage page labels & pricing — `apps/desktop` & `packages/client/src/usage/`):**
  - `packages/ui/src/tokens/harness.ts` (`HUE_SLUGS`) and `packages/ui/src/lib/hue.ts` (`harnessHue`) already define hues and catalogue display names for `fx` (`fx`), `antigravity` (`Antigravity CLI`), and `opencode` (`OpenCode`). `UsageChart.tsx`, `UsageTokens.tsx`, and `UsagePage.tsx` consume `harnessHue(h)` and `hueVar(h)` dynamically, and `UsagePage.tsx` already displays the OpenCode Plan Limit aside when `summary.harnesses.includes("opencode")`.
  - Check `UsageTokens.tsx`'s `w-[120px]` Harness column width against `Antigravity CLI` (plus its `size-2` colour swatch and `gap-1.5`) so the label never clips or wraps awkwardly.
  - In `packages/client/src/usage/prices.ts`, `resolvePrice` currently strips `provider/` and `-fast` suffixes but not Antigravity's effort suffixes (`-(none|low|medium|high|xhigh|max)` on e.g. `gemini-4-neon-high`). Add effort-suffix fallback in `resolvePrice` if price lists carry the base Gemini model ID without effort suffixes (keeping the logged model ID in UI rows).
