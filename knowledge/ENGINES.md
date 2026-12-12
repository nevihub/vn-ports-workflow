# Engines seen so far, and what transfers

One section per engine. Facts here are pointers with their source; the details live in each game's docs (search
them with `npm run kb -- "<words>"` from `VN-Ports\board`). When a new port starts, add a section for its engine with
the same headings and fill it as research lands. Never quote game text here.

## At a glance
| | Saya no Uta | Subahibi | Sakura no Uta |
|---|---|---|---|
| Engine | NitroPlus N2System family (`saya.exe` v2.00) | BGI / Ethornell (`BGI.exe`) | Artemis (Re:Graphic) |
| Scripts | `.nss` source text | compiled scenarios + `._bp` system programs (bytecode) | system Lua (`init.lua`, `adv/*.lua`) + `.asb` scripts, `.iet` entry (`system/first.iet`) |
| Archives | NPA v1 | ARC20 / PackFile; DSC, BSE, CBG, BW inside | `.pfs` (pf6, pf8; split `.pfs.000/.001/...`) |
| Open runtime used | none - our own TypeScript VM; libnpengine (LGPL-3.0) as behaviour reference only | OpenBGI (GPL-2.0) compiled to WASM (route A) | artemis-compat (C++17, GPL-3.0) compiled to WASM, patched on a local branch |
| Rendering | own WebGL2 renderer, 800x600 | WebGL presentation of the engine's frames | no-GL CPU compositor host in WASM (images, text, E-mote meshes); live presentation is ticket E12/E13 |
| State (2026-10-18) | live, faithful 1:1, ~97% | live, playable, compatibility-first | in progress, not playable yet (~39%) |
| Where the details are | Game A's `AGENTS.md` (architecture table), `docs/ENGINE_SPEC.md`, `docs/RENDER_SPEC.md`, `docs/SAVE_SPEC.md` | Game B's `CLAUDE.md`, `docs/DECISIONS.md` (grep it), plan docs | Game C's `CLAUDE.md`, `HANDOFF.md`, audit notes, `outputs/*.md`, engine reports (all in ignored folders) |

## What transfers between them
- **Running the original logic beats reimplementing it.** Saya needed a hand-written VM (no usable open runtime);
  Subahibi and Sakura compile an existing open runtime to WASM. Check for an open reimplementation first
  (`LESSONS.md` §7: write an opcode spec only when none exists).
- **Archive serving:** Cloudflare Pages ignores HTTP Range and caps files at 25 MiB, so every port splits archives
  into blocks + `parts.json` with a content version (`LESSONS.md` §4 Hosting). Sakura reads blocks through a bounded
  cache over synchronous XHR from the WASM host, which blocks prefetch (Sakura E10) - an async host (worker,
  Asyncify/JSPI) is the known upgrade path (Sakura E13 measures it).
- **Saves:** with an existing engine, use its own save path and persist its files verbatim (Subahibi/OpenBGI);
  only a hand-written VM needs its own serializable frame stacks (Saya).
- **Audio on iOS:** transcode Ogg to AAC at build time; decode only while audible; missing files end silently
  (Saya found 4 voice files referenced but absent from the shipped archives).
- **Mobile shell** (touch bar, long-press = right click, held skip, safe areas, PWA without a service worker cache
  of the game) is engine-independent: `knowledge/templates/src/mobile/*`, `scripts/pwa.ts`.
- **Content firewall** for each game: derive the forbidden text set from that game's own script strings (8-token
  shingles) and self-test on a planted fixture before the first commit (Saya `check-firewall.mjs`, Subahibi
  `scripts/check-firewall.mjs`). Sakura relies on ignored V: folders and has no shingle firewall yet.
- **Headless first:** every port got to "boots headless with a census of unknown opcodes/built-ins" before any
  browser work; candidate runs default to headless, and each locked check keeps its own launch settings (some run a
  headed browser). Running the original game on screen for reference frames follows the root `AGENTS.md` rule.
