# Checkout Data Sources (ENG-644)

`DataSources.layer` uses EventStore only to read `record.session.cwd`, HostSecrets to keep
manual-source passwords, and `DataSourceAccess` to attach approval state. Sessions in the same
checkout share stable ids (SHA-256 of the real checkout path + NUL + name), manual sources and labels.
The access policy reads local sources and applies remembered approvals to remote sources. It is independent of the Engine so the Engine, MCP and RPCs share one instance.

`list` and `resolve` read configuration afresh; no polling, cross-request cache or extra file watcher is installed.
`watch` subscribes before reading its snapshot, then updates on manual-source and label mutations.
Filesystem edits are reflected on the next request, watch subscription or explicit internal refresh.
Discovery omits `reachable` until a connection is tried; it performs no database connection probe.

Discovery reads the root environment files listed below, root/`prisma/schema.prisma`, root `drizzle.config.{ts,js,mjs}`,
Rails `config/database.yml` development, root or one-directory-deep Django `settings.py`, and the
four compose filenames. Environment precedence, lowest first: `.env`, `.env.local`,
`.env.development`, `.env.development.local`. Production, staging and test are separate sources
(`app (production)`); examples, samples, templates, vaults and keys are ignored. A key has one
source; an env reference from Prisma/Drizzle does not duplicate it. DATABASE_URL is named `app`;
other keys and compose services are lowercased. Manual sources shadow discovery by name.

