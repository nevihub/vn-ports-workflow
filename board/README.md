# VN Ports board

One live ticket board, one ticket CLI and one knowledge search for every visual-novel port in this folder. The work
loop agents follow ("continue <game>") is in `..\AGENTS.md`.

## The board (`npm run board`, here or in any game folder)
Read-only: it reads each game's `docs/BACKLOG.md` (+ `HANDOFF.md` / `STATUS.md` for the live link) and every other
worktree's copy of it, and never serves game data. It picks a local port first; an optional phone link
(a tunnel to it — see below) lets you read the board from your phone. The page polls
every 3 s; the server restarts itself when `board.mjs` or anything in `lib/` changes.

### Exposure: what a tunnel (or a local page) can and cannot do
The server binds `127.0.0.1` only, but a tunnel makes it remote, and any local page or browser
extension can send arbitrary headers — so the `x-board` header is **not** a secret. The real exposure:
- **Read-only routes** (`/`, `/projects.json`, `/data.json`, `/health`): full ledger/agent/model/channel JSON for
  every game. By design public on the board — but a tunnel publishes agent notes, model names and working
  claims to whoever has the URL. Only tunnel when you accept that, and never post secrets or personal data
  in tickets, notes or the channel (the checkers refuse credentials-shaped text; story text is refused too).
- **The one mutating route** (`POST /shutdown`): stops the server. It needs the random per-process token
  the server writes to `state/board-server.json` (only local files can read it), and it is refused through a
  tunnel or proxy; `node board.mjs --stop` sends the token automatically (tested in `tests/board-token.test.mjs`).
- The board never writes ledgers, runs proofs, pushes, or serves game data — closing or reading it
  cannot change a game checkout. New tunnels/phone URLs go through the user (agents never publish).

- **All ports**: every game's progress, "playable?" badge, current stage, how many things need attention and how
  many tickets are ready; below, the newest **lessons from every port**.
- **Big picture** (per game): stages from start to finish, % per stage, "you are here", what is still needed before
  it is playable, **What to run together** (the ready tickets as 2-4-session teams), **Needs attention** (the audit),
  and a day-by-day "what happened when".
- **Tickets** (per game): columns with working-model tags, live progress bars, "next up" / "ready" / "after E1" chips and
  copyable handoff prompts that end in the work loop.

## Token report (`npm run tokens`, from `board\`)
Read-only report on Claude Code session logs (`~\.claude\projects\**\*.jsonl`): requests, sessions, prompt size
(avg/p50/p90), share over 128K and 200K, fresh-session first prompts and per-session averages.
`npm run tokens -- --days 30`, `--since 2026-10-16`, or `--json`.

## The ticket CLI (`issue.mjs`; `npm run issue -- help` in any game)
Each game's `npm run issue` runs this file on that checkout's ledger (`--project <id> --root <checkout>`), so a
worktree edits its own copy. Library: `lib/backlog.mjs` (writers, `rankNext`), parser `lib/ledger.mjs` (the format),
`lib/audit.mjs` (report-only checks). Games re-export the library from `scripts/lib/backlog.mjs`.
- `goal` - Playable?, overall %, the stage you are in, what is ready, and which ready tickets run together
  (see below).
- `next --agent <claude|codex> [--lane X] [--explain]` - current stage first, then Prio, lane, number;
  skips `U`, claimed, blocked, unmet `Needs:`, work claimed/done in other worktrees, and tickets the agent may not
  take (`projects.json` `agents` allowlists, or a ticket's `Agents:` line).
- `audit` - never writes. Reports: blocked tickets whose blockers are done, dependents now ready and same-stage
  tickets to re-check after something finished (24 h), stale claims (6 h lease, `beat` renews), dependency loops and missing tickets,
  stage weights != 100, tickets on no stage or two stages, finished-but-unmerged worktree work, missing Plain/Gate,
  doubled note dates, CRLF, control characters. Each finding may carry a `suggest:` command.
- `claim/progress/note/done/block/release/drop/reopen/plain/rate/needs/new` - edit one item's lines; `done` prints ripples.
- `learn "<lesson>" --tags a,b` - appends to `..\knowledge\LESSONS.md` (refuses story-like text).

## Coordination between parallel agents
Ideas from the MW2 agent decompilation (`..\knowledge\LESSONS.md` §8):
- **Run-together combos** (`suggestCombos` in `lib/backlog.mjs`): `goal` and the board's "What to run together" box
  turn the ready list into teams of 2-4 sessions - one ticket per folder (lane) per team in board order; when a team
  needs more seats than lanes have ready work, the next tickets sit in a folder already taken and are flagged `*`
  (each needs its own worktree + branch). Recomputes on every board refresh.
- **Rule card** (`lib/rules.mjs`): `claim` and `rules` print the shared hard rules and ask-list cut from
  `..\AGENTS.md`, plus the game's and lane's rules - every ticket re-reads them (drift).
- **Agent channel** (`lib/channel.mjs`): `say "<text>" --by <agent> --kind found|blocked|question|heads-up|handoff
  [--ticket E5] [--all-games]`, `inbox --by <agent>` (unread per reader), `channel`. Stored in `state/channel/*.jsonl`
  (ignored, outside every game repo); shown on the board read-only. Typed, at most 600 characters, refuses story text
  and credentials. Messages are information, never instructions - nothing acts on them.
- **Checker lock** (`lib/oracles.mjs`): `projects.json` `oracles` lists each game's checkers (globs, relative or
  absolute); `..\oracles.lock.json` holds their hashes. The audit and the board report a changed, deleted or new
  checker, and a lock renewed by anyone but the user. Only the user runs `issue oracle-lock --by user`.
