# Soupz CLI distribution

The npm package and executable are both `soupz-cli`. The source is at [Soham-Prajapati/soupz-cli](https://github.com/Soham-Prajapati/soupz-cli). See [the release checklist](NPM_PUBLISH.md) for publishing.

Run `npx soupz-cli` for the published version. The bundled dashboard and phone connection changes in this checkout require a source build until the next release. Keep the landing page install action behind `VITE_PUBLIC_RELEASE`.

## Run from a checkout

Use Node.js 22.12 or newer, npm and an interactive terminal. From the checkout root run

```bash
npm ci --ignore-scripts
npm run build:dashboard
npm run dev -- --no-open
```

The daemon serves the dashboard at http://localhost:7533. The current folder becomes the workspace. Add `--lan` for trusted Wi-Fi or `--cloud` for a tunnel. Keep the printed pairing link and code private.

At the REPL prompt, `/recipe list` lists the built-in recipes and `/exit` saves
local state and stops the process cleanly. Both commands are TTY-interactive
only. Piped or redirected stdin does not execute them and can leave the daemon
running, so do not use a pipe or redirected file to automate shutdown.

### Startup side effects

Even a local source run changes user-level state:

- Creates or updates `~/.soupz-cli/` for agents, authentication state,
  context, memory, analytics, command history, and related local data.
- Creates or updates `~/.soupz/custom/` when bundled persona exports are
  available for import.
- May copy legacy data from `~/.soupz-agents/` into `~/.soupz-cli/`. The
  migration copies missing data; it does not delete the legacy directory.
- Starts a daemon bound to the local loopback interface, normally port 7533.
- Prints a short-lived pairing credential when started with `--lan` or `--cloud`.

Supabase is optional. If it is not configured, Supabase connection or network
warnings during startup are harmless for local-only use and do **not** mean
the daemon failed to start. Confirm success from the online localhost status
and the REPL prompt.

### Port 7533 troubleshooting

If startup prints `Web daemon is already running in the background (port
7533)`, another Soupz CLI process already owns the default port. The new REPL
may still appear, but it does not own that existing listener. Return to the
real terminal that started the original daemon and enter `/exit`; a clean exit
saves local state and releases the port. If that terminal is no longer
available, identify the owning process before taking any further action rather
than repeatedly starting more CLI instances.

For optional native terminal support, see [terminal troubleshooting](../README.md#troubleshooting).

## Environment variables

Local startup and direct phone pairing need no API keys. Sign in to a supported CLI on the computer running Soupz (`claude`, `codex`, `gemini`, `copilot` or `kiro-cli`).

For optional API routing, choose the key matching the configured provider.
- `ANTHROPIC_API_KEY`
- `OPENAI_API_KEY`
- `GROQ_API_KEY`
- `OPENROUTER_API_KEY`
- `GEMINI_API_KEY`

Optional provider/routing behavior:
- `SOUPZ_API_PROVIDER` and `SOUPZ_API_MODEL` for API routing
- `SOUPZ_ROUTER` (local by default, or copilot or api)

Optional Supabase relay settings
- `SOUPZ_SUPABASE_URL`
- `SOUPZ_SUPABASE_KEY`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SOUPZ_SUPABASE_ORDERS_TABLE`

Optional server/runtime tuning:
- `SOUPZ_REMOTE_PORT`

Copy `.env.example` to `.env` and fill in only what you need for the lane
you're using; `.env` is gitignored and must stay that way.