A manual server source may carry a TLS mode (ENG-728, libpq's `sslmode` names); it is stored with
the source, becomes the URL's `sslmode`, and `DataSource.tls` reports it. Absent connects without TLS.

Monorepos (ENG-726): the same files are read in each package directory (`packages.ts`). Packages
are directories holding a manifest (`package.json`, `pyproject.toml`, `go.mod`…) or a known
framework/compose file, taken from `git ls-files --cached --others --exclude-standard` (safe git
config), so ignored trees like `node_modules` never count while a package's ignored `.env` is still
read by name. Outside git, a bounded walk skips dot, dependency and build directories and symlinks.
At most 64 packages, four segments deep, shallowest first. A package's env files sit over the
root's for its framework config; only its own files yield env sources. Root names are unchanged;
a package's are `<dir>/<name>` (its basename, or its whole path when two share one), and a package
source whose URL another source already has is dropped. The cache stamp covers every package's files.

Framework discovery reads literals only; it never imports or executes a checkout's code. Django
and Drizzle targets with dynamic fields are skipped. Rails supports YAML aliases and literal
`ENV["KEY"]` interpolation from checkout env files, but does not run ERB. Compose requires a
published database port and maps a matching container hostname to the Host's published port.

Discovered URLs exist only in memory. `resolve({sessionId, source})` accepts a name or stable id
and returns `{source, connection, matchUrl}` internally. The matching URL and connection password are Redacted.
`matchUrl` is for outside-command matching only, never for connecting. Execution passes the explicit connection fields (with `adapter: source.engine`), never the URL, to
Bun.SQL: Bun 1.4.4's URL constructor lets PGDATABASE change an explicit URL's database.
Postgres query parameters host/port/user/dbname/password override authority fields; socket/path
and TLS modes are resolved explicitly. Socket URLs require POSIX absolute paths; Windows named pipes are not supported. Ambiguous repeated target parameters are skipped.

`data.sqlite` stores manual metadata and labels in separate tables, not in the event log. Its
mode is 0600 on POSIX; Windows applies a protected DACL granting access only to the current user. Passwords live only under `data/<id>` in HostSecrets, base64-encoded at this
namespace boundary so spaces, quotes and Unicode pass the existing token validator. Other
secret namespaces retain their validation. The empty password uses `=` as its encoded token.
Errors report constant text and never include parser, SQLite or Secure Storage error details.

Discovery only reads regular files up to 64 KiB, opened with `O_NOFOLLOW | O_NONBLOCK`, after
checking their real path remains in the real checkout. Parsing is literal and bounded; Prisma
uses a single forward scan. Discovery has a two-second request timeout and runs outside the
storage lock. No timer or watcher runs while idle.

Loopback and Unix sockets start remote. At every list/resolve, a request-scoped owner probe uses
macOS lsof (the executable text mapping, not the process title) or Linux socket inodes and
`/proc/*/fd`. Only postgres, mysqld and mariadbd owners count as database servers. Docker/OrbStack
proxies additionally need a running database container whose compose working-directory label is
this real checkout and whose published port matches. Missing owners, permission failures, timeouts,
tunnels and unknown executables remain remote and need approval. Each lsof or docker call gets
5 s, so a loaded Host still answers (the Traces port-conflict name gets 1 s: Daemon start waits
for it). This is a resolve-time observation;
X re-resolves the target before use. Windows has no supported listener-owner probe, so its sources remain remote and need approval. There is no periodic owner polling.

Stored label overrides carry an engine/host/port/database/user target fingerprint. A mismatch
removes the override permanently and restores `defaultLabel`. Legacy labels without a fingerprint
are dropped. Manual edits must name `previousName`; an existing name cannot be implicitly replaced.
`keep` is accepted only for an unchanged engine, host, port and user. New sources with no password
clear any old orphan; failed metadata saves restore the previous secret or remove the copied one.

## Shapes for consumers

- `resolve` returns `{source, connection, matchUrl}`. `matchUrl` is for matching only and must never
  be passed to a driver. Build scrub inputs from `connection.password`, including `?password=`.
- `DataSource.reachable` is optional: absent means unprobed, false means a connection failed, true
  means a connection succeeded. The Desktop App must not display absent as unreachable.
- `DataSources.refresh({sessionId})` is internal, returns the same `DataSource[]` as `list`, and
  publishes a checkout change to existing watches. X calls it before opening a Data Source Approval,
  then resolves again so approval and connection use the refreshed target.
- The Desktop App re-subscribes `data.sources.watch` on Data focus and before showing source approval
  details; subscription always re-lists and probes. No new refresh RPC is needed.

## Execution

`DataQueries` is shared by the agent tools and Client RPCs. `transport/serve.ts`
provides discovery, access policy, approvals and the Query Log once below the Engine.
`services.test.ts` exercises that production composition through agent calls and RPCs
in a child with its own `POLARIS_HOME`.

Connections use the explicit fields returned by `DataSources.resolve`, including a
Redacted password. Bun never receives the URL, so inherited `PG*` or `MYSQL_*`
variables cannot redirect the target. Pools are lazy, bounded to 16 targets, with two
query connections and one cancellation connection per target. Bun closes idle
connections after five seconds; there is no Data polling interval.

Every read runs in a read-only transaction. The lexer enforces one statement and
MySQL's verified restrictions before the statement reaches the prepared path.
Postgres reads use a cursor and one capped FETCH; MySQL reads use a derived-table
LIMIT. Both fetch one extra row to establish truncation. MySQL SHOW, DESCRIBE/DESC
and EXPLAIN are refused because their output cannot be bounded through this path;
use the metadata-only `describe` tool. The active-query deadline is 30 seconds.
MySQL cancellation uses a separate connection to issue KILL QUERY and holds the
query reservation until cancellation and rollback settle.

Raw values preserve numeric, JSON and timestamp precision before credential
scrubbing and per-cell clipping. The agent Query is capped at 200 rows and 16,000
characters; Client streams allow 10,000 rows, with chunks bounded by encoded bytes
and row count. This bounds returned rows, not the amount of database work needed
to produce them. A large individual value is received from the driver before it is
clipped. The stream sends bounded chunks after the capped database read completes.

An agent's read hides the columns that may show a credential under another name
(`readVisibility.ts`, ADR 0091, "Read redaction"); a user's own read doesn't. On its own transaction the read
lists the tables it touched. PostgreSQL: the locks it holds (`pg_locks`), which cover views and
functions, and each result column's origin (table OID and attribute number). MySQL and SQLite: the
tables and views the statement names, since neither driver gives a column's original name.
On MySQL and SQLite, a result that can reach a credential must pass two checks. `readOrigins.ts`
proves its position, name and inputs from the catalog, following listed columns through CTEs,
derived tables and readable views. An independent token check in `readShape.ts` doesn't bind names
or follow scopes. In a flat SELECT, it checks each item's own tokens for a credential name, and
checks every column expanded by `*` by name. Joins, filters, and grouping don't taint the other items.
With a CTE, subquery or set operation, naming a credential anywhere or using an inner wildcard over
credential columns hides the entire result with the untraced note. `count(*)` and a plain `EXISTS`
wildcard don't read the expanded values. Both checks apply to view definitions. Unknown syntax,
unsafe inputs and width mismatches fail closed.

Agent catalog reads use positive lists in `postgresCatalogFacts.ts`, `mysqlCatalogFacts.ts` and
`sqlite/catalogFacts.ts` (ADR 0091). Direct catalog SELECTs read a projection of approved schema
fields, not the original relation. Filters, joins and sorting then see only those facts. An unlisted
catalog, unsupported server version, or catalog query whose sources cannot be verified is refused
with a note pointing to `describe`. The reviewed projections cover PostgreSQL 14–18 and MySQL
8.0, 8.4 and 9.x. Their column defaults are projected as NULL, a harmless scalar default, or
`[redacted]`; omitted expressions and comments are not passed to the agent. MySQL also reduces
`EXTRA` to known flags and shows enum and set labels only for ordinary columns it can classify.
CTEs and derived tables can read projected facts. A catalog in a predicate subquery that the parser
cannot project is refused. After an agent's PostgreSQL statement, its transaction's locks may name only
the catalogs it projected and the backing relations of a projected view. Any other catalog, listed or
not, or an unreviewed extension view is refused, including through routines. Polaris's own reads before
the statement are rolled back so they leave no locks (V-567). A statement can't mix a projected catalog
with SQL or procedural code that could read one whole: a function call, or a view, row policy, cast,
operator or domain that runs one. `postgresMixedRead.ts` counts only those the statement could use. The
lock check can't see `pg_get_functiondef` and its like inside a routine (ADR 0091). When the login can't read
`pg_locks`, an agent's read runs only over plain tables; anything that could reach a catalog is refused.
A catalog behind a view or routine is refused before the statement runs (V-560). `postgresReadWatch.ts`
checks the locks once the cursor is declared, before the first FETCH, and `postgresCatalogReach.ts` reads the text of
the SQL and PL/pgSQL functions the statement could start. A function whose text can't say, such as one with
dynamic SQL, still runs; if its statement then fails and could have read a catalog, the answer is the same
refusal. On MySQL the views and routines are listed first, and one that names a system schema is refused.
A stored function that only uses `sys` or `mysql` as a table alias is refused too, on purpose: refusing it is safe.
An alias that is also a catalog's name is refused. A catalog's own name may qualify its columns, not
another relation.
MySQL's basic `SHOW TABLES`, `SHOW COLUMNS FROM table` and `DESCRIBE table` use the same bounded
projection; they do not run the server's unrestricted SHOW. This does not add server EXPLAIN support.

In SQLite, schema names, keys and index metadata stay visible. The child checks bounded DDL and
applies the same harmless-default rule to `pragma_table_info` and `pragma_table_xinfo`. A flat read
of one schema catalog can display scrubbed `sql` as a plain column; in a catalog join, predicates run
on the scrubbed text and the origin check still applies to projected expressions. SQLite's ordinary
query plans remain available. Catalog dependencies in a view that cannot be projected are refused.

Generated columns are classified with their source columns. PostgreSQL and MySQL supply the
expression in their column metadata; SQLite supplies it in the stored table definition. A missing
expression is hidden, and the decision propagates through other generated columns and existing
view origins. If tables can't be listed, MySQL and SQLite hide data columns, and PostgreSQL shows
only a plain column of a known ordinary table (not a view or a table with generated columns) under
its own name.

A MySQL view that can't be traced to its tables is closed (`closedViews.ts`, V-521), and all its columns are
hidden: the database user lacks SHOW VIEW on it (its definition comes back empty, in MariaDB too), or it reads a
closed view, or a table or column the user's catalog doesn't list. Tables are told from views by `TABLE_TYPE`, so
they are unaffected. The agent's result says which grant lets Polaris check the view. PostgreSQL and SQLite show a
view's definition, and every column's name, to every user, so they have no closed views.

A stored function of the user's own may have read anything behind it: PostgreSQL's
locks show which tables, and MySQL's function bodies are followed, whatever they declare. A MySQL function's
result is hidden when its body, or a function or view behind it, reads a table with a column the catalog doesn't
list (V-527). A person wrote the body, so Polaris doesn't work out which columns it takes: naming such a table is
enough, even to read a listed column. `information_schema.COLUMNS` leaves out a column the user has no privilege on
without a word, so `partialTables.ts` compares it with `SHOW CREATE TABLE`, which names them all or is refused; it is
asked once per table, only for tables a function's body reads or a view's own text leaves in doubt. A body is split
in the SQL mode it was created in (`"vault"` is a name under ANSI_QUOTES), a CTE hides a table of its name only where
it is in scope (`tableRefs.ts`), and a call that is neither listed nor built into the server's version (`storedCalls.ts`)
hides the result.

An agent never reads a database's error as sent, since it can quote a row (V-525, ADR 0091, "Errors").
`queryError` takes the agent's statement (`ReadInput.redact`; always set by `executeWrite`) and answers from
`agentError.ts`: a sentence for the code (`agentErrorText.ts`), the server's text only when it is about the statement,
and names only from PostgreSQL's constraint fields or the agent's own SQL. SQLite's child marks a statement that didn't
compile (`beforeRows`); any other message must be one of the fixed ones in `sqlite/client.ts`. To support a new
code, add a sentence; never pass a server's message through. `describe` reads only the catalog, which holds no rows, so
its errors are the server's own.

Remote agent reads use the Agent Session machine's Data Source Approval. The
request records only target metadata, and `RespondToApproval` records the decision.
`ApprovalStore` replays those durable events into `data.sqlite`, with an atomic replay
cursor. Exact target decisions include engine, host, port, database and user;
whole-server decisions include engine, host and port. Revocation overrides a broader
server grant for the exact target. Ending a Turn withdraws pending cards through the
existing machine lifecycle, and waiters receive a denial. A timed-out wait leaves
the card pending.

A Teammate's answer counts only for the Agent Session shared with them: it leaves no rule, and
sessions that joined the same card are told to ask again (V-396). A revoke is a `DataAccessRevoked`
event in the commit that withdraws the cards it covers, so a rebuilt `data.sqlite` keeps it (V-395);
revokes made before that event existed are logged on the first start that knows it. Each approval
keeps its event's sequence (`approvedSequence`), which Clients order against a request (V-496).
The replay cursor and request tables keep their previous shape, so the previous Daemon can still
initialize the cursor and project new requests. The Teammate scope marker lives separately; the
projection removes other Agent Sessions' waiters so the previous Daemon cannot spend an already
scoped grant for them. The previous Daemon does not understand the scope marker and cannot reproduce
these restrictions if it projects a Teammate's answer itself.

This is not an event-log downgrade: the decoder rejects unknown event types, so once
`DataAccessRevoked` is recorded, the log requires a Daemon that understands it. The one-time
migration does not log revokes made later by a rolled-back Daemon; a subsequent rebuild can lose them.

The Query Log retains the latest 10,000 entries per checkout. Remote entries contain
SQL and attribution, but never bound parameters or result rows. Approval outcomes
are joined from the durable approval projection. Outside-Polaris entries are
idempotent by Agent Session and tool item id.

Self-Traces (ENG-745, `spanAttributes.ts`): `data.describe`, `data.query`, `data.query.stream`
and `data.source.access` Spans carry `polaris.data.*` attributes: source name, engine, locality,
the described table and which answer came back, rows returned, truncation, elapsed ms, and the
access change asked for. Never SQL, params, row values, hosts, users or credentials.

### Execution checks

```sh
bun test apps/daemon/src/data apps/daemon/src/verification/dataApprovals.model.slow.test.ts
bun run spec
```

The database regression tests skip unless their engine's variable is set. Use only
throwaway Postgres 16 and MySQL 8.4 databases: the fixture creates tables, functions
and one million rows, then removes its objects. The MySQL fixture needs CREATE
ROUTINE permission and a configuration allowing its test stored function.

```sh
POLARIS_TEST_PG_URL='<disposable Postgres URL>' \
POLARIS_TEST_MYSQL_URL='<disposable MySQL URL>' \
bun test apps/daemon/src/data/execution.real.test.ts
```

The checks cover the guard matrix, database rejection of a write inside a function,
bound parameters, 200/10,000-row caps, timeout, cancellation, subsequent connection
use, explicit connection options overriding PGHOST/PGDATABASE, and catalog reads.
Real database results and idle benchmark results belong in the delivery receipts;
unit tests alone do not establish them.

Catalog reads decode MySQL binary-collated catalog fields as UTF-8 text; ordinary Query
results still summarize binary values as bytes. Catalog JSON columns accept tagged JSON
and JSON text arrays. Invalid metadata returns `E-DATA-SQL` naming the engine and field,
without including the raw value. `catalog.test.ts` covers these driver value shapes and
field-specific failures; the live suite also checks views, routines, defaults, indexes
and check constraints.

## Writes (ENG-645)

`DataQueries.execute` always needs one user approval, independent of the Agent Session's
permission mode. Writes off refuses both execute and grid commits before a preview or card,
on Local and Remote sources. Remote writes additionally require remembered read access.
Write policy is stored with its locality; revocation restores defaults without saving a rule.
A Local default or explicit Local write grant never enables a Remote target.

Before a preview, the Daemon checks the statement's functions and the target's metadata under
locks. Non-built-in functions, dblink and privileged functions are refused; PostgreSQL defaults,
constraints, policies, rules and expression indexes cannot call user functions either. A table
with triggers is **not previewed**. Its card says "Not previewed: this table has triggers", shows
SQL and scrubbed parameters, and offers "Run without preview". MySQL checks the tables reached
through trigger chains too: every inspected table must use InnoDB and stay in the approved
database. MySQL omits triggers from the catalog when the login cannot see them. If the Daemon can't
prove a direct `TRIGGER` grant or can't read the grants, it skips the dry run and explains why on the
card. An agent approval that was based on a preview cannot run without one. The user's grid edits
still run preflight, but unverified trigger visibility alone does not block them. Visible trigger bodies
are still checked; routine calls and invalid dependencies fail closed (at most 100 tables).

A safe preview runs in a writable transaction and rolls back before opening a card through the
Session machine. The card shows scrubbed parameters and up to 20 before/after rows in a 16,000
byte budget. INSERT has an empty before image and its inserted rows in after. Credential column
names (password, passwd, secret, token, api_key, private_key, credential and their compound forms)
are redacted before persistence; all other cells use the shared scrubber. Only the capped display
rows enter the durable event. Original values are used internally to bind keys and hash identity.
Sequence values used by the preview aren't reused: serial, identity and AUTO_INCREMENT allocation
can advance even though the transactional rows roll back.

A real run must match the preview's count **and complete identity hash** before COMMIT, or the
transaction rolls back. UPDATE/DELETE hash primary-key tuples, or full row images without a key.
INSERT hashes inserted row images, excluding columns omitted from the explicit column list that
the database fills itself (including identity/serial/AUTO_INCREMENT and volatile defaults).
Explicit keys and values stay in the hash. INSERT rows are identified by a before/after multiset;
the current implementation requires the complete table snapshot to fit the identity budget.
Identity reads are bounded at 10,000 rows and the existing server byte/column limits; any omitted
or clipped identity fails closed. This limit applies independently of the 20-row display cap.

The approved run must also change what the card showed (`writeProof.ts`, V-558). The WHERE picks and
locks the rows; the statement then runs with those rows' own places added to its WHERE (`tableoid`
and `ctid` on PostgreSQL, the primary key on MySQL), so it can't reach another row, and must reach
every one of them. A digest of each row's key and written columns, before and after, goes with the
approval as `changes`; a run whose digest differs rolls back. A write whose rows or values differ by
statement or by run can't be shown honestly, so it is **not previewed** (`writeVarying.ts`): a
volatile function (from `pg_proc`; a fixed list on MySQL), a MySQL `@` variable, the clock inside a
computed value, and any statement whose dry run reaches other rows than its WHERE picked. A column
set to just the time or a fresh id keeps its preview, and is listed in `databaseFilledColumns` as
set by the run. So is a MySQL `ON UPDATE CURRENT_TIMESTAMP` column the UPDATE doesn't name, and a
column computed from any of these. MySQL without a primary key previews only a WHERE over the row's own columns.

