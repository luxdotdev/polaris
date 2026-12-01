---
status: accepted (ENG-1041)
---

# Antigravity CLI replaces Gemini CLI, and OpenCode 2 replaces OpenCode 1

## Context

Polaris drove Google's models through Gemini CLI (`gemini`) over ACP. Google now ships the
Antigravity CLI (`agy`), which speaks ACP (`agy acp`) and `-p` stream-json, both supported by
Google. Gemini CLI no longer looks like Google's path forward, and the owner is more confident in
`agy`'s terms of service than in Gemini CLI's. Separately, OpenCode 2 replaced the v1 HTTP API the
OpenCode driver spoke with a new one under `/api`; the driver refused every 2.x install (ENG-571).

## Decision

**Antigravity CLI, not Gemini CLI.** The `gemini` Harness kind leaves the catalogue and a new
`antigravity` kind ("Antigravity CLI") takes its place, driven over ACP by the shared ACP driver,
the way Copilot and Cursor CLI are. Nothing migrates: no Polaris user had real Gemini CLI
sessions, so a recorded `gemini` session is left as an unknown Harness kind (kinds are open strings).

**ACP, not `-p` stream-json.** ACP carries per-call permission requests, `session/load` resume,
command updates and model switching, and the ACP driver already exists. `-p` answers permissions
only for the whole process (`--dangerously-skip-permissions`, `--mode`) and would need a driver
of its own.

**OpenCode 2 only.** The OpenCode driver moves to OpenCode 2's `/api`, and OpenCode 1 installs
report `outdated`. One kind keeps one client, one mapping and one fixture set; OpenCode updates
itself, so carrying v1 alongside isn't worth the second API.

## Considered options

- Keeping `gemini` beside `antigravity`: two Google Harnesses with separate configs and sign-ins,
  for a CLI we no longer want to recommend.
- Pointing the `gemini` kind at `agy`: a recorded session would resume a Gemini CLI conversation
  id on `agy`, and a session never changes Harness.
