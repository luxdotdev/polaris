---
status: accepted
---

# Agents query Data Sources through the Daemon, never with credentials

## Context

Agents are bad at databases mostly because they are blind: they guess the schema, run ad-hoc
`psql` with a URL copied from `.env`, and misread the output. Data (⌘4, ENG-643) gives them a way
to see the data, and gives the user a record of what they ran. That means deciding where Queries
run, what an agent is handed, and what stops it from writing where it shouldn't.

Constraints already in place: Polaris never touches provider credentials (ADR 0001), repository
code gets an allowlisted environment (ADR 0054), and a secret never enters the event log
(ADR 0089). The Daemon runs on Bun ≥ 1.3.9, whose `Bun.SQL` has native `postgres` and `mysql`
adapters (checked on 1.4.4).

## Decision

**Every Query runs in the Daemon, on the Host, against a Data Source the agent names; the agent
never sees a URL or a password, and the database itself enforces read-only.**

- **Execution.** The Daemon opens connections with `Bun.SQL`; the Desktop App and Mobile App only
  send Queries and receive rows. No driver, pool or credential lives in a Client.
- **Naming.** Data Sources are discovered per checkout (`.env*` files, framework config, compose
  services) or added by the user. Agents call `data_sources`, `describe`, `query` and `execute`
  (Polaris MCP tools on every binding) with a Data Source's name. Discovered URLs are re-read from
  the checkout on each connect and never persisted; a manual Data Source's password lives in
  Secure Storage (ADR 0044).
- **Read-only by the database.** `query` runs inside `SET TRANSACTION READ ONLY` (Postgres) or
  `START TRANSACTION READ ONLY` (MySQL), with a 30 s statement timeout and results capped at
  200 rows / 16k characters. We do not classify SQL by parsing it: functions, CTEs and vendor
  syntax make a parser an incomplete guard, while the server's read-only transaction is not.
- **MySQL's DDL escape.** MySQL commits implicitly before DDL, so `CREATE TABLE` succeeds inside
  `START TRANSACTION READ ONLY` (seen on 8.4.13, ENG-644 spike). On MySQL only, `query` also
  takes a single statement whose first keyword is SELECT, WITH, TABLE, VALUES, SHOW, DESCRIBE or
  EXPLAIN, and refuses `INTO OUTFILE`/`DUMPFILE`. This allowlist is a second guard, not the
  first; a SELECT-only database user per Data Source is the recommended hardening (later).
- **Local and Remote.** A Local Data Source is readable by agents without asking. Loopback and
  Unix sockets require a known database-server listener owner; a Docker/OrbStack proxy also requires
  a running compose database published from this real checkout. Resolve-time owner probes fail
  closed, so tunnels and unknown owners are Remote. A Remote one needs a Data Source Approval: per
  Host, for its exact server, database and user (or the whole server); a target that changes needs
  a new one.
- **Writes.** `execute` always asks the user. Eligible statements are previewed in a transaction
  that rolls back; tables with triggers require approval without a preview. The card shows SQL,
  parameters and any preview rows. Writes off applies to Local and Remote sources.
- **Record.** Every Query, the user's and the agents', goes into the Query Log with its Agent
  Session and Turn. `psql` and `mysql` Tool Calls are matched and logged as "outside Polaris": we
  can't stop an agent with a shell from connecting itself, but we can make it visible.

## Consequences

- An agent that reads `.env` itself can still connect directly; the Query Log marks it and the
  tools make the direct route unnecessary, but this is not a sandbox.
- Preview preflight refuses non-built-in functions and unsafe table expressions; triggers never
  run without approval. MySQL dependencies must all use InnoDB. Sequence allocation is the
  disclosed exception: sequence values used by the preview aren't reused. Restricted database
  roles remain necessary for effects of approved writes. See the RW fixes below.