An explicit requestId binds a retry to its Agent Session and durable argument hash. Without one,
the fingerprint binds the Session, Turn, source, target, SQL, parameters and reason. Changed
arguments cannot reuse a key. Completed receipts are returned without reopening the source,
even after Turn end. A durable compare-and-set consumes approved authority once. Locks are per
target and removed when idle; a slow target does not queue all writes on the Daemon.

Cancellation before COMMIT rolls back and reports E-DATA-CANCELLED. Once COMMIT is sent, its
confirmation gets a non-cancellable five-second grace period. A confirmed result stays successful
even if the Turn ends. A lost connection or grace timeout reports E-DATA-OUTCOME-UNKNOWN and a
Query Log state of unknown: **check the rows before retrying**. Recovery marks unfinished writes
unknown. Failed, started and unknown requests cannot dispatch again. This is at-most-once dispatch,
not an atomic commit spanning the database and data.sqlite. Pending cards are denied on Turn end
or recovery; a denial without a reason says "The user denied this write."

`data.edits.commit` groups cells by typed key equality, checks the actual database row identities
to reject coercion duplicates, and requires one matched row per update (including MySQL no-ops).
The whole batch rolls back on a mismatch. Bytes keys carry a complete base64 payload and bind as
bytes on both engines; display-only, clipped or unsupported keys are refused with a reason.
The Query Log attributes the batch to the user and completed writes name their affected tables.
Each cell carries the value it was staged from. Before any update, every row's changed columns are
read under `FOR UPDATE` and compared in the Daemon's decoded value terms (json has no equality
operator and float parameters mis-compare in SQL); any change or missing row fails the batch with
`E-DATA-CONFLICT` and every `Changed`/`Missing` cell. A failing update carries its row's key in
`row`. After the updates, the same transaction reads each edited cell back and returns it as
`written` (key and column as sent), so the grid shows, and next stages from, the stored value.
Keys must arrive in declared order (`TableDetail.primaryKey`); floating-point keys are
refused. On Postgres `Json` values bind as the parsed document (numbers kept as their source
text), never as a JSON string. Grid commits are user writes outside `data_writes`' agent approval
lifecycle, so the conflict check adds no Quint transition.
Clients negotiate `data.writes`; the Desktop App owns the Remote bulk confirmation.

