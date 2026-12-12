# Standing defaults

Use these starting points until your project chooses different ones. Record the choice, evidence and tradeoffs in the game's `docs/DECISIONS.md`. Keep project instructions in its `AGENTS.md`.

## Player experience

- Get one complete route working before optimizing it. Check every ending before calling the port playable.
- Compare input, text timing, menus, transitions and audio with the original. Document deliberate differences. Test old saves after changing the save format.
- Let players skip the intro where the game permits it. Keep skip and backlog controls accessible on touch screens.
- Choose target browsers with the project owner. Check audio after the first tap, backgrounding and resume. Test the installed web app separately if you offer one.
- Keep saves local and provide a way to export and restore them. Report failed writes.
- Include a manifest and icons for installs. Keep the service worker opt-in only. Fetch the page from the network first. Ask before switching versions during play.

## Performance

Measure cold and warm visits separately. Time navigation to a usable title screen and Start to the first playable scene. Record the device, browser, network and how you skipped the intro.

For example, a desktop project on a 50 Mbps connection could target five seconds to title on a cold visit and two on a warm visit. Pick limits for your own devices and record them before comparing builds.

## Development

Use an existing engine when its licence and platform support fit the project. For new code, consider TypeScript with a type check. Use WebAssembly when it helps reuse an engine or fixes a measured bottleneck.

One person or agent writes to each checkout. Use the ticket board for progress. Mark reverse engineering claims PROVEN, STRONG or LEAD according to the evidence. After two failed attempts at a gate, record the blocker and what you tried.

## Distribution

Start locally. Decide whether players supply their own files or use an authorized distribution. Check permissions, file size limits and costs before choosing a host. Ask the owner before publishing, spending money, using a new domain, deleting data or relaxing a locked check.