- Remote execute requires remembered read access and writes allowed, plus one per-statement
  write approval. A one-request read grant does not authorize a dry run. Consumed write authority
  is never replayed automatically after an uncertain external commit; this prevents duplicate
  dispatch but cannot make SQLite and an external database one atomic transaction.
- Adding a database engine means a `Bun.SQL` adapter and its read-only transaction statement;
  SQLite (ENG-646) is next.

## Guard matrix after RX (ENG-644)

A SELECT-only database user is the recommended connection. Read-only transactions prevent writes
on that connection; they do not prevent privileged functions, external connections or server
administration. The connection card reports observed superuser, `pg_signal_backend`,
`pg_read_server_files`, EXECUTE on dblink, MySQL SUPER and FILE privileges after connecting.
An unavailable privilege check is shown explicitly. These warnings do not grant access.

| Boundary | Postgres | MySQL |
| --- | --- | --- |
| One statement | Lexer handles quotes, dollar strings, nested comments; refuses Unicode-escaped identifiers | Lexer uses observed `sql_mode`; rejects executable comments and hints |
| Read transaction | `BEGIN READ ONLY`, local statement deadline | `START TRANSACTION READ ONLY`, server execution deadline plus targeted KILL |
| Functions | Deny external/admin/file/large-object/advisory/session functions, `*_to_xml` and `pg_sleep_*`; ordinary `pg_sleep` stays deadline-bound, `pg_backend_pid` stays available | Deny GET_LOCK, RELEASE_*LOCK(S), IS_*_LOCK BENCHMARK, SLEEP and user-variable assignments (`:=`); refuse names in `mysql.func` |
| Catalog check | Same reservation resolves called names in `pg_proc`; reject dblink/postgres_fdw/adminpack extension members and superuser-owned SECURITY DEFINER functions | UDF catalog visibility is required for statements containing function calls; lookup errors fail closed |
| Shared locking reads | Server refuses them | Lexer refuses FOR SHARE and LOCK IN SHARE MODE, including comment-separated keywords |
| Receive budget | Metadata-only FETCH, then server projection and 16-row FETCH batches | Metadata-only LIMIT 0, then server projection and cumulative byte limit |
| Pool release | Advisory unlock-all and RESET ALL outside the transaction; close on failure | Close the reservation, clearing locks, user variables and other session state |

The result projection retains the original column types, clips cells on the server (at most
32 KiB per cell, reduced for wide rows), and returns a 128-character Truncated preview with the
original text byte count. A 1 MiB receive budget includes metadata allowances. Results report
`truncated` when any cell, row or column limit is hit. This is deliberately below the 1 MiB cell
ceiling and the 64 MiB Daemon RSS budget. Server work remains bounded by the Query deadline;
projection cannot bound the database server's own memory. Custom operators, casts, invoker
functions and database triggers are reasons to use restricted credentials, not a substitute for
them. The function guard also applies to execute; write approval does not authorize external
side effects.

The deadline starts before waiting for a pooled connection. PostgreSQL error positions subtract
the cursor prefix; MySQL syntax errors remove the wrapper and report the user's SQL line.
Query Log retention is per Host: 30 days, 10,000 entries and 16 MiB of serialized entries, oldest
first. Age pruning runs on writes and reads, with no idle timer.

Source rules distinguish decisions from defaults. A Local default is recomputed on every
require and never grants Remote access. Writes-policy changes do not create read grants.
Remembered server scope is engine, host, port and user. Revoke removes all exact/server rules
covering the target and restores the Local default when applicable. Pending approvals share one
card per target across sessions. `remember:false` authorizes only the joined query/describe
request, consumed once for its session and active Turn; it never authorizes a write dry run.
Remote execute still requires remembered read approval, writes enabled and a separate approval
for each statement.

Access rules are folded from the event log only: a revoke is a Daemon-only `DataAccessRevoked` event,
committed with the withdrawals it causes (ENG-1628, V-395). The writes policy stays a Host setting in
`data.sqlite`. A Teammate's answer decides for the session shared with them, never for the Host or
for another session on the same card (V-396).