### Write limits (ENG-669)

- INSERT, UPDATE and DELETE name one explicit table. Read-only subqueries and INSERT … SELECT
  are supported; joins, aliases, CTEs, RETURNING, ORDER/LIMIT and tuple assignments are refused.
- Upserts (ON CONFLICT and ON DUPLICATE KEY UPDATE) are refused. Primary-key assignments are
  checked across the entire statement, case-insensitively on MySQL, before any write executes.
- Every Local Postgres DDL statement (including TRUNCATE) requires "Run without preview";
  the card says "Not previewed: this statement changes the schema" and shows exact SQL and
  scrubbed parameters. MySQL implicit-commit DDL and Remote DDL are refused.
- A changed trigger definition after preview requires a new approval without preview. Database
  roles still limit what an **approved** trigger can do; no unapproved trigger is executed.
- Explicit DEFAULT in an INSERT value list is refused when database-filled columns cannot be
  distinguished; omit those columns instead. Complete identity must fit the budget above.

### Write verification

Write cards carry optional `redactedCells` (`row`, `column`, `changed` indexes into the
capped grids), `databaseFilledColumns` (columns whose value the database sets when the write runs), and `previewFacts`
(`capped`, `truncated`, `readByKey`, `sequences`). Redacted change flags compare raw
cells before credential scrubbing; a clipped credential comparison refuses the preview.
The grids and redaction metadata share the 16,000-byte display budget. Previewed cards
have an empty `note`; not-previewed cards retain their reason. Sequence facts describe
only INSERTs using an omitted serial, identity or auto-increment column. INSERT values
in database-filled columns are provisional; Clients label them as assigned on run.