- **GPL runtimes:** publishing a WASM build derived from a GPL runtime means publishing its source (approved for
  Subahibi's OpenBGI route; ask before the first public Sakura build).

## Switch Mahoyo / Knife (Witch on the Holy Night)

- PROVEN (source): pinned [Knife 0.9.10](https://github.com/AuroraWright/knife/tree/dee6f9d57fedc38fc6a09778dd2edc8d9280b163),
  MPL-2.0, implements Mahoyo execution, rendering, text, menus, audio and saves. `knife-core` parses formats;
  gameplay execution is in `knife/src/game.rs`. Native release build and 62 unit tests pass; game acceptance is pending.
- PROVEN (source): Switch MRG/MZP/MZX archives, BNTX/BFFNT/BFTTF resources, BFSAR/Opus audio and movies need their
  existing readers preserved. Whole-archive mmap is native-only; browser reads require bounded owned buffers and
  correct offsets above 4 GiB. The sound archive's startup indexing also needs a separate browser asset step.
- PROVEN: the supplied updated executable is 1.0.2, build prefix `38483f1729c6ffdd`; the pin accepts Mahoyo
  `59886436b329250b`. A filename or display version is insufficient to establish executable-table compatibility.
- STRONG route: port existing Knife to WASM after native reference validation; avoid writing another VM.
- LEAD: engine + renderer in a worker with OffscreenCanvas/WebGPU. Browser support, real movie transfer, mobile
  memory and complete game coverage remain feasibility gates, not established capabilities.
- Pitfalls: upstream Git includes game-derived table bundles/captures; keep a verified private source snapshot and
  tracked original patches, not imported history. Preserve MPL duties. PC HFA/CHS is a different compatibility task.
- Transfers: private asset manifests, small served parts, verbatim engine saves and measured player loading flow.
  The user's Mahoyo boundary defers optional UI/font/comfort features until the complete game passes validation.
- Details: `Witch on the Holy Night/docs/RESEARCH.md`, `docs/DECISIONS.md`, `upstream.lock.json`.

## Nitroplus Diesel / Mware / N4System (Full Metal Daemon Muramasa, JAST English 1.03)

- PROVEN (census, 13/13): NPK3 v1 archives; AES-256-CBC index and segments with the archive IV, zstd when packed <
  size. Layout agrees across conscripter-convert `npk.rs` and MwareStuff `NPK File Table.bt`. The key is built in
  the exe from eight dword stores; `Full Metal Daemon Muramasa/scripts/npk.mjs` reads it at run time (never commit it).
- PROVEN: scripts are 1,884 compiled Squirrel 2 closures (`SCRP` 16-byte header, then FA FA `RIQS`); exe says
  "Squirrel 2.2.4 stable". Pictures are WebP under `.png` names; audio Ogg; movies WMV; shaders compiled DXBC.
- PROVEN (strict parse, 1884/1884): `SCRP` header = u32 16, u32 stream length, u32 stream end; the stream is a
  stock 2.2.4 closure with the 32-bit layout plus ONE non-stock opcode 0x3D (TOSTRING: `STK(arg0) = tostring(STK(arg1))`, PROVEN
  from the exe's 62-case VM switch; the VM lives in `muramasa_en.exe`, not `Mware.dll`); after TAIL a constants table (u32 count; u16 len + NUL-terminated
  name + Squirrel object). Reader: `Full Metal Daemon Muramasa/scripts/lib/closure.mjs`.
- STRONG route: stock Squirrel 2.2.4 (zlib-style licence) + that one opcode, in WASM + our own built-ins host
  (Saya-style, not a converter). The "3D" Tsurugi viewer is 46 pre-rendered movies, not meshes.
- PROVEN (headless boot, E3): `media/script/main.nut`'s top level is the frame loop; the exe runs it as a thread,
  one wakeup per frame. The title menu is `system/sys_titlelogo.nut` `main` -> `WaitSelect`. Natives are C++
  functions bound by typed thunks (`mov edx, <fn>; push <name>; call <register helper>`); create/load natives
  return int (< 0 = failure); vector getters leave results in root `SQMATH_RET_1..3`. `RandomI(a, b)` is Mware
  `CRandom::GetInt`, inclusive [a, b]. Screen 1024x576 from system.npk `setting.ini` (exe 1280x720 = ini
  defaults only); saves under `%APPDATA%/Nitroplus/Muramasa/1.00`. Models: `engine/sqhost/natives.sq`.
- PROVEN: archives mount from a fixed root list plus `FindFirstFileA("patch/*.npk")` only; JAST 1.03 ships its
  patch npks in the root, so the game never loads them (its photosensitivity screen draws black).
- STRONG (E5, pixel-exact on static screens): sprites draw at move(x, y) top-left, scale/rotate about setPivot, fade =
  alpha, higher priority on top; BLEND_MODE_* map onto canvas composite modes. Browser host = the same host C++ built
  for the web with a synchronous file fetch; scripts name files with other letter case than the archives.
- PROVEN (E6, exe 0x488980/0x4e5b30): `TokenizeText` turns `#{ruby}base#` into RUBY tags, upper-cases tag names and keys,
  drops TAB, keeps `&`+next byte, and returns lines of `{text, len}` / `{tag={name, param, value}}` tokens
  (len = UTF-16 units). Typing: step = slow + (fast-slow)(1-s)^4, slow/fast = 255/(60 t); total ms = 16 A / step.
  The first text wait is the first `CustomWaitRead` (function_textbox.nut). Mware reads the cursor with
  GetCursorPos, so a scripted click on the original needs the real cursor moved (capture-ref `-SetCursor`).
- PROVEN (E7): text is GDI (Mware imports CreateFontW, GetGlyphOutlineW, GetTextMetricsA, AddFontMemResourceEx; no
  kerning). English face "Droid Serif Muramasa" (font.npk TTF via setting.ini [Font]) at 20 px; fonts register through
  `g_App.loadSystemFont({name, system_font_name, size, weight, charset, vertical, noAA, bias})`. `setErase(true)` hides
  sprites and text. Hinted advances measured with GDI: `Full Metal Daemon Muramasa/scripts/font-gdi.mjs`.
- Not this engine: the 2009 Japanese Muramasa is N2System (NPA/NSS, like Saya). conscripter-convert's English
  build needs that Japanese install; it is a useful behaviour reference for Diesel details.
- Details: `Full Metal Daemon Muramasa/docs/DECISIONS.md`.

## Template for a new engine
```
## <Engine name> (<game>)
Scripts / archives / images / audio / video formats - with the tool that verified each (and its denominator).
Open runtimes or tools found, licence, how far they get (boots? title? first scene?).
Entry points that worked for RE (string tables, dispatchers, init defaults).
Pitfalls (each with the evidence that showed it).
What transfers from the engines above, what does not.
```