Older Daemons kept revokes in `data.sqlite` only. The first start that knows the event compares the
log's rules with `data.sqlite` and commits a `DataAccessRevoked` with `earlier` for each rule the log
still holds and the file dropped. It ends that one rule if it was decided by `earlier.through`, so an
approval made meanwhile stands, as do the writes policy and other rules (ENG-1643, V-395). A
`data.sqlite` lost before that start can't be compared: its earlier revokes are gone.

A Client answers a request for the user only from an approval the Host recorded after it raised the
request (ENG-1643, V-496). Both carry event sequences, never times: `ApprovalRequest.afterSequence` is
the Host's last event when it asked, `DataSource.approvedSequence` the event that approved the source.
A list sent before a revoke has the lower number, however late it arrives; a revoke after the
approval withdraws the request, so the Host refuses the answer. No recheck is added at answer time.
Both fields are optional: older Clients ignore them, and without either one the card asks the user.

Allow once is the only answer from a place that doesn't show the scope: a notification, the Inbox, a
hover card, the shortcut, or a Host shared with you (ENG-1628, V-382).


## RW write fixes (ENG-645)

Implementation and limits: [Data README, Writes](../../apps/daemon/src/data/README.md#writes-eng-645).

- F1: only side-effect-free statements get previews; triggers and all Local Postgres DDL require "Run without preview", and sequence values used by the preview aren't reused.
- F2: writes off refuses execute and grid commits on every source before inspection or approval.
- F3: COMMIT confirmation has a five-second cancellation shield; lost confirmation is E-DATA-OUTCOME-UNKNOWN and Query Log unknown.
- F4: approval payloads include scrubbed parameters; INSERT previews show inserted rows in after.
- F5: revocation removes rules; Local write policy never supplies Remote defaults.
- F6: complete key or row-image hashes bind drift independently of display caps; INSERT excludes database-filled columns and retains explicit values.
- F7: upserts join ENG-669's refused forms; primary-key assignments are checked over the statement and case-insensitively on MySQL.
- F8: MySQL statements and trigger dependencies stay within the approved database. Preflight inspects `INSERT` and `REPLACE` targets after their modifiers, even without `INTO` (V-528). An empty trigger catalog cannot prove a table has no triggers: MySQL omits them when the login lacks `TRIGGER`. Preflight uses direct grants in `SHOW GRANTS`, including database grant patterns in wildcard mode. If visibility cannot be proved, an agent write requires approval without a dry run, and a previously previewed approval cannot run on that basis. The user's grid edits still run preflight; uncertainty alone does not block them. PostgreSQL schema qualification remains allowed.
- F9: credential columns and shared-scrubber values are redacted before capped rows reach events or Clients.
- F10: the spec models preflight, not-previewed triggers, identity drift and unknown; replay checks recorded events, projection, Query Log and database observations.
- F11: grid grouping uses typed keys and actual matched identities to reject coercion duplicates.
- F12: complete Bytes keys bind as bytes; unsupported or display-only keys fail with a reason.
- F13: write semaphores are per target and retain no idle entries.
- F14: recovery marks running writes unknown; default denial names the write.
- V-556: an approval shows the SQL that runs, with whole literals hidden and marked as hidden; SQL that can't be shown that way is refused. Scrubbing it as log text hid operators too, so a card could read as a narrower write than it was.
- V-558: a preview and its approved run are two statements, so matching counts and keys didn't prove they did the same thing. The run is now fenced to the rows it locked, and its values before and after must match the preview's. Statements whose rows or values vary by run aren't previewed.

## Read redaction (ENG-1643)

A result column's name is whatever the statement gave it, so an agent's read is judged by where the
value came from. The Daemon decides inside the read's own transaction, before rows leave the data
layer, and fails closed: a column with no known origin is hidden once the statement can carry a
credential to it. Statements over tables without credential columns are unaffected.

- PostgreSQL uses the origins in RowDescription, and `pg_locks` for the tables behind views and functions.
- Bun's MySQL driver gives a table alias but no original column name, and SQLite's gives neither.
  When a read can reach a credential, the Daemon uses the server's token rules to trace each result
  position to a listed, safe column in its SELECT scope (V-526, V-530). It follows derived tables,
  CTEs, and views under the same rule. Wildcards use catalog order; set operations require each arm
  to be safe at the position. Both result name and width are checked. Unsupported SQL has no proof
  and is hidden. A small allowlist of built-ins still shows when the inputs are traced, as does `count(*)`.
  The PostgreSQL origin path and its fallback are unchanged.
- A second veto for MySQL and SQLite does not resolve aliases, CTEs, or scopes (V-537 to V-540).
  It checks words, quoted names and strings against the reached relations' hidden column names and
  the credential-name rules. It folds compatibility characters, case and accents, and treats
  non-ASCII identifiers and unreadable lexing conservatively. A flat SELECT checks each item's own
  tokens; an outer wildcard checks each expanded result name. A SELECT with a CTE, subquery or set
  operation that also names a credential hides all results with the untraced note, even if the name
  is only a filter. Inner wildcards over hidden columns also veto the read; `count(*)` and a plain
  `EXISTS` wildcard don't expand values for a caller. Views get the same checks. The two checks are
  required because a database's name binding can differ from the resolver even when the resolver's
  inferred result name and position agree with the driver.
- Database catalogs are not ordinary rows (V-550 to V-552). Name-based credential masking does not
  apply to copies of data: server statistics, activity, defaults and expressions may carry values
  under generic names. Use a positive list of catalog relations and columns per engine. Project those
  fields before running the query so predicates, joins, and ordering can't see the excluded fields.
  Unsupported reads fail closed, including catalog sources the parser cannot project. A column default
  shows only when it matches the harmless-default rule; join and filter inputs see the displayed value.
  PostgreSQL checks called system routines and the relation locks acquired by a query that may make
  indirect catalog reads. Unreviewed extension views are catalog reads; extension tables still use the
  ordinary origin checks. A projected built-in catalog view can read its own backing relations, whose
  pinned dependencies are in its rewrite rule rather than all being named in `pg_depend`.
  A name can't mean two things in one statement (ENG-1643). A source, derived table or CTE reference
  whose alias is also a watched catalog name is refused, and the error asks for another alias. A
  catalog's own name may qualify its columns (`pg_class.relname`), but only where an expression
  stands: after TABLE, FROM, JOIN, IN and the like, in a FROM list, in a call or in a longer path it
  still names a relation. `a IS DISTINCT FROM pg_class.b` is refused by this too; an alias avoids it.
  A CTE may still take a catalog's name, because only its definition and the sources that read it are
  exempt, by position. Names fold as the server folds them: MySQL takes `İnformation_schema` for
  the catalog, and SQLite takes a string after `IN` for a table.
- Polaris's own catalog reads before an agent's PostgreSQL statement run in a savepoint that is rolled
  back, which releases their locks (V-567). Every catalog lock held after the statement is then its
  own. A read of a catalog takes about 4 ms more on a local server, most of it planning the check below,
  and one only of catalogs Polaris also inspects, such as `pg_class`, one more round trip. The locks are read through `pg_lock_status()`, which doesn't
  lock the `pg_locks` view as reading it does; the login must still be able to read the view. A catalog
  lock is allowed only for a catalog projected in the statement and what a projected view reads. A
  listed catalog reached any other way is refused, because a routine gets it unprojected, and columns
  such as `pg_constraint.conbin`, `pg_class.relpartbound` and `pg_type.typdefault` hold text a person wrote.
  Two views read a catalog inside a function of PostgreSQL's own, which no rewrite rule names:
  `information_schema.columns` reads `pg_database`, and `key_column_usage` reads `pg_index`. Each is
  allowed only beside its view.
  A lock can't say who took it, so a statement that projects a catalog can't also run code that could
  read the same one whole. That code is a SQL or procedural function the user wrote, reached by:
  - a call, or an aggregate with such a step. What the body reads isn't known, so any such call counts.
  - a view, or a table with a row policy, whose definition uses one, reads a catalog itself, or calls
    what an agent couldn't: an unreviewed built-in such as `query_to_xml`, or an unreviewed extension's.
  - a cast, when the statement brings in its source type and, unless the cast is implicit, names its
    target. A user type is brought in by its name, or by a table, function or operator that has it.
  - an operator the statement writes, or that a word such as IN or LIKE stands for, when its operands'
    types could be there. A one-character operator on a type the statement doesn't have doesn't count.
  - a domain whose check runs one, named as a type, alone or inside another type, or in a table's
    column when the statement also calls a function of any type, which can turn a literal into it.
    Reading a stored value runs no check. A literal compared with an array of such a domain isn't
    looked for: a check answers only true or false, which its error already tells in any statement.

  Some cases can't be told apart cheaply and are refused: such an operator on two built-in types,
  when the statement uses its symbol at all; such an implicit cast between two built-in types, which
  takes a superuser to create; a column of a type that has such an operator, when the statement uses
  that symbol on something else; and an alias spelled like
  such a type. The error says to read them in two statements. C code is trusted here, as below.
  Built-ins that open a catalog through the system cache, such as `pg_get_functiondef` and
  `pg_get_indexdef`, release their locks at once, so this check can't see them inside a routine or view.
- A refusal comes before the statement runs, so neither its rows nor its errors depend on what a catalog
  holds (V-560). PostgreSQL locks what a statement's text and views name when the cursor is declared, so
  the locks are checked there, before the first FETCH, and again at the end. A function locks only as it
  runs, so the text of each SQL and PL/pgSQL function the statement could start is read first, with what
  it calls. Text that can't tell (dynamic SQL, another language, an unreviewed extension) doesn't refuse
  ordinary functions: the statement runs, and if it fails, it answers the same refusal a finished one
  would get. An error in the statement's own wording is still shown. The cost: such a function's ordinary
  failures read as a catalog refusal, and a local read takes about 3 ms more, one that calls a written
  function about 12 ms. MySQL shows no locks, so the views and routines behind a statement are listed
  first; a routine that reads a system schema is now refused, where only its result was hidden. One stored
  in a system schema may name its tables alone, so they are read as that schema's.
- What a MySQL user can't read counts as reading a catalog (V-560), because hiding the result still leaves
  row counts and errors that depend on it. So an agent's read is refused before it runs, with the grant
  that lets Polaris check it, when anything behind it is: a view without SHOW VIEW, a routine whose text is
  kept back (EXECUTE without SHOW_ROUTINE), or a table, view or routine that isn't listed. The cost: a
  user with only SELECT can read tables through an agent and no views, and an ordinary function needs
  SHOW_ROUTINE. MySQL shows such a user nothing that tells an ordinary view from one over a catalog
  (`VIEW_TABLE_USAGE` is empty too). Views nested more than eight deep, and a read whose views and
  routines can't be listed, are refused as well.
- A PostgreSQL login may be unable to read `pg_locks`, so nothing shows which catalogs a statement
  reached (ENG-1643). An agent's read is then refused before it runs, and the error names the grant.
  One exception keeps plain table reads working for such a login: the statement names no catalog,
  view, or table with row security, calls no function outside `pg_catalog`, and the database has no
  operator, cast or domain that runs a routine written in SQL or a procedural language. C code,
  base types and operator classes take a superuser to create, so they are trusted here. Views are refused, not hidden, because a predicate on
  a hidden column still tells its value through the row count.
- The opt-in catalog inventory tests compare identifiers on real PostgreSQL 17 and MySQL 8.4 with the
  committed policy. The inventory needs no row values, sampled data or statement text.
- SQLite substitutes display-safe `sql` and pragma defaults per row, before predicates, ordering and
  result clipping. The child checks bounded, uncut definitions. Comments and expressions that cannot
  be scrubbed safely veto the definition. The same harmless-default rule is used for DDL and table
  pragmas. Only a plain item in a single-catalog SELECT may display substituted `sql`; joins still use
  origin masking for their results, but run against the substituted definition.
- A generated column inherits credential status from the columns its expression names, including
  other generated columns (V-553). A missing expression cannot prove a generated column safe.
  PostgreSQL partitions can use different expressions for the same generated column, so a parent
  with children does not prove the result safe. These decisions feed the same view and result origins
  as ordinary columns.
- MySQL keeps a view's definition from a user without SHOW VIEW, who can still select from the view. Such a view
  is closed, and so is any view or function that reads it, or that reads something the catalog doesn't list.
  Judging it by its own column names showed `password AS p` (V-521). Its columns were hidden at first; now the
  read is refused, as above. A view that takes a column the catalog keeps back from this user still has its
  columns hidden, and the result names the grant that lets Polaris check it.
- MySQL lists only the columns a user has a privilege on, and a stored function or a view runs with its definer's.
  So a function whose body, or anything behind it, reads a table with an unlisted column has its result hidden, and the
  result names the grant (V-527). Which columns the body takes isn't decided: it was written by a person, with
  aliases, `*` and variables that share a column's name, and a wrong guess shows a credential. The cost is that a
  function reading only listed columns of such a table is hidden too. Functions over tables listed in full are
  unaffected. A call in a body that is neither listed nor one of MySQL's own functions refuses the read (V-560).
- A call counts the same in every clause of a SELECT (ENG-1835). A FROM clause ends at any clause that may follow it in the
  dialect, WINDOW, QUALIFY and INTO included; a word that a later MySQL reserves ends it only from that version, because
  before it the word may be an alias. An index hint or a partition list is part of the FROM clause and names no table.
  Inside a FROM clause only a name after a derived table's bracket is an alias with columns; any other is a call.
- A name counts as one of MySQL's own only when no stored function of that name could answer the call (ENG-1835). That
  depends on the version (MySQL 9 no longer has SHA and MD5 built in), so the connection reads the version with its SQL
  mode, and an unknown version knows only what all of 8.0.11 to 9.7 share. For some names, such as COUNT, it also takes
  the bracket right after the name, or IGNORE_SPACE. An opt-in test asks a real server about every listed name.
  MariaDB isn't covered: Polaris can't read from it, as it has no `max_execution_time`.
- Only agents' reads are redacted this way; the user's own Data reads show what the database returns.

### Errors (V-525)

A database quotes row values in its errors: `password::int` fails with `invalid input syntax for type integer: "…"`,
and a duplicate key, a JSON path or a full-text match do the same. So an error an agent's call meets is built from an
allowlist, before it leaves the data layer; the tool result, the Query Log, the write approval's reason and spans
all get that one error.

- The agent reads the server's code and a sentence Polaris wrote for it. The fix says the database's message was left out.
- PostgreSQL's own message is kept when the statement's text is wrong, which the server marks with a position. A type name
  parsed out of a row's value has a position too, but also a `where`, so that isn't kept. The constraint, column and table
  come from the error's separate fields, and only from the server's own constraint checks: a function's RAISE can fill them
  with anything.
- MySQL has no such fields. Its names, and the text near a syntax error, are shown only when the agent's SQL holds them, in
  the agent's spelling.
- SQLite's message is kept when the statement didn't compile. Once it runs, only messages with fixed words are.
- Every `execute` is an agent's. The user's Data reads and grid edits keep the database's full message.
- A message in another language, or a code Polaris doesn't know, gets the general sentence.