The card's SQL is `statement`: the text that runs, with whole literals hidden and nothing else
(`writeApprovalText.ts`, V-556). `hidden` gives each hidden literal's place in the text and
`hiddenParams` the hidden parameters, so Clients mark them from the facts, not by searching the text.
A literal is hidden when it holds a known credential, is given to a credential column or is compared
with one. SQL that can't be shown as it runs is refused before a card opens, with what to change:
text the engine's lexer can't read, a known secret outside a literal, credentials in a comment, a
quoted name or a routine's body, invisible or text-direction characters, a bare carriage return, and
anything over 32,000 characters. `sql` stays for older Clients.

Credential assignments scrub their parameter bindings before `ApprovalRequested` is
committed. INSERT SELECT and implicit column order scrub all bindings conservatively.
Withdrawals retain their reason in the approval outcome and Query Log (`expired`,
`approval.status: expired`, `approval.reason`), separately from the user's denial.
Existing ApprovalWithdrawn events remain the source of lifecycle reasons; the Session
machine's authority and one-shot consumption are unchanged.

RW regression tests are `writeFixes`, `writeRemote`, `writeRecovery`, `writeSafety.real`,
`writeIdentity.real` and `writeReplay.real`, alongside the original write suites. The native replay
records actual ApprovalRequested/Resolved events, WriteApprovalStore statuses, Query Log entries
and database observations. Version 2 rejects test-authored phase labels. It covers normal retries,
denial, same-count identity drift, not-previewed triggers and unknown COMMIT outcomes.

