---
name: mcp-design
description: >-
  Designing, building or reviewing MCP tools and servers in Polaris: the Polaris
  MCP (apps/daemon/src/mcp), the Docs MCP Server, or any tool an agent calls.
  Use when adding or changing a tool, its name, description, input schema or
  result text; when choosing a server's transport or hosting; and when auditing
  a catalog for how well agents use it.
---

# MCP design

The reader of every tool is a model that starts each Turn **fresh**: it keeps no code from last time, holds no state between conversations, and must rediscover which tools exist, what they need and in what order. Design every tool for that reader. The developer who wires an API once is the wrong reader.

Use the glossary words (CONTEXT.md): the **Polaris MCP** is the per-session tool set a Daemon gives each Agent Session; the **Docs MCP Server** serves the docs. Read `apps/daemon/src/mcp/README.md` and `tools/README.md` before touching the Polaris MCP. They hold its contracts (bindings, catalogs, revocation, idempotency).

## Rules

### Intent, not endpoints

One tool per complete thing a user wants done, named for that intent. A tool that deploys a project end to end beats four tools that create, configure, deploy and attach a domain. A tool may span several services and business rules. If a user thinks of it as one job, it is one tool.

The **API mirror** is the failure: a thin wrapper per endpoint, which makes the model order the calls, pass ids between them and recover at every step. Each fresh Turn re-solves that puzzle, and gets the nesting or a required field wrong.

### Code orchestrates, the model reasons

Put everything deterministic in code: sequencing, id passing, retries, error recovery, state, defaults the Host can infer (the caller's workspace, harness, current Turn). Ask the model only for what needs judgement or language: the intent, the text, the choice between options. An input the server can work out is an input the model can get wrong; work it out.

### Results the model can act on

Return a short **conversational result**: what happened, in words, with the few facts the next step needs. `Saved. The secret is in <file>, readable by your commands for 24 hours.` beats `{status: 200, data: {id: "sec_1"}}`.

- Lead with the answer; put structure (rows, spans, graphs) after it, and in `structuredContent` when a Client renders it.
- **Budget the context.** Cap text (the Polaris MCP's tools cap near 16,000 characters), summarise long runs, collapse repeated siblings, and say what was cut and how to get it (`since`, `limit`, a narrower filter, a cursor).
- Ids the model must pass on stay short and human-shaped (Task ids such as `A1`, session names), never opaque blobs to copy.

### Errors that say what to do next

A failure is a result too. Every error names the problem and the next action: `{code, message, fix}`, as the Polaris MCP's findings do. A refusal (`E-VISUAL-*`, `E-START-FIRST`) carries its `Fix:` line. Set MCP `isError: true` so the harness knows. An error that only says "invalid input" costs the model a guess and a retry.

### Descriptions and schemas are the interface

- The description says when to use the tool, what it returns, and its limits and side effects (an approval it triggers, a rate limit, what it never does). It is read every Turn the catalog loads, so cut every word that changes no decision.
- Name inputs as the user would say them; give each a description, its bounds and its default. Validate with Effect Schema at the boundary and reject role or identity fields the binding already knows.
- Annotate honestly: `readOnlyHint` on reads, `openWorldHint` when it reaches outside the Host. Take an optional `requestId` on anything that acts, so a retry never acts twice.
- Keep the catalog small. Every tool's name and description load into every Agent Session that has it; a tool that earns its place serves an intent no other tool does.

### Transport and hosting

Remote servers speak **Streamable HTTP**, stateless where possible, with JSON responses and no idle connection; drop SSE, which holds a connection open while idle (Vercel measured over 50% less CPU after moving off it). Bridge stdio-only clients with `mcp-remote` until they speak HTTP. On Next.js, `mcp-handler` (`createMcpHandler`) serves a route as GET, POST and DELETE. The Polaris MCP is already stateless JSON Streamable HTTP on loopback; keep it so.

## Design a tool

1. **Walk a real request by hand** with the services you have: "why is checkout slow?", "start a worker for the migration". Every tedious or repeated step is a candidate for the tool to own. Done when you can list the steps a model would otherwise take, and which of them code can do.
2. **Name the intent** and write the description first: when to use it, what comes back, its limits. Done when a model reading only the catalog would pick this tool, and no other, for the request.
3. **Write the result and error texts** before the logic, from the request's point of view. Done when each result answers the request in its first line and each error ends in a fix.
4. **Test with real scenarios** through the real transport (the Polaris MCP's tests connect the MCP SDK client over HTTP). Done when complex requests succeed on the **first try**: a model that calls twice, guesses an input or asks for clarification marks a design fault; fix the tool, not the prompt.

## Review a catalog

Apply every rule above to every tool, and report each finding with the tool, the rule, what a fresh model would do wrong, and the smallest fix. Check in particular: chains of tools a model must call in order; inputs the server could infer; results that are status objects; errors without a fix; uncapped text; missing annotations or `requestId`; tools no request needs.

## Sources

Vercel, "Building efficient MCP servers" (Andrew Qu, 2025-06-12) and "The second wave of MCP: building for LLMs, not developers" (Boris Besemer and Andrew Qu, 2025-09-09). The Polaris MCP's own contracts are in `apps/daemon/src/mcp/`.
