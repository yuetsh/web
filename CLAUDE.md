# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

WebPreview is a web-based tutorial/challenge platform where users view tutorials and submit HTML/CSS/JS code for challenges. It is a Bun workspaces monorepo: a Bun backend (`server/`, package `webpreview-server`) and a Vue 3 frontend (`client/`, package `webpreview-client`) share one root `package.json` and one `bun.lock`, deployed via Docker Compose with Caddy as reverse proxy.

The backend was rewritten from Django in 2026-10 to cut memory use (~25 MB vs. 1–2 GB); in 2026-11 the Django-shaped schema was replaced by its own (`users`, `tasks`, `submissions`, …). Production was migrated on 2026-11-26; the one-time converter (`src/migrate-django.ts`) lives in commit `d3203c6` — a database still in the old Django layout makes `openDb` throw, start that commit once to convert it. Password hashes are still `pbkdf2_sha256$iterations$salt$hash` (the format Django used), so old passwords keep working. The Django code is in git history.

## Architecture

- **`server/`** — Bun + **Hono** HTTP API, Bun's native WebSocket, **`bun:sqlite`** (single SQLite file, WAL). No Redis, no Postgres.
  - `src/index.ts` — `Bun.serve`: WebSocket upgrades go to `ws.ts`, everything else to the Hono app
  - `src/app.ts` — mounts routers under `/api/<prefix>`, CORS, auth middleware, error → `{ detail }` JSON (ninja-compatible; validation errors are 422)
  - `src/db.ts` — schema (`CREATE TABLE IF NOT EXISTS`), `PRAGMA user_version` check, `all/get/run/tx` helpers using `$name` params, `now()` (strictly increasing ISO timestamps), `uuid()` (validate + normalize) and `newId()`
  - `src/auth.ts` — pbkdf2 password hashing; JWT login, no cookies: `POST /account/login` returns a 15-min HS256 `access_token` (sent as `Authorization: Bearer`, signed with `JWT_SECRET`, random per process if unset) and a 14-day opaque `refresh_token` (only its sha256 is stored, in `refresh_tokens`; `POST /account/refresh` trades it for a new access token, logout / password change / deactivation delete it). An invalid or expired Bearer token is a 401 even on public endpoints so the client knows to refresh. `requireUser/requireAdmin/requireSuper` (401 / 403)
  - `src/routes/` — `account`, `tasks` (tutorial / challenge / creation), `files` (task assets + image upload), `submission`, `showcase` (mounted under `/submission/showcase`), `review` (mounted under `/submission/review`: teacher class × task wall — no `classname` means all classes —, students' peer works with `scope=class|all`), `prompt`, `game` (game section: hall, releases, ratings, reports, badges; `GET /admin/games` lists every game including drafts, and staff opening a never-published draft get the owner's workspace code with `draft_code: true`), `coins` (game-section coins: ledger, shop, teacher adjustments), `usage` (super only: AI spending summary and the DeepSeek balance via `GET /user/balance`)
  - Who can read a submission (`canView` in `routes/submission.ts`): staff, the owner, anyone if it's in the showcase, or any student who has submitted the same task (any class). Students' `GET /submission/` only lists their own. Peer works and the random-rating item are anonymous until the viewer rates them (`PUT /:id/score` returns the author). `flag` now only carries `present` (teacher's in-class presentation queue); the old four colors are no longer shown
  - `src/services/` — `score.ts` (rating weights super×0.5, admin×0.3, normal×0.2, then Bayesian smoothing with C=3 and zones), `gradebook.ts`, `llm.ts` (OpenAI-compatible streaming via fetch, one model (`LLM_MODEL`, DeepSeek by default); chat context is the last 20 messages with code kept only in the newest reply that has code. Chat replies are written as **做了什么 / 我替你定的 / 想一想** — the decisions the AI made for the student and one open question, to prompt the next round; a reply to a plain question has no code and the WebSocket sends `code: null`. For challenges the AI also gets the task brief (`challengeBrief`) as a checklist only (`BRIEF_RULES`): it builds just what the student asked for and asks about one missing requirement in “想一想”; creations get no brief. The “帮我写清楚” coach gets the task brief, recent prompts and the last AI explanation from `guidanceContext` in `services/prompt.ts`, and judges by what the student added beyond the brief, like the classifier), `classifier.ts` (Bloom-level L1–L6 prompt tagging, runs in background; the model sees the task brief and the previous prompt, temperature 0, prompts under 4 chars get no level), `cascade.ts` (shared delete rules: `hasRatingsOrAwards`, `deleteRound`, `deleteTask`; the dependent rows go via `ON DELETE CASCADE`), `gameBadges.ts` (automatic game badges), `coins.ts` (coin rules, daily cap, shop, `stylesOf` for the name decorations shown next to game authors / commenters), `usage.ts` (every LLM call's token usage goes into `llm_usage` with its purpose, user, task and a `peak` flag for DeepSeek's weekday peak hours; cost is computed at query time from the `LLM_PRICE_*` env prices (peak prices, in yuan; off-peak × `LLM_OFFPEAK_FACTOR`, default 0.5), so changing a price reprices history; a chat reply's row gets its `message_id`, and the prompt WebSocket sends each reply's `cost` in `complete` and `init` (the game's `GET /game/:display/replay` gives each round's `cost` too, to the owner and staff only); aborted streams send no usage and are not recorded; `own_key` marks calls paid with the user's own key and is left out of the teacher's totals), `userKeys.ts` (a user's own DeepSeek key, set from the top-right menu “我的 AI key” via `GET/PUT/DELETE /account/llm-key`: checked against `/user/balance` before saving, stored AES-256-GCM-encrypted in `user_llm_keys` with `USER_KEY_SECRET` (unset = feature off; changing it invalidates stored keys), never returned in full. `llm.ts` uses it for every call tagged with that user — chat, guidance, classify, game notes; a 401 / 402 on an own key is shown to the student as is, with no fallback to the school key), `pyround.ts` (`pyRound`/`pySum` reproduce Python's `round()` and `sum()` so scores match the old system bit-for-bit)
  - `src/ws.ts` — `/ws/prompt/<task_id>/?token=<access_token>` (code generation chat; the AI context and the page's chat include `conversation`, `edit` and `manual` messages) and `/ws/guidance/<task_id>/?token=...` (prompt coaching); one message per connection at a time (a message sent while the AI is still replying gets an error, payloads capped at 64 KB); on disconnect the pending user message is deleted and the LLM request aborted. Clients (`client/src/utils/socket.ts`) send `{type:"ping"}` every 20 s and treat 10 s without any reply as a drop (school networks silently cut idle connections); the server answers `pong` before any other handling, outside the game rate limit, and `dropSilent` (every 15 s) terminates game connections silent for 90 s so the room dissolves. `/ws/game/<task_id>/?token=...` is the game section's online play (`src/gameRooms.ts`): in-memory two-player rooms, the server only relays (4 KB / message, 20 messages/s); the preview's injected `online` object (`client/public/game/runtime.js`) talks to it through the page via postMessage
  - `scripts/` — one-off CLIs: `create-superuser.ts`, `award-game-badges.ts` (backfill the game section's automatic badges after thresholds change), `classify-prompts.ts`, `recalculate-scores.ts`, `prompt-stats.ts` (read-only before/after comparison of AI-chat behavior: rounds, levels, external-code share, “出问题了” / reflection usage), `estimate-past-usage.ts` (backfills `llm_usage` with `estimated = 1` rows for calls before tracking began, rebuilt from the chat history by `services/usageEstimate.ts`; reasoning tokens weren't stored, so they're output × `--reasoning-ratio`; re-runnable, real rows untouched)
  - Roles: `super`, `admin`, `normal`. Tutorials, challenges and creations share the `tasks` table (`task_type`; challenge-only `score` / `pass_score` / `author_id`, creation-only `owner_id` / `html` / `css` / `js`). Submission code lives in `submission_code`, not `submissions`

- **`client/`** — Vue 3 + TypeScript SPA built with **Vite**; Bun is the package manager and runtime (no Node/npm)
  - `vite.config.ts` — browser targets are Chrome ≥ 87 (lab machines run Chrome 105); `@vitejs/plugin-legacy` only injects usage-based core-js polyfills, no legacy chunks
  - UI framework: **Naive UI** (auto-imported via `unplugin-vue-components`)
  - `src/token.ts` — tokens in localStorage; refreshes the access token shortly before expiry (one request at a time) and builds WebSocket URLs
  - `src/api.ts` — Axios-based API client; adds the Bearer header, on 401 refreshes once and retries, otherwise clears login and goes home; 403 alerts and goes home
  - `src/router.ts` — Vue Router; `meta.auth` needs login, `meta.role` (`staff` = admin+super, `super`) is checked in the guard after `store/session.loadUser()`, `meta.bare` pages render without the top bar
  - `src/theme.ts` — the only place colors are defined: one palette (light + dark values) becomes both `--wp-*` CSS variables and Naive UI `themeOverrides`; use `var(--wp-...)` in styles, never hard-coded colors (iframes stay white: they show students' pages). No `color-mix()` (Chrome 105). `store/theme.ts` holds the mode (auto / light / dark, toggled in the top bar) and sets `data-theme` on `<html>`; `styles/dark-content.css` is generated from the GitHub dark markdown and highlight.js styles (selectors prefixed with `:root[data-theme="dark"]`); CodeMirror uses One Dark highlighting in dark mode
  - Previews run in `sandbox` iframes without `allow-same-origin` (`utils/previewDocument.ts`), so they are opaque-origin and the browser HTTP cache never applies to what they load: anything every preview needs is inlined, not linked — normalize (`styles/normalize.min.css?raw`) and, for games, Phaser / ZzFX / `assets.js` / `runtime.js`, fetched once by the page in `utils/gameRuntime.ts` (`loadGameRuntime()` before building a game preview; bump `GAME_RUNTIME_VERSION` when `public/game` changes)
  - `src/icons.ts` — `<Icon icon="lucide:name" />` renders bundled `lucide-vue-next` icons (works offline); register new names in its map. Fonts are bundled too (`@fontsource/jetbrains-mono`)
  - `components/workbench/Workbench.vue` — shared challenge / creation page: left = brief + AI chat (`PromptPanel`), right = preview / code (`CodeTabs`) + `VersionBar`. Every assistant message with code is a version; hand edits and pasted external-AI code are saved as versions via `POST /prompt/versions` (`source` `edit` / `manual`, stored as a user+assistant pair). Challenges are submitted only when the student clicks “交这一版” (`POST /submission/` with `message_id`), never automatically; `SubmitModal` first asks an optional one-line reflection (最满意的改动和理由), stored in `submission_reflection` (`ON DELETE CASCADE`, returned by `GET /submission/:id` only to staff and the author, shown as “学生说” in `ReviewPanel`). In `PromptPanel`, “出问题了” is a three-field form (做了什么 / 想看到什么 / 实际看到了什么) joined into one prompt; a short vague complaint (“还是不行”) gets a one-time hint offering it. Pasted external-AI prompts need at least 8 characters Editor code is per task (`composables/useTaskCode.ts`, localStorage `web-code:<user>:<task>`); the tutorial page edits the shared `store/editors.ts` refs but `Workspace.vue` saves them under the same per-task key and `TutorialContent` restores them (example code only the first time)
  - `pages/ChallengeHome.vue` — challenge list page; `pages/TaskEditor.vue` (prop `kind`) is the single tutorial / challenge authoring page
  - `pages/Review.vue` (“批改”, default teaching page) + `components/review/ReviewPanel.vue` (also opened from the gradebook) — opens as a large preview (wall hidden, Esc returns; “小面板” switches to a side panel, remembered); keys: J/K previous/next student (by key position), 1–5 rate, P present; “全部班级” groups the wall by class; `components/review/PeersDrawer.vue` is the students' “同学作品” (本班 / 全部班级)
  - `components/layout/AppShell.vue` — top bar for every page; `pages/Dashboard.vue` is the teaching sidebar (“教学”) under `/dashboard`
  - `src/store/` — Reactive state (plain Vue refs, not Vuex/Pinia); `prompt.ts` / `guidance.ts` own the WebSockets
  - `src/pages/`, `src/components/` — user management uses `components/dashboard/UserFormModal.vue` (there is no Django Admin anymore)

- **`Caddyfile`** — serves SPA from `build/` and `/media`, proxies `/api*` and `/ws*` to the backend. `/assets/*` (hashed) and `/game/vendor/*` (versioned file names) are `immutable` for a year and 404 instead of falling back to `index.html`; everything else is `no-cache`. `school/Caddyfile` does the same
- **`docker-compose.yaml`** — `webpreview-web` (Caddy) and `webpreview-api` (Bun); the API reads the repo-root `.env` via `env_file` (`server/.env` is only for local dev). The one-time Postgres → SQLite migration (script, `webpreview-db` service, `docs/migrate-to-bun.md`) was removed after commit `cdeb7c1`; restore it from there if another server still needs the cutover
- **`.gitea/workflows/deploy.yml`** — on push to `main` (origin = git.xuyue.cc), run by the gitea-runner on the dev machine (label `webpreview-deploy`): build the client twice, rsync to the server's `build/` then `git pull && docker compose up -d --build` there; then the school box (`school/`: frontend-only Caddy that proxies `/api`, `/ws` back to the server, see `school/README.md`)

## Development Commands

From the repo root (each script runs inside its workspace, via `bun run --filter`):
```bash
bun install              # installs both workspaces into the single root bun.lock
bun run dev              # backend (bun --watch, :8000) + frontend (Vite, :3000) together
bun run build            # client production build (build:staging for the school server)
bun run test             # server tests
bun run typecheck        # server (tsc 7) + client (vue-tsc) typecheck
bun run fmt              # format the client
```
Add a dependency from inside its workspace (`cd client && bun add x`); the lockfile is still the root one.

### Server (from `server/`)
```bash
bun run dev              # dev server on :8000 with auto-reload
bun test                 # API + unit tests (in-memory SQLite, LLM disabled)
bun run typecheck
bun scripts/create-superuser.ts <username> <password>
bun scripts/classify-prompts.ts [--task-id N] [--force] [--dry-run]
bun scripts/recalculate-scores.ts [--dry-run]
bun scripts/award-game-badges.ts [--dry-run]
bun scripts/prompt-stats.ts <split-date> [--from date] [--to date]   # dates in Beijing time
bun scripts/estimate-past-usage.ts [--reasoning-ratio 2] [--before ISO-time] [--dry-run]
```
Config comes from `server/.env` (see `server/.env.example`); dev DB is `server/data/db.sqlite3`, uploads go to the repo-root `media/`.

### Client (from `client/`)
```bash
bun run dev          # Dev server (Vite, run on the Bun runtime) on :3000
bun run build        # Production build (bun run build:staging for the school server)
bun run typecheck    # vue-tsc; the client pins TypeScript 5.9 because vue-tsc can't run on TS 7 (the server uses TS 7)
bun fmt              # Format with Bun's built-in formatter (config in bunfig.toml)
```
Frontend env vars used at build time: `PUBLIC_BASE_URL`, `PUBLIC_WS_URL`, `PUBLIC_WEB_URL` (dev proxy target for `/media` and `/ws`).

### Docker (from project root)
`server/Dockerfile` builds with the repo root as context (so it can use the root `bun.lock`) and installs only the server workspace; `.dockerignore` is an allowlist, so new top-level server files must be added there.
```bash
docker compose up -d --build
docker compose run --rm webpreview-api bun scripts/create-superuser.ts <username> <password>
```
Back up production by copying `sqlite/` (or `sqlite3 sqlite/db.sqlite3 ".backup backup.sqlite3"`).

## Key Technical Details

- **Schema changes**: there is no migration framework. Edit the DDL in `src/db.ts` for new tables; for altering existing tables bump `SCHEMA_VERSION` and add a step in `openDb` guarded by `PRAGMA user_version`
- **SQL style**: raw SQL with named params (`$id`), `strict: true` so params are passed without the `$` prefix (`{ id }`). Wrap multi-statement writes in `tx()`
- **Foreign keys**: `PRAGMA foreign_keys = ON` and every child FK has `ON DELETE CASCADE` (`tasks.author_id` and `llm_usage.user_id` / `task_id` / `message_id`: `SET NULL`), so deleting a task / submission is one `DELETE`. Every FK column needs an index, or the cascade scans the child table
- **Queries block the whole server**: `bun:sqlite` is synchronous in a single process, so a slow query stalls every HTTP request and WebSocket. Request-path queries must take milliseconds; batch work goes in `scripts/`. `openDb` sets a 32 MB page cache and 256 MB `mmap_size` (the 2 MB default made queries on a production-sized DB 3–8× slower). Never `await` inside `tx()` (it would commit early). Code with no `await` runs atomically, so read-check-write needs no locking; races only happen across an `await`
- **Wide rows**: SQLite keeps text inline in the row (no TOAST), so big columns go last in a table and code lives in its own table (`submission_code`) — `submissions` stays small enough to scan. SQLite computes all output columns of every matching row before `ORDER BY ... LIMIT`, so list endpoints page on the small table first (select `rowid`s with `ORDER BY ... LIMIT`), then join the code for just that page (see `GET /submission`, `random-for-rating`, `review.ts`)
- **Indexes**: SQLite uses one index per table for AND conditions (no BitmapAnd), so multi-column filters need a composite index (equality columns first, then range/sort). The planner only has stats via `PRAGMA optimize` (run on open and hourly), and may drive a join from the wrong table — check new queries with `EXPLAIN QUERY PLAN` on realistic data (tens of thousands of submissions); a unary `+` (`t.id = +s.task_id`) stops a column's index from being used. Compare `rowid` rather than `id` when a subquery should stay on an index. `CREATE INDEX IF NOT EXISTS` matches by name only, so a changed index needs a new name (drop the old one in a `user_version` step)
- **Types**: booleans are `0/1`; timestamps are ISO strings (`2026-11-26T03:00:00.000Z`, UTC) compared as strings, so only write values from `now()` / `toISOString()` (never `CURRENT_TIMESTAMP` / `datetime('now')`); text sorts by code point; `ORDER BY ... ASC` puts NULLs first, so add `NULLS LAST` where it matters; no `ILIKE` / `DISTINCT ON`
- **API**: errors are `{ detail }` (validation errors 422 with `[{ loc, msg, type }]`), paginated endpoints take `page` / `page_size` (default 10, max 100) and return `{ items, count }`. The client calls URLs without a trailing slash; the server also accepts one (`strict: false`)
- **Task `display` field**: integer used as URL slug for tutorials/challenges/creations (unique per task type), not the DB `id`
- **Submission / conversation IDs**: standard UUID strings (`crypto.randomUUID()`), the same in the DB and the API
- Language/locale is Chinese; timestamps are stored in UTC and returned as ISO strings ending in `Z`
- Client build output is served by Caddy from `build/` in production