```sh
POLARIS_TEST_PG_URL='<disposable Postgres 16 URL>' \
POLARIS_TEST_MYSQL_URL='<disposable MySQL 8.4 URL>' \
POLARIS_DATA_WRITE_TRACE_DIR=/private/tmp/polaris-w-traces \
bun test apps/daemon/src/data
bun packages/spec/scripts/replay-data-write.ts /private/tmp/polaris-w-traces/*.json
```

## Schema Diff (ENG-645)

`SchemaSnapshots.get({sessionId, turn?})`, `data.schemaDiff` and the Client/IPC
`getDataSchemaDiff` expose the same result, behind the `data.schemaDiff` capability.
Omitting `turn` compares the first retained baseline with the last retained end for
that source. Changed targets never form a cross-database comparison.

The worker observes committed Turn boundaries, completed commands and Query Log
activity. Catalog I/O stays outside Session decide, acknowledgement and commit.
First use by a Polaris write waits for a baseline before the statement; other
first-use captures may happen after work started. `beforeAt`/`afterAt` are capture
times, and `capturedLate` warns when capture followed Turn start. This does not
claim that a late baseline includes the Turn's earliest changes. Up to four
captures run at once, with catalog reads serialized per target. No periodic timer,
idle watcher or shared cross-session catalog cache is added.

