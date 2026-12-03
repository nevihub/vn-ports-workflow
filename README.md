# VN Ports Workflow

A method for porting Windows visual novels to the browser with AI coding agents doing most of the work.
Six ports use it today. They cover five engines: N2System, BGI, Artemis, Knife and Diesel/N4System.

**This repo holds no game.** No scripts, art, voices, movies, executables, fonts or story text. It holds the
workflow: the stages, the rules agents follow, a ticket board, and starter files for a new game repo. You
bring a game you own.

## In one minute

- **You** decide what the port should do. You also approve anything risky, such as a deploy, a cost or deleting data.
- **Agents** such as Claude Code and Codex do the work. They reverse-engineer the engine, rebuild it for the web and test it.
- **Tickets** list the work. Each ticket says in plain words what changes for the player. Its `Gate:` line says how
  "done" is judged, and its `Proof:` line names a command that proves it. A ticket cannot close until its proof passes.
- **The board** shows every game on one page: its stage, its progress, what each agent is doing and what needs you.

```mermaid
flowchart LR
    You(["You<br/>decide and approve"]) -- "continue game" --> Agent["Agent<br/>claims a ticket"]
    Agent --> Work["Work and proof<br/>tests, frames, hashes"]
    Work --> Done["done: proof re-runs<br/>ticket closes"]
    Done --> Board[("Board<br/>stage and percent per game")]
    Board -- "needs you" --> You
```

## The stages of a port

Every port goes through the same eight stages. Playable comes before phones, and phones before polish.

```mermaid
flowchart LR
    S0["S0 Research<br/>which engine, which files"] --> S1["S1 Safe repo<br/>game files can't leak"]
    S1 --> S2["S2 Boots<br/>runs with no screen"]
    S2 --> S3["S3 Pictures and words<br/>matches the original"]
    S3 --> S4["S4 Playable<br/>every ending"]
    S4 --> S5["S5 Phones<br/>touch and iOS audio"]
    S5 --> S6["S6 Faster and smaller"]
    S6 --> S7["S7 Live<br/>you deploy"]
```

## Start a port

1. Read [`AGENTS.md`](AGENTS.md) for the work loop and hard rules. Read [`knowledge/PLAYBOOK.md`](knowledge/PLAYBOOK.md)
   for what each stage needs.
2. Pick a route in [`docs/PORTING-GUIDE.md`](docs/PORTING-GUIDE.md):

   | Route | When | You build |
   |---|---|---|
   | A: compile an open engine to WebAssembly | an open engine already runs this game | the web shell, saves, audio |
   | B: write your own engine in TypeScript | no open engine fits | an opcode spec first, then the engine |

   Check the licence first. If you compile a GPL engine to WebAssembly, you must publish its source.
   [`docs/ROUTE-DECISION.md`](docs/ROUTE-DECISION.md) compares a third option.
3. Make the game repo: `npm run new-port -- <id> "<Full name>" "<engine>"`. It copies [`templates/`](templates/),
   including the content firewall, before anything is committed.
4. Hand it to an agent with the prompt below.

## Send an agent

> Clone `<repo-url>`, `cd <game-folder>`, read `docs/AGENT-START.md` and follow it.
> Run `npm run issue -- goal` first, then the loop. Decide with `knowledge/DEFAULTS.md`; ask me only for
> what `AGENTS.md` says needs the user. Commit locally, never push. Start by reporting Playable yes/no,
> the stage and %, and the tickets you claimed.

Commands you'll use most. Run them in the game folder unless the table says otherwise.

| Command | Does |
|---|---|
| `npm run issue -- start` | claim the next ticket and print the goal |
| `npm run issue -- done <ID> --note ... --evidence ...` | re-run the ticket's proof and close it |
| `npm run kb -- "<words>"` | search lessons and notes before solving a problem twice; run it in this repo |
| `npm run firewall` | prove no game content is about to be committed |
| `npm run board` | open the board in your browser |

## How the work is checked

- **Proof per ticket.** `done` runs the ticket's `Proof:` command and refuses to close on a failure.
- **Locked checkers.** The scripts that judge the work are hash-locked, so an agent can't loosen a check to pass it.
- **Review at every merge.** A fresh agent reads the merged code against
  [`knowledge/REVIEW.md`](knowledge/REVIEW.md). It looks for broken old saves, stale caches, differences from the
  original and leaked game content. The merging agent answers each finding before the merge.
- **Frames for visual fixes.** A fix to what the player sees needs frames from before and after, compared with the original
  game where it can be captured. Matching hashes prove stability, not likeness.
- **Evidence labels.** Reverse-engineering claims are marked `PROVEN`, `STRONG` or `LEAD`. One source is a lead.

## What's in this repo

| Folder | What |
|---|---|
| [`AGENTS.md`](AGENTS.md) | work loop and hard rules; agents read it first |
| [`knowledge/`](knowledge/) | stages, defaults, review rules, engine notes, lessons from all ports |
| [`board/`](board/) | ticket CLI (`issue.mjs`), board page (`board.mjs`), search (`kb.mjs`), code review (`review.mjs`), new-game scaffold |
| [`templates/`](templates/) | starter game repo: firewall, proofs, PWA shell, touch input, asset packing, build |
| [`docs/`](docs/) | porting guide, route choice, per-ticket checklist, engines side by side |
| [`examples/`](examples/) | a small sample ticket ledger and decision log |
| [`scripts/`](scripts/) | `check-repo-clean.mjs`, which proves no game content is in this repo |

## Rules that matter most

- Game files live only in ignored folders. The firewall runs before every commit.
- Nobody prints story text or dialogue in code, docs, tests or commits. Cite `file:line` instead.
- Nobody modifies the original game install.
- Agents commit locally. You push and deploy.

[`knowledge/DEFAULTS.md`](knowledge/DEFAULTS.md) lists the standing choices, so agents don't stop to ask.