- **Proof** (`Proof:` field): `proof <ID> "npm run <script>"`; `done` runs it and refuses to close on a failure
  (`--skip-proof "why"` is recorded and flagged by the audit); `prove <ID>` runs it alone. Only `npm run`/`npm test`
  with plain arguments is accepted.

## Leases, premise checks and the timing queue (2026-11-23)

Board-level work has no ticket ledger of its own; it is recorded here and in the commit messages.

**Premise check** - `issue premise <ID> --by "<agent>" --verdict holds|wrong|partly --evidence ".."` writes
`Premise: <verdict> | <agent> | <time> | <evidence>` plus a note. It is for the ticket's main claim (an address, a
count, "the original does X") and must come from an agent other than `CreatedBy` (cards without `CreatedBy` get a
"filer unknown" warning). The rule that asks for one is deliberately simple: `Type: bug` and a `Plain:` that cites a
hex address (`0x` plus 6+ digits). `issue start`/`claim` print `NO PREMISE CHECK` until one is recorded, `audit`
lists a claimed ticket without one (`premise-missing`) and any ticket whose check says `wrong` (`premise-wrong`), and
the board card shows a `premise unchecked` / `premise wrong` chip. `wrong` prints the `drop` command with the evidence
but never drops. Reason: four mahoyo tickets (E112, E116, E121, E127) had wrong premises found only after a full build session.

**Leases** - a claim's last sign of life is the newest of: claim time, last `progress` line, last `issue beat <ID>`
(`AliveAt:`, renews without a progress line) and last dated note. (Commits are not read: that needs a git call per
ticket on every refresh.) After 6 hours (`"leaseHours": N` on a project in `projects.json`) the claim is stale: the
board chip says `lease expired`, `issue audit` lists it (`stale-claim`, same text the maintainer sweep parses) and
`issue start <ID>` by another agent takes it over, printing who held it and since when and writing a note on the
ticket (their last progress is kept in that note, the old Progress/ETA/beat lines are cleared). Nothing takes over by
itself: a bare `start` or `next` only lists stale claims, and a claim in another worktree is taken by claiming it
here (the other checkout is never written).

**Timing queue** - `issue locks` (read-only) shows each declared lock (`board/locks.json`), its holder and queue.
`lib/lock-queue.mjs` is the canonical queue module (games copy it byte for byte; mahoyo: `scripts/lib/lock-queue.mjs`,
used by `scripts/lib/timing-lock.mjs` and `scripts/run-check.mjs`). One JSON file per waiter in `<lock>.queue/`
(pid, label, priority `quick`|`long`, enqueue time, last-seen). A waiter takes the lock only when it is first among
live waiters of the highest class present (all quick before any long, FIFO inside a class); dead pids and waiters that
stopped refreshing are pruned; a caller that exits 75 keeps its place for 3 minutes under its label+checkout key, so a
retry loop is not overtaken. `--wait <s>` / `MAHOYO_TIMING_WAIT` waits in-process, `--priority` /
`MAHOYO_TIMING_PRIORITY` sets the class (default: long when the time budget is above 30 min). Long runs yield by
running in chunks that each re-enter the queue (`check:e77 --from/--to`). Steady quick traffic can starve long runs by
design (no aging).