A migration-capable checkout has `prisma/migrations`, `drizzle`, `db/migrate`,
`*/migrations` or `supabase/migrations`. Only Local sources receive candidate
baselines at Turn start. Sessions that have used Data are also eligible. Discovery
candidates are cached per checkout and invalidated by env, compose or framework
file metadata changes. Ordinary `bun test` progress causes no discovery. Recognized
push/migration commands (`prisma db push`, `drizzle-kit push`, `supabase db reset`,
`prisma migrate`, `psql`/`mysql`, including `docker compose exec`) trigger comparison
at end even without a changed migration file. Committed command completions avoid
loss of ephemeral progress items. Unknown scripts can still escape attribution.

Reuse, staleness and concurrency use the target (engine, Host, port, database,
user), independently of checkout and source name. Query Log activity, including
the user's own Data writes, invalidates the reused baseline. Activity from another
session on the target during the capture window sets `concurrent`; its changes
must not be presented as exclusively the Turn's. Unknown writers outside Polaris
cannot be detected. Changes outside Polaris between captures can be included.

`previous-turn-end` means an actual capture at the immediately previous Turn's
end. Unused Turns capture nothing: they carry the existing content by reference,
with its original time and Turn. Older carried content uses `first-use`, with
optional `baselineTurn` and `baselineCapturedAt` for a “Since <time>” label.
Remote sources join only on first use with an existing approval; snapshotting
never opens an approval, and end capture rechecks target, locality and access.

Catalogs are content-addressed in `data.sqlite`; an unchanged catalog has one
content row. Turn reads use the `(session, Turn)` index. Retention keeps at most
50 Turns per session and 64 MiB of catalog content and reference metadata per
Host, evicting oldest references first and collecting unused content. SQLite can
reuse freed pages; the cap is retained logical bytes, not the physical file's
high-water mark. `pruned: true` distinguishes evicted history from an empty diff.
Archive and Workspace removal collect catalogs; late saves cannot resurrect them.

`complete`, `pending` and `unavailable` distinguish a comparison, missing capture,
and failure. `errorCode` preserves the real capture failure. Catalog capture uses
six Postgres or seven typical MySQL relation-set requests rather than per-table
transactions (MySQL CHECK names batch at 60,000). MySQL filters detail/identity
reads with bound selected names and reads CHECK clauses separately: joining
information_schema constraint views caused quadratic work at 5,000 tables. A native
Mac run of that fixture took 1.388 s after the fix, with the identity lookup taking
847 ms; no stats refresh or longer deadline is required. The table
list is capped at 500; `truncated` then suppresses unmatched table additions and
removals. Each table independently keeps its first 256 columns/indexes/constraints;
`detailsTruncated` marks omissions without hiding unrelated table changes. Exactly
256 details are complete. Renames require stable engine identity (`pg_class.oid`
or InnoDB `TABLE_ID`); absent identity means removed plus added, never a guessed
rename. Drop/create at the same name also preserves removal and addition.

