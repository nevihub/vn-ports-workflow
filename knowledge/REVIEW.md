# What a reviewer looks for in VN-Ports

Read by every code reviewer: the merge review (`merge-review` skill), `council` seats, `/code-review`.
A port is a web re-implementation of a Windows visual novel. "Wrong" means it plays differently from the
original, loses a player's progress, or leaks game content. Style is never a finding.

## What failure looks like here (check these first)
1. **Saves and settings.** A change to save/settings shape, keys or versions must still load what an older
   build wrote to the player's browser storage (IndexedDB/localStorage). A silent reset is a blocker.
2. **Caches.** Service-worker cache names, asset manifests and URL keys: a player who already installed the old
   build must get the new files, and must not get a mix of old and new.
3. **Fidelity.** Engine, text, timing, transitions, audio and input must match the original game. A guessed value
   without a `// shortcut: <limit>, <when to upgrade>` comment is a finding.
4. **Shared formats.** Decoded asset formats, offsets and opcode tables shared between extractor, engine and
   tests must change together.
5. **State and timing.** Skip, auto, backlog, rollback, quick-save, menus during transitions, a tab in the
   background, a slow network: state left half-changed, timers not cleared, double-fired events, races.
6. **Startup.** Extra work before the title screen, or before the first scene after Start.
7. **Content leak.** No game content (archive bytes, script text, images, audio, story or dialogue) in tracked
   files, test fixtures, logs or commit text.
8. **Checkers.** A change that edits, skips or loosens a hash-locked checker (`oracles.lock.json`) is a blocker
   unless the user approved it in chat.

## Skip
Ignored game-data folders (never open them), `docs/BACKLOG.md`, `HANDOFF.md`/`STATUS.md`, generated or
vendored files, lockfiles.

## Report format
First line: `FOUND <n>` (n = 0 is a good answer). Then at most 10 findings, worst first, at most 3 nits:
`F1 [blocker|should|nit] [new|pre-existing] <file>:<line> <claim>. Scenario: <inputs/state -> wrong result>. Evidence: <what you read or ran>`
`new` = this change introduced it; `pre-existing` = it was there before. Pre-existing never blocks a merge.
Every finding needs a real `file:line` and a concrete scenario; "might" without a scenario is not a finding.
