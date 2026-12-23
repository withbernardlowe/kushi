## Project overview

Start with `docs/overview.md` (goal, principles, roadmap, M1 scope), then `GLOSSARY.md` and `docs/adr/`.

## Language

- Talk to the user in Traditional Chinese: replies, explanations, questions, summaries, and the recap in the next-step box. This holds even when the request, a skill, an issue, or a tool's output is in English. Keep identifiers, commands, and file names as they are.

- Docs (`docs/`, `GLOSSARY.md`, ADRs) are written in Traditional Chinese; give the English term the first time a domain term appears.
- Code, comments, and commit messages are in English.
- PR titles and descriptions are in Traditional Chinese; keep identifiers, commands, and file names as they are.

## Checks

`pnpm check` is the one check command: type check, format check, lint, all tests (Node and browser). It must pass before you push or open a PR, and CI runs it too. Its error messages say how to fix each problem; follow them.

`pnpm check:fast` is the same minus the browser tests, and minus the server's tests unless the branch changes something they load (`apps/server`, `packages/core`, shared config; see `scripts/server-tests.ts`). Without the server's tests it is meant to stay within about fifteen seconds. Run it yourself when you finish a change, before you report it done or commit. Fix what your change broke; if you cannot make it pass, say plainly in your report which step fails and why. If a failure is not caused by your change, do not fix it; mention it in your report. When it is a test in a full `pnpm check` that looks unrelated, spend no more than a couple of minutes on it: run `pnpm flaky:observe --note "<why it looks unrelated, any clue you saw>" "<part of the test name>"` before running the tests again, link the issue it prints in your report, and go back to your work.

First-time setup: `pnpm install`, then `pnpm exec playwright install chromium` for the browser tests (CI also runs them in Firefox; see `docs/agents/testing.md` to run that locally). If `pnpm` is not on PATH, run `corepack enable pnpm` (it installs the version `packageManager` pins); when Node's own folder is not on PATH (fnm on Windows), add `--install-directory` with a folder that is. On Windows on ARM the browser tests run in the installed Edge, because Playwright's Chromium for Windows is x64 only (see `vitest.config.ts`).

After each Edit/Write, a PostToolUse hook formats the file with oxfmt and lints it; fix any lint errors it reports right away. `pnpm format` formats the whole repo.

## Working rules

- Features and bug fixes start with a failing test (TDD).
- Failures are either expected errors, carried in the return type, or defects, raised with `panic`.
- The repo is a pnpm workspace: `packages/core` (`@kushi/core`: `lib`, `core`, `editor/core`, `sync`; no DOM), `apps/web` (the app: `editor/view`, `adapters`, `app`, static files, Vite config), `apps/server`, `apps/cli`. A package imports only what its `package.json` lists; the server and the CLI never depend on React or `editor/view`. See `docs/agents/coding-standards.md` (套件).
- Each package's `src/` is layered and imports only point down: `lib` → `core` → `editor/core` → `sync` → `editor/view` → `adapters` → `app`.
- A standalone issue is one branch and one PR; a spec is one PR for the whole spec (next bullet). Keep PRs small; when one grows, say why in its description. The owner merges PRs.
- A feature bigger than one small PR becomes a spec: one issue for the whole feature, its pieces as sub-issue tickets. The tickets merge into one integration branch, and that branch is the spec's one PR. The owner writes them with the `to-spec` and `to-tickets` skills; when a discussion ends in such a feature, propose a spec instead of a single issue.

## Which doc to read when

- Before writing or changing code → `docs/agents/coding-standards.md`
- A function can fail, or you wrap an external API → `docs/agents/errors.md`
- Writing tests → `docs/agents/testing.md`
- A test fails only sometimes, or only in CI → `docs/agents/testing.md` (測試偶爾失敗): CI retries and records it on a `flaky` issue; one you meet locally while working on something else goes there with `pnpm flaky:observe`, without digging; when fixing it is your task, 15 minutes to reproduce it, then add diagnostics; after two rounds pointing at the test environment, test it another way
- Before handing a human something to check (how it looks or behaves) → screenshot and drive it yourself first, see `docs/agents/testing.md` (交給人之前先自己驗證)
- Opening a PR that changes how the UI looks → attach screenshots with `gh pr create --attach`, see `docs/agents/testing.md` (PR 附截圖)
- Building UI or writing styles (colours, fonts, spacing, layout) → `docs/design-system.md`
- Adding or changing a keyboard shortcut → `docs/keyboard-shortcuts.md`
- Touching the editor's input handling, or fixing a Chinese IME bug → `docs/agents/editor-input.md`
- Changing the sync protocol (ServerVault ops, events) → `docs/agents/sync-protocol.md`
- The user reports a problem in the deployed app (failed or slow sync, a broken screen) or pastes a problem number, or you add a diagnostic event → `docs/agents/diagnostics.md` (`pnpm diagnostics` looks it up)
- Running the `implement-spec` skill → `docs/agents/implement-spec.md`
- Before writing HTML, CSS, or using browser APIs → consult the `modern-web-guidance` skill

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues (yurenju/kushi) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
