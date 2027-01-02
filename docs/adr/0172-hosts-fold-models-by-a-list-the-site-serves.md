---
status: accepted
---

# Hosts fold Models by a list the site serves, and a daily job keeps it current

## Context

A Telemetry Report names a Model only if the catalogue has it; any other becomes `custom` on the
Host (ADR 0142). The catalogue was kept by hand and compiled in, so a new Model stayed `custom`
until someone added it and each Host then installed a release. Opus 5.6, Sonnet 5.6 and GPT-6.3
Astra were all missed in December 2026: `custom` reached 72% of output tokens over a week, nothing
flagged it, and that data can't be relabelled, because the real name never left the Host (ENG-1868).

## Decision

**The site serves its compiled catalogue, Daemons fold by it between releases, and a daily job opens
a pull request for Models it lacks.**

- **Served list.** `GET /api/telemetry/v1/models` answers with the Model IDs the same deployment's
  ingest accepts. Merging a catalogue change deploys both at once.
- **Fetched on the sender's tick.** A Daemon asks at most once a day, on the hourly tick it already
  has, and only while Usage Metrics may be sent. The request carries no Installation ID. The list is
  kept in `telemetry/models.json`; a failed fetch keeps the old one.
- **Still closed.** A raw Model name is reported only when it matches this build's catalogue or the
  list. Everything else stays `custom`. Ingest still decodes against its own catalogue alone.
- **Daily job.** `.github/workflows/models.yml` compares models.dev with the catalogue and opens a
  pull request with the Models, their labs and release days, and fresh prices. A person merges it.
  IDs and days must match a strict pattern, because they are written into source.
- **A warning.** The Tokens page and both MCP tools say so when over 10% of the measure is `custom`.

## Considered options

- **Only the daily job.** Simplest, but each Host stays out of date until it installs a release.
- **Accept any name that looks right**, such as `claude-opus-N-N`. Instant, but a looser pattern like
  `gpt-*` could let a private Model's name leave the Host.
- **Hosts read models.dev themselves.** Sends every Host's IP address to a third party, and ingest
  could refuse a Report naming a Model the site doesn't know yet.
- **Merge the pull request automatically.** models.dev lists variants and previews, and whether a
  Model takes security work is a person's call.

## Consequences

- Hosts need one release that can fetch the list. After that a merged pull request reaches them
  within about a day of their next tick.
- Rolling the site back to a deployment without a Model makes ingest refuse Reports that name it,
  until Hosts fetch the older list. Those Reports are lost.
- Whoever controls the site could list a name to learn which Hosts use a Model called that. The site
  already receives the Reports, and the list is public, so this would be visible.
- The job needs `MODELS_PR_TOKEN`, a fine-grained token, because GitHub starts no CI for a pull
  request opened with a workflow's own token.
