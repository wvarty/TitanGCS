# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, Copilot and others) working with code in this repository.

## What this is

TitanGCS is a ground control station for ArduPilot vehicles over MAVLink, on Windows, macOS, Linux, Android and in a browser,
in Electron, React and TypeScript. `docs/engineering.md` says how it is put together; read it next.

## Build & run

Node 22.12 or later (not 25 or later, which no longer ship corepack), and pnpm through corepack: `pnpm` is not assumed
to be on the PATH, and `corepack pnpm …` uses the version pinned in `package.json`.

```bash
corepack pnpm install   # once; Electron and the native parts (serial, USB) come prebuilt, no compiler needed
corepack pnpm dev       # the app from source, reloading the interface as it changes
```

| Command | What it does |
|---|---|
| `corepack pnpm dev` | The app from source; main, link host and services restart the app when they change |
| `corepack pnpm build` | Builds main, preload, link process and renderer into `apps/desktop/dist` |
| `corepack pnpm package` | Installers for this machine's system in `apps/desktop/release`; or name the systems: `package mac win linux linux-arm64` |
| `corepack pnpm web` / `web:build` / `web:start` | The app for a browser at http://localhost:5180: from source, built, or the build served |
| `corepack pnpm test:web` | The browser app in this computer's Chrome, hidden; `TGCS_CHROME=<Chrome's program>` where it isn't in the usual place |
| `corepack pnpm check` | Types, lint and unit tests |
| `corepack pnpm test` | Unit tests |
| `corepack pnpm test:sitl` | The link host and services against ArduPilot's simulator |
| `corepack pnpm test:e2e [tests/<file>]` | The real app, driven by Playwright; `*.sitl.spec.ts` fly a simulated vehicle |
| `corepack pnpm gen:mavlink` | Regenerates the MAVLink dialect |
| `corepack pnpm strings` | Lists the texts that have no Spanish, French or German yet; with `--fix` it puts `strings.json` in order |

- `package` builds the installers (dmg and zip on macOS, setup.exe and zip on Windows, AppImage and deb on Linux), with
  `version.txt`, `checksums.txt` and `ChangeLog.txt`, then starts the packaged app hidden and runs its tests. It can
  make all three systems' packages on a Mac; the native parts for each are kept by `pnpm-workspace.yaml`
  (`supportedArchitectures`). `linux-arm64` is for a Raspberry Pi 5, and is made on an ARM computer.
- The updater's address is fixed at build time from `TGCS_UPDATE_URL` (CI sets it to this repository's releases), and
  can be changed with the `update_url` setting.

### CI

GitHub Actions, `.github/workflows/ci.yml`:

- **check**, on every push and pull request: types, lint and the unit tests (`pnpm check`), a few minutes. Nothing is
  published without it.
- **smoke**, on every push and pull request: the app's tests tagged `@smoke` (`SMOKE` in `apps/desktop/tests/app.ts`):
  starting, connecting, the safety questions, writes to the vehicle and each main area once. It holds no build back yet.
- **Nightly** (`.github/workflows/nightly.yml`): the whole of the app's tests on `development`, which holds nothing back
  either. SITL and the packaged app are tested locally before a release to `main` (`corepack pnpm test:sitl`,
  `corepack pnpm package`).
- **package**, on every push and pull request, on macOS, Windows and Linux, x64 and ARM: the installers for each system
  (`pnpm package <system> --no-tests`, with `TGCS_UPDATE_URL` set), kept as the run's artifacts. Without `--no-tests`,
  as locally, the package for this computer is also started and tested. The Linux ones are installed and started there
  (`packaged.spec.ts`), ARM's with as little OpenGL as a Raspberry Pi has. Each job has a time limit that fails it rather
  than let it hang.
- **android**, on every push and pull request: the Android app's `.apk` (`corepack pnpm --filter @tgcs/mobile apk`), with the same
  version. It is signed by the key in the `ANDROID_KEYSTORE` secret; the app has no updater, and a newer one is installed over it.
- **publish**, after package, android and check, on pushes to `development` and `main` only: a push to `development` replaces the `development-build` prerelease, and a
  push to `main` creates the `TitanGCS-<version>` release, marked latest (`gh workflow run ci.yml --ref main -f update=true` updates the newest one in place instead). The in-app updater reads both
  (`<releases>/latest/download/version.txt`, and `<releases>/download/development-build/version.txt` for Dev
  updates), as the app is opened; every build's version ends in CI's run number (`0.5.0.123`), so nobody has to raise
  it for an update to be seen. An update is the app's own code (`*-code-*.br`, 9 MB); one of Electron, `resources/`, `start.ts` or
  `electron-builder.yml` is a whole package. `version` in `apps/desktop/package.json` is raised for a new 0.x alone.
- The releases page lists builds by their tags' days and names, not by when they were published: `.github/scripts/release-tag.sh` dates each tag so
  that the newest build is first.
- Release notes (the body, and the `ChangeLog.txt` asset the updater shows) come from
  `.github/scripts/release-notes.sh`: every commit since the last `TitanGCS-*` release (for the development
  build, what it has that the newest release doesn't). `bash .github/scripts/release-notes.sh dev` previews them.

## Tests

Vitest for unit and SITL tests (`vitest.config.ts`: projects `unit` and `sitl`), Playwright for the app.

```bash
corepack pnpm exec vitest run --project unit packages/core/test/state/update.test.ts   # one file
corepack pnpm exec vitest run --project sitl apps/desktop/test/terrain.sitl.test.ts     # against ArduPilot SITL
corepack pnpm --filter @tgcs/desktop test:e2e tests/plan.spec.ts                         # the app, one spec
TGCS_APP=<the packaged program> corepack pnpm --filter @tgcs/desktop exec playwright test tests/packaged.spec.ts
```

- Unit tests are in `packages/*/test` and `apps/desktop/test`; `*.sitl.test.ts` are SITL tests, which need an
  ArduPilot tree with SITL built (`TGCS_SITL_DIR`, see `packages/transports/test/sitl.ts`) and skip without one.
- App tests are in `apps/desktop/tests`. They start the built app with its own settings folder and no visible window;
  `?fake=1` in the query gives it a made-up vehicle (`packages/ui/src/stores/fake.ts`). Screenshots go to
  `apps/desktop/test-results/shots`.
- A test must not open a visible window, nor leave a process behind.
- **What gets a test.** Logic, and every bug that is fixed: a unit test. What a person does that matters (a connection, an
  arming, a mode, a write to the vehicle, a file read or written, a screen that opens): an app test, with `SMOKE` where it
  is one of the few that must never break. Where something sits, how large it is and what color it has: no test. They
  change every day, are seen in the app, and such tests are why the suite was once left to rot.
- **A change runs the specs of what it touched** (`corepack pnpm test:e2e tests/<file>`, a minute or two), and fixes or
  deletes the tests it breaks in the same commit. A test that fails is fixed, deleted, or marked `test.fixme` with the
  reason: none is left red. The whole suite takes close to an hour, and is for the night and for a release.

## Architecture (the big picture)

```
renderer (packages/ui)  ──MessagePort──  link host (apps/desktop/src/linkhost): links, vehicles, commands
        │  └────────────MessagePort──  services (apps/desktop/src/services): tiles, elevation, SITL, logs, firmware
        └──────────────MessagePort──  main (apps/desktop/src/main): windows, dialogs, settings, files, updates
```

```
apps/desktop/          Electron main, preload, link host and services processes, packaging, the app's tests
apps/web/              The app as a page in Chrome: workers, shims for Node's modules, its server (docs/adr/0015-browser.md)
apps/mobile/           The Android app: apps/web in Capacitor, with USB serial, UDP and TCP of its own (docs/adr/0016-android.md)
packages/core/         MAVLink codec, links and vehicles, state, params, missions, logs. No Electron, Node or DOM imports.
packages/transports/   Node transports: serial, TCP, UDP, WebSocket, BLE, WinUSB, file
packages/services/     Services: video, SITL, firmware, tile cache, elevation, HTTP server, updater
packages/outputs/      What the link host sends on: mirrors, NMEA, ADS-B, CoT, Follow Me, terrain, web server
packages/plugins/      What plugins run in, and what they may call (docs/plugins.md)
packages/ui/           React components, screens, design tokens
packages/i18n/         The app's texts in Spanish, French and German, by their English (src/strings.json)
tools/                 Code generators (MAVLink, parameter metadata), the list of texts without a translation
docs/                  adr (decisions), engineering.md, safety.md (what is sent to a vehicle), mobile.md, motion.md, plugins.md, themes.md, recon.md
```

- `packages/core` must run in Node, in a browser and in a web worker (lint enforces no `node:*`, `electron` or DOM
  imports). That is what lets the browser and the Android app run it.
- What needs TCP, UDP or a program of the computer is hidden in a browser: `inBrowser` in `packages/ui/src/stores/browser.ts`,
  `desktopOnly` on a window. A new `node:*` import in `packages/services`, `outputs` or `transports` needs a shim in
  `apps/web/src/shims`, or `web:build` fails.
- Every call between processes goes through `core/src/rpc`: a method map with a zod schema for each method's parameters
  (`core/src/api/*.ts`), `serve()` on one side and `createClient()` on the other. There is no generic channel.
- The mobile interface, which a phone has, and a tablet where it is chosen, has another frame, FLY and PLAN: `shell/touch`, `fly/touch`, `plan/TouchPlan.tsx`; which it is, is in `stores/form.ts`. The
  `Interface_Form` setting chooses it. A phone joined to a computer (docs/adr/0017-joined-devices.md) may call only what `core/src/share/access.ts` lists.
- Link, parsing, logging and file work run outside the renderer. The renderer receives state; it does not poll sockets.
- A link host feature is a `FeatureFactory` (`core/src/host/feature.ts`): it gets each link with `ctx.onLink`, its
  frames with `link.onFrame`, and sends with `link.send`, which refuses on read-only links and during playback.

`docs/engineering.md` has more.

## Conventions & gotchas

- **Never invent protocol behaviour, parameter names, message fields or file formats.** They come from ArduPilot's and MAVLink's
  documentation and source, edge cases, retries, timeouts, units and message order included; a comment says which where it isn't obvious.
- **Names stay.** Setting keys, file formats and the names of screens and features are what people's settings, files and habits
  are made of: renaming one is the maintainer's to decide.
- **Strict TypeScript.** No `any` without a comment saying why.
- **Strings.** The app speaks English, Spanish, French and German. A text is written in English where it is shown, and nothing has to
  ask for its translation: it is looked up as its element is made (`packages/ui/src/jsx/translate.ts`).
  **Translate before a commit:** every text that is new or was changed gets its line in `packages/i18n/src/strings.json`,
  `"English": ["Spanish", "French", "German"]`, or `null` where it stays English (flight modes, parameters, names).
  `corepack pnpm strings` lists those that have none. As short as the English, and in the words the file already has.
- **Colors and measures** are theme tokens (`packages/core/data/themes`, `docs/themes.md`): none is written into the interface, and no
  code asks which theme it is. A test holds both.
- **Icons** are drawn in `packages/ui/src/theme/icon-shapes.ts` on a 24 × 24 grid, stroked in the text's color. The app's own icon is
  `apps/desktop/resources/icon.svg`; `node apps/desktop/scripts/icon.ts` makes every picture of it, for each system, the README and Android.
- **Third-party libraries** are checked (current documentation, licence, maintenance) before they are adopted, and the
  choice is recorded in `docs/adr/`. Every dependency must be compatible with GPL v3.
- **No git commits, pushes or pull requests by agents.** Leave changes in the working tree; the maintainer commits.
  Nothing about AI goes into commits, files or comments.

## TitanGCS notes

### Rules that hold always

1. **No regressions.** What works keeps working. If something has to go, put it to the maintainer, with the options. Never drop it
   quietly.
2. **Done means proven**: by a unit test, a SITL test, or a named manual check with a recorded result. "Implemented" is not a status.
3. **Safety-relevant actions are explicit.** Arming, disarming, mode changes, motor tests, parameter writes, mission
   writes, firmware flashing and reboot are sent only from a deliberate user action, are never retried silently, and
   always report the vehicle's answer. `docs/safety.md` has each of them, and the test that holds it.
4. **The interface never blocks on the vehicle.**
5. **Licence.** TitanGCS is GPL v3 (`COPYING.txt`), and some of its code derives from other GPL v3 programs. Their credits, in the
   README and in the app's licenses window, stay.

### Working method

- Keep commits small, with a plain sentence for a subject.
- **Product identity and data folders.** The app is "TitanGCS", `com.titandynamics.titangcs`
  (`apps/desktop/electron-builder.yml`). Its settings folder is the Electron user data folder named after it (on macOS
  `~/Library/Application Support/TitanGCS`); its data folder (logs, parameters, tiles, SRTM) is
  `Documents/TitanGCS`. A test keeps the name it had until 0.4.0 out (`apps/desktop/test/name.test.ts`).

### History

TitanGCS began in December 2026 as a port of TitanPlanner, a fork of Mission Planner in C#, and has gone its own way since: that is
no longer what it is measured by, and nothing new is described by it. What is left of it:

- Setting keys with odd names (`FlightData_Layout`, `CHK_resetapmonconnect`, `norcreceiver`), and the formats of mission, parameter,
  fence, grid and joystick files. Other programs and people's files have them, so they stay.
- The names a Python script finds (`Script`, `cs`, `MAV`), for the scripts people have.
- Comments that say `TP` and a `.cs` file name where a behaviour came from.