Compared objects include columns (defaults, generated expressions, collations,
MySQL ON UPDATE), ordered indexes (prefixes and descending keys), constraints,
view definitions, triggers and Postgres RLS enable/force flags. Trigger and view
changes appear in the constraints collection with their object kind. Column
comments, routine/trigger function bodies, RLS policy definitions, partition bounds,
sequences, grants, table options, column identity options, MySQL foreign-key
actions/check enforcement/index visibility and non-InnoDB stable identities remain outside
coverage. SQL literals and known credentials in persisted catalog text are
redacted; fingerprints preserve detection when only a redacted literal changes.

Row cards mean **rows matched by writes through Polaris**. Exact counts describe
only those recorded operations, never the table's total change. They keep agent and user counts
separate, including user grid commits, and persist the counts with the Turn after
Query Log pruning. MySQL uses `foundRows:true`: unchanged matched UPDATE rows count,
as on Postgres. MySQL upserts/REPLACE retain the driver's affected-row semantics;
these are write-operation counts, not a count of distinct final rows. Only
completed, counted writes qualify for exact cards. Uncounted commands, migrations
or concurrent target activity make the total unknown or estimated while keeping
known agent/user counts. Estimates can lag ANALYZE/autovacuum or MySQL's statistics
cache; an unchanged estimate is not proof of no writes. Writers Polaris cannot see are not counted.

Native acceptance uses disposable Postgres 16 and MySQL 8.4 databases. Cost and
catalog-regression fixtures create a unique database and drop it in `finally`:

```sh
POLARIS_TEST_PG_URL='<disposable Postgres URL>' \
POLARIS_TEST_MYSQL_URL='<disposable MySQL URL>' \
bun test apps/daemon/src/data/schemaSnapshots.real.test.ts apps/daemon/src/data/schemaCatalog.regression.real.test.ts apps/daemon/src/data/schemaCatalog.cost.real.test.ts apps/daemon/src/data/schemaSnapshots.cost.test.ts
POLARIS_SCHEMA_COST=1 bun test apps/daemon/src/data/schemaSnapshots.cost.test.ts
bun run bench idle --runs 3 --compare packages/bench/baselines/mac14-13-apple-m2-max-12c.json
```

The native fixture writes an actual migration file between git checkpoints,
adds a column and index, renames a table, and reads the stored per-Turn comparison.
Unit tests establish policy/persistence/lifecycle behavior; they do not establish
native database or idle-performance acceptance.

Result column metadata currently comes from a zero-row probe before the bounded projection.
MySQL may evaluate constant expressions while optimizing that probe, so it is not an independent
side-effect boundary: it runs after the function/UDF guard in the same read-only transaction,
on the same reservation, under the same total deadline. SLEEP, BENCHMARK, lock functions and
user-variable assignments are refused before probing; session release clears any remaining user
variables. Use SELECT-only credentials (ADR 0091's guard matrix). ENG-670 tracks a driver path
that obtains prepared-statement column metadata without executing a probe.

A MySQL statement with any function call, built-ins included, is checked against `mysql.func`,
`performance_schema.user_defined_functions` and `information_schema.ROUTINES`. A user who can't
read the first two is refused, and the refusal names the `SELECT` grants that allow the check.

## Daemon Sources (ENG-714)

While Developer Mode is effective, `daemonSources.ts` lists every regular `POLARIS_HOME/*.sqlite`
file at request time (no watcher; nothing runs while off) as `Daemon · <file>`, `foundIn.kind: "daemon"`.
They hold the event log, so everything committed is readable there, Asides' text included (ADR 0125).
They are listed in the Polaris Workspace's checkouts, or in every checkout when there is none.
They are Remote and never take the checkout path rule: `filePolicy` and `require` read them by kind.
Writes, execute, labels, removal and access changes are refused with E-DATA-READ-ONLY. Reads use
the SQLite child's read-only handle, so no lock outlives a query and nothing checkpoints the WAL.
`watch` re-lists on Developer Mode changes; `lazyData` hands `DeveloperModeState` to the Data build.
Agents read them only in checkouts of the Polaris Workspace. With no Polaris Workspace they are
listed everywhere with access `denied`: the user queries them in Data, behind its Polaris switch,
while `require` refuses agents' `query` and `describe` with E-DATA-DENIED. The same code refuses
both to a pair's worker of running paired Sweeps (`alone` in `queries.ts`, ENG-1102): the Daemon's
databases hold the other pairs' Vulnerabilities and Turns, and no result is filtered. The user's
own query in that session's Data view is not refused.