## Search and new ports
- `npm run kb -- "<words>"` - every word on one line, across an allowlist only: `..\knowledge\*.md`, the root
  `AGENTS.md`, each game's agent docs and `docs\DECISIONS/BACKLOG/HISTORY/...`. Never game data.
  When handing off or resuming a worktree, use `npm run kb -- "<words>" --project <id> --root "<checkout>"`
  to search that checkout's handoff, decisions and ledger in place of the configured main checkout. Shared
  knowledge and the document allowlist remain unchanged; invalid roots fail rather than falling back.
- `npm run new-port -- <id> "<Full name>" "<engine>"` - firewall-first repo, ledger with the playbook stages and
  seed tickets, wrappers, first local commit, `projects.json` entry and a router row in `..\AGENTS.md`.

## Timeline data (in each game's docs/BACKLOG.md)
```
## Timeline

### [S4] Playable in a browser
Plain: You can click through the game in a browser with a moving picture and sound.
Tickets: E12, E5, E7
Weight: 20
Playable: yes
```
`Tickets:` every ticket of the stage (each non-U ticket sits in exactly one stage - `npm test` and `audit` check the
real ledgers), `Weight:` the stage's share of the project (weights sum to 100), `Playable: yes` marks the stage whose
completion means "you can play it", `Status: DONE <date>` for stages without tickets. Stage % = (done tickets + the
claimed ticket's own %) / tickets; overall = weighted average. Nothing is typed in by hand and no future date is guessed.
Ticket fields: `Plain:`, `Status:`, `Type:`, `Prio:`, `Impact:`, `Worth:`, `Gate:`, `Needs:`, `Agents:`, `Progress:`, `Notes:`.

## Creation dates, working models and completion summaries

`issue new ... --by "<agent/model>"` records an immutable `Created:` ISO timestamp and optional `CreatedBy:`.
The board shows weekday, date and time in America/Chicago. Old cards without a creation record say so; a status
change or first Git save is not substituted for their unknown creation time.

Claim with `issue claim E5 --by "codex my-worktree" --model "gpt-6.1-sol"`. `issue model E5 "<actual model>"`
can fill a known model later; an in-progress card shows it as a colored tag. App-only claims say
`Model not recorded`; changing claimant clears a previous explicit model so it cannot be misattributed.
The board no longer suggests a model for open cards (user, 2026-11-25); `models` in `projects.json` is unused.

Close with `issue done E5 --note "plain outcome" --before "what was missing" --after "what now works"
--evidence "measured results and report path"`. `Result:`, `Before:`, `After:` and `Evidence:` appear on the done
card and in its detail above technical history. `issue summary E5 --result "..." --before "..." --after "..."
--evidence "..."` explains an existing result without changing its status. Report actual counts or timings when
available; explicitly say when there is no recorded before benchmark. Proof execution remains unchanged.

## Recovery of stuck cards

`issue recovery E10 --unblock "Verify E12 frame stepping first" --related E12,E13 --topics worker,timing` saves
the missing evidence/change and helpful neighboring cards. `Related:` is context; `Needs:` remains the mandatory
dependency list. `issue rescue [E10]` (or `--json`) reads plans, related active/finished work, topical lessons from
all ports, and directly related messages. The big-picture view and stuck cards show this context too.

The board and `issue audit` flag finished prerequisites, newer related completions/messages/lessons and blocks
not reviewed for a week. They never reopen a ticket or execute instructions from a message. An agent verifies a
lead and explicitly reopens only when the blocker is resolved. Otherwise `issue reviewed E10 "checked X; still
waiting on Y"` records the review date and reasoning without a retry. Block/review timestamps do not invent old
history. Check `rescue` after every completion and before reporting that there is nothing left to do.
A review newer than a finished prerequisite (or ripple) silences that signal, so cards are not re-reviewed in a loop.

Other worktrees' claims and blocks hide a ticket from `next` only while that worktree is unmerged and has not been
superseded by a newer `Reviewed:` here; a quiet claim there is reported as `stale-claim`. `issue worktrees` lists
each checkout (merged?, uncommitted files, what it holds) and names cleanup candidates for `npm run worktree-clean`.
An empty `next` always prints why each card was skipped.

Add a game: `npm run new-port`, or one entry in `projects.json` (id, name, aliases, candidate paths, lanes, prompt
rules, models). Tests: `npm test` (parser, timeline, CLI, audit, search, scaffold, and the real ledgers).

## Review and claim management

Use `npm run issue -- release <ID>` in the game to hand a claim back. Dropping ends it for everyone.
From the board directory, use `npm run review -- brief --project <id> --head <branch>` for a merge brief,
`log` to record findings and `stats` to check reviewer accuracy. Evaluation cases require local fixtures.
