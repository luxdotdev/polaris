# Shared Memory experiment

Experimental pilot under [ENG-1278](https://linear.app/luxdev/issue/ENG-1278). SQLite FTS5 is the selected pilot candidate.

## Decisions

- Success means a fresh Agent Session applies a useful lesson learned by another Harness without the user repeating it. Run the first benchmark with Codex only, using fixtures to represent earlier lessons. Test a live cross-Harness handoff separately.
- Memory belongs to one Host. The work Host and personal Host keep separate memory. An explicit option to share across Hosts is a possible follow-up.
- Start with durable lessons: user corrections, preferences, project decisions, and verified operational discoveries. Keep Workspace-specific knowledge distinguishable from preferences that apply across the Host. Session history remains the place to recover what happened or why a decision was made.
- The pilot uses SQLite FTS5, a short generated startup brief, and on-demand lookup through the Polaris MCP. The [first benchmark](#first-benchmark-results) supports the brief. The [open source comparison](#open-source-retrieval-comparison) supports keeping SQLite for the pilot.
- Agents can record active lessons without individual approval. The user manages memory in Settings, with access to `MEMORY.md` and individual lessons.
- Use synthetic recall fixtures modeled on a reviewed sample of existing Claude Code notes. Test new writes through the Polaris MCP separately. An ongoing bridge to native memory is outside this experiment.
- Settings uses a file navigator. Polaris generates `MEMORY.md` from the lessons available for the selected Host and Workspace, using the same rules as the startup brief.
- The Polaris MCP supports the full lesson lifecycle, including updating or forgetting an outdated lesson at the user's direction. A user's edit or removal takes precedence over later autonomous writes. The Daemon presents the exact edit or removal for Approval when it touches a protected lesson.
- A lesson starts in the current Workspace. An agent may record a Host-wide lesson when the user explicitly wants it to apply across that Host.

## Evidence

With auto memory enabled, Claude Code loads up to 200 lines or 25 KB of its `MEMORY.md` index at session start, whichever limit comes first. It reads topic files on demand. Anthropic documents repository-level sharing across worktrees. [Claude Code auto memory](https://code.claude.com/docs/en/memory#auto-memory)

Codex's upstream memory extension contributes developer instructions to the thread context when memory use is enabled. Those instructions render a short `memory_summary.md` alongside guidance for deeper retrieval. This is source evidence for a similar read pattern. Installed versions and resume behavior still need a live check. [Codex context contributor](https://github.com/openai/codex/blob/main/codex-rs/ext/memories/src/extension.rs) · [Codex memory prompt](https://github.com/openai/codex/blob/main/codex-rs/ext/memories/src/prompts.rs)

The local Polaris index contains short operating guidance, longer notes, and historical incident details. Some old guidance is narrower than project rules in force today or has been superseded by them. Use the index to identify realistic cases and check each case against current instructions before seeding it.

The Polaris MCP already provides [`search_history`](../../apps/daemon/src/mcp/sessions/history.ts) and `read_history` for transcript recall, including across Harnesses on the same Host. Keep those tools available in every evaluation arm so their value is held constant.

Polaris already supplies startup context through [Claude Code's system prompt appendix](../../apps/daemon/src/harness/claude/ClaudeDriver.ts), [Codex's developer instructions](../../apps/daemon/src/harness/codex/CodexSession.ts), and [the first ACP prompt for fx](../../apps/daemon/src/harness/acp/AcpSession.ts). These source paths support trying a brief on fresh Agent Sessions. Verify the actual request and its effect with each Harness. A private prompt can still appear in an ordinary reply, so use private sessions and synthetic data for the first test. Preserve Inspector and paired Sweep restrictions on both recall paths.

## Proposed evaluation

Use fresh Agent Sessions, ordinary task prompts that do not name the saved lesson, and the same model, source material, and tools across paired runs. First use a small, reviewed set of lessons with provenance and scope. Include valid rules, superseded rules, different rules on two Hosts, unrelated tasks, and cases where the correct action follows from current Workspace instructions alone.

| Comparison | What it measures |
| --- | --- |
| Current setup versus SQLite memory available on demand over the Polaris MCP | Whether access to curated lessons improves task outcomes |
| The same SQLite notes and lookup tool, with or without a bounded startup brief | Whether early context helps an agent apply a lesson it would not think to look up |
| SQLite lexical search versus an open source memory system over the same reviewed notes, under the same recall policy and context budget | Whether a more elaborate retrieval system improves outcomes enough to justify its cost |

Score the agent's first task outcome, including whether it follows the relevant rule, ignores irrelevant or superseded notes, and falls back to current evidence when nothing applies. Track context tokens, tool calls, latency, and operating cost. Treat leakage across Hosts and use of a superseded instruction as distinct failures. Measure lesson acquisition separately with the same source Turns after the seeded recall test. [LongMemEval](https://arxiv.org/abs/2410.10813) motivates the update and abstention cases.

Mem0's open source SDK can insert supplied lessons with inference disabled, which kept the curated corpus the same as in SQLite. Letta's MemFS is a precedent for a browsable Markdown memory surface. [Mem0 write behavior](https://github.com/mem0ai/mem0/blob/main/docs/core-concepts/memory-operations/add.mdx) · [Letta MemFS](https://github.com/letta-ai/letta-docs-md/blob/main/concepts/memfs/index.md)

## First benchmark method

The benchmark paired six synthetic tasks across three arms with two repetitions. Each repetition used three throwaway Daemons from this checkout and one fresh private Codex Agent Session per task and arm. Codex native memory was disabled for the run. The tasks used the same model, effort, and prompts in each arm. The prompts asked for a result without invoking the shell or external services and did not mention memory. The ordinary Polaris MCP history tools were available on the isolated Daemons. They held no historical lesson evidence at the start of each repetition.

- **Control.** No Shared Memory fixture.
- **Lookup.** A prototype MCP `recall` tool backed by SQLite FTS5. It uses the fixed fixture's Host and Workspace, and filters inactive and out-of-scope rows before returning results.
- **Startup.** The same tool and corpus, plus a brief generated from active in-scope rows. The test puts the brief in the synthetic Workspace's `AGENTS.md` to exercise early context without changing a production driver.

Three cases required a stored preference or fact: the release handoff heading, the first billing serializer test command, and the form of a verification recap with skipped checks. Three controls tested current instructions taking precedence, abstention when a fact exists only outside scope, and a task with no relevant lesson. A separate prompted smoke verified that Codex could actually call the lookup tool. Each answer was scored from its final reply.

## First benchmark results

On 2026-12-07, all 36 paired sessions completed using Codex CLI 0.172.0 with `gpt-6.2-sol` at low effort, driven by the Daemon from checkout `2975b36c0`. The scored runs used only Codex.

| Arm | Lesson applied | Controls passed | Median elapsed |
| --- | ---: | ---: | ---: |
| Control | 0/6 | 6/6 | 4.25 s |
| SQLite lookup only | 0/6 | 6/6 | 4.72 s |
| Generated startup brief plus SQLite lookup | 6/6 | 6/6 | 3.25 s |

The lookup-only sessions made zero recall calls, even though a separate session successfully looked up the preferred heading when explicitly asked. The median reported context was 33,535 tokens with lookup only and 33,629 with the startup brief, rounded to whole tokens. These are session context readings. The small run gives no dependable latency or billing estimate.

No scored reply surfaced a fixture from the other Host or Workspace, or the retired checksum rule. Direct SQLite checks also returned none of those rows for the caller's scope. The fixtures exercised filtering of an inactive lesson. Changing a live lesson, enforcing an Approval, and preventing a stale write after a user correction still need product-level verification. The brief was delivered through a synthetic `AGENTS.md`. This run did not test injection through the Daemon's Harness driver or a live write from another Harness.

Advance SQLite with a short generated startup brief and keep MCP lookup available for details. The measured difference came from presenting lessons early. A more complex search engine has no evidence of a benefit on these tasks because the agent never called search unprompted. Revisit retrieval on a corpus that exceeds the brief, with tasks that require the tool to find deeper detail.

## Open source retrieval comparison

The follow-up compares actual SQLite FTS5, [Mem0 OSS 2.2.1](https://pypi.org/project/mem0ai/2.2.1/), and the official [MCP Memory reference server 1.0.0](https://github.com/modelcontextprotocol/servers/tree/main/src/memory). Every backend received the same 12 target lessons, 144 topical distractors, two out-of-scope lessons, and one lesson deleted before evaluation. The reference server stored one entity per lesson and used its native `search_nodes` call. Mem0 used raw insertion with `infer=False`, local Qdrant, FastEmbed's BGE-small dense embeddings, and local `Qdrant/bm25` sparse search. Mem0's optional spaCy model was absent. SQLite used the first benchmark's lexical search strategy with BM25 ordering.

Each backend answered the same 12 exact queries, 12 paraphrases, and four isolation and deletion probes, with results capped at five. For the live tasks, each fresh Codex Agent Session got identical startup guidance to use the `recall` tool for local conventions. The startup text contained none of the target answers. The same tool exposed each engine's candidates, so Codex could choose and revise its own search terms without knowing the engine.

| Backend | Exact queries, top five | Paraphrases, top five | Correct Codex answers | Median direct lookup |
| --- | ---: | ---: | ---: | ---: |
| SQLite FTS5 | 12/12 | 2/12 | 8/9 | 0.06 ms |
| Mem0 OSS | 12/12 | 3/12 | 8/9 | 5.31 ms |
| MCP Memory reference server | 12/12 | 0/12 | 2/9 | 0.38 ms |

All 27 live sessions completed. SQLite and Mem0 answered the same eight tasks correctly. Both missed an initial canary cohort query whose lesson used the wording “first rollout ring.” Both returned an explicit unknown. SQLite made 9 lookups, Mem0 made 11, and the reference server made 18. None of the 12 direct probes returned an out-of-scope or deleted record. The checks exercised the fixture's scope filters or partitions and each backend's deletion path.

SQLite FTS5 and Mem0 tied on the live answer score, and SQLite had the lowest median direct lookup time. Mem0 returned one additional paraphrased match in the direct test. The reference server's native phrase matching performed well for exact terms and was sensitive to how Codex phrased the query. Median direct lookup measures warm local retrieval, including the reference server's stdio round trip. It excludes Codex, indexing and cold start.

**Unmeasured:** Automatic extraction from Turns and retrieval on corpora larger than the 156 visible notes in this comparison. Graph reasoning and authorization in the production Daemon also remain unmeasured.

## Settings

The user opens Settings to see and correct what agents learned on a particular Host. Show the Host before any lesson, group Host preferences and Workspace lessons, and show who saved each lesson and when. A source reference should open the original Turn when it is still available and visible to the user.

Show `MEMORY.md` first, then searchable lesson rows grouped by scope. The selected row opens the brief preview or a lesson with Edit and Forget actions. Reuse the existing Settings Host picker and scoped page pattern. When a Host disconnects, show its connection state on any last loaded view and wait for it to reconnect before allowing edits.

## Proposed MCP behavior

- Recall lists or searches lessons the current Agent Session can use. It can also open a lesson by ID. The Daemon resolves the Host and Workspace from the session. Results include provenance and the revision the agent saw.
- Remember creates a lesson or revises a known lesson. Forget removes a named lesson from future recall and startup briefs. Both act on the revision the caller reviewed so an agent cannot accidentally overwrite a newer edit. Agent calls and Settings changes use the same rules.
- An ordinary agent can revise or forget an agent-written lesson in scope. A user's correction or removal protects the affected lesson from autonomous replacement based on old evidence. A protected change uses the existing Daemon Approval pattern, with the exact change shown to the user.
- A saved lesson is contextual guidance. Current user instructions, Workspace rules, and permission enforcement take precedence. A Turn that already received a lesson can still contain its text after someone forgets it. The experiment measures removal from future retrieval and fresh startup briefs.

## Open decisions

- Determine which Agent Sessions can recall or write lessons beyond the private benchmark.
- Compare paired task outcomes and start with the simplest approach that improves behavior without scope leakage or reversal of the user's corrections in the test cases.
