# `@polaris/command-completion`

Browser-safe Command Completion engine for Polaris Terminals (ADR 0144).

- **Zero Node APIs at runtime** — runs directly in the Desktop App renderer.
- **Lazy per-command specs** — 199 curated CLI specs compiled from `withfig/autocomplete` (MIT) into code-split ES modules under `vendor/specs/`, loaded on demand through `import()` and cached in memory.
- **Sync fast path + async generators** — `completeSync(line, cursor, ctx)` returns spec-only matches (subcommands, options, static args) synchronously in under 4 ms; `complete(line, cursor, ctx)` also runs Host-side `script`, `custom`, `filepaths`, and `folders` generators through an injected `runGenerator(request)` matching `terminal.completionGenerate` in `@polaris/protocol`.

## Commands

```sh
bun run --cwd packages/command-completion test       # watchdog test suite (fast tier)
bun run --cwd packages/command-completion typecheck  # TypeScript check
bun run --cwd packages/command-completion build      # browser ESM bundle with lazy chunks
bun run --cwd packages/command-completion vendor     # re-vendor pinned withfig/autocomplete specs
```
