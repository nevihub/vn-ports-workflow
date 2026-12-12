# VN Ports Workflow

Use this repository to plan and test a browser port of a Windows visual novel. Each game gets its own Git repository, ticket list and checks. The board shows progress across games.

You need Git, Node.js 22 or newer, and npm. You can try the workflow on one computer without a game, an AI subscription or a hosting account.

## Try it with a sample project

Clone this repository and open a terminal at its root. Configure your Git author name and email for local commits. Pick a new folder name if you already have a folder called Sample.

```sh
npm run new-port -- sample "Sample" "Unknown"
cd Sample
npm run doctor
npm run issue -- goal
npm run firewall
npm run board
```

The first command creates a Git repository in Sample and registers it with the board. The generator writes a starter firewall, configuration and research tickets. The doctor reports missing tools and game files. The board runs locally.

To start a real port, choose a new ID, folder name and engine. Read the [porting guide](docs/PORTING-GUIDE.md) and [route comparison](docs/ROUTE-DECISION.md) before you decide whether to reuse an engine or write one.

## Work on a ticket

From the game folder, run `npm run issue -- next` to see what can start. An agent can claim the next ticket with this command. Replace the quoted values with the agent, checkout and model you use.

```sh
npm run issue -- start --by "<agent> <worktree>" --model "<actual model>"
```

Each ticket has a goal, an acceptance condition called `Gate:`, and a command called `Proof:`. When you close a ticket, the tool runs its proof. To give a claim back, use `npm run issue -- release <ID>`. Dropping a ticket ends it for everyone.

For an agent working on an existing game, give it access to both repositories and replace the placeholders in this prompt. A fresh workflow clone has no game folders.

> Clone `<repo-url>`, `cd <game-folder>`, then read the workflow's [start guide](docs/AGENT-START.md) at `docs/AGENT-START.md` and the game's AGENTS.md. Run `npm run issue -- goal`. Report which tickets you claim and what will prove each one. Keep commits local.

## Manage several games

Run these commands from the workflow root. Replace the project ID, branch, path and ticket with your own values.

| Command | What it does |
| --- | --- |
| `npm run health` | Lists stale claims, worktrees and notes ready to archive. |
| `npm run workspace -- sample task/r2 <absolute-path>` | Creates a separate checkout for one game. |
| `npm run begin -- sample R2 --by "agent checkout" --model "model"` | Checks the checkout, claims R2 and finds related notes. |
| `npm run context -- sample R2` | Shows the ticket without its history. |
| `npm run finish -- sample R2 --note "..." --before "..." --after "..." --evidence "..."` | Checks the handoff, runs the firewall and proof, closes the ticket and audits the result. |
| `npm run test:all` | Checks this repository and runs the board and template tests. |

Add `--root <absolute-path>` to begin, context and finish for a separate checkout.
If the game sits outside the workflow folder, set `VN_PORTS_BOARD` to the absolute path of the board directory for its commands.
[Local integration](board/INTEGRATION.md) explains how to enable automatic merges after review and testing.

## Find a reference

| When you need to | Read |
| --- | --- |
| Choose an engine | [`docs/ENGINE-CAPABILITIES.md`](docs/ENGINE-CAPABILITIES.md) |
| Compare approaches | [`docs/ROUTE-DECISION.md`](docs/ROUTE-DECISION.md) |
| Check a ticket before closing it | [`docs/CHECKLIST.md`](docs/CHECKLIST.md) |
| Review a change | [`knowledge/REVIEW.md`](knowledge/REVIEW.md) |
| Configure the board | [`board/README.md`](board/README.md) |
| Pick optional files | [`knowledge/TEMPLATES.md`](knowledge/TEMPLATES.md) |

## Keep game files out of Git

This repository contains no game assets. Use a copy you have permission to work with. Keep the original installation unchanged and put game files in the game's ignored folders. Run the firewall before committing. Keep dialogue out of logs, tests and bug reports.

Read the [agent rules](AGENTS.md) and adapt the [project defaults](knowledge/DEFAULTS.md) to your devices and distribution plan. The [playbook](knowledge/PLAYBOOK.md) describes each stage. The [templates](templates/) are optional files you can copy into a game repository. Publishing requires separate approval.
