# Soupz CLI

Soupz CLI runs a local daemon that connects a browser to AI coding CLIs already installed on your computer. It can pair a phone or another browser, expose an authenticated workspace and terminal, invoke supported agent CLIs, and coordinate parallel agent work. Soupz CLI is an orchestration and transport layer; it is not an AI model.

## Install

```bash
npm install -g soupz-cli
soupz-cli
```

Or run it once without installing: `npx soupz-cli`. This is pre-1.0 software, so commands and options can still change.

**Coming from `@shubh_prajapati99/soupz`?** That package has known security holes and gets no more updates. Remove it with `npm uninstall -g @shubh_prajapati99/soupz`, then install `soupz-cli`.

## How it works

1. `soupz-cli` starts an Express and WebSocket daemon on your computer.
2. The daemon opens its bundled dashboard. The hosted [Soupz site](https://soupz.vercel.app) provides setup instructions and docs.
3. An authenticated browser can work with files, git, terminals, and orders inside the daemon's allowed roots.
4. Agent requests are passed to an installed provider CLI. Fleet mode can run several local CLI processes and synthesize their results.

The main pieces are:

- `bin/soupz.js` — executable, daemon startup, pairing display, and the interactive REPL.
- `packages/remote-server/` — authenticated HTTP/WebSocket server, terminal, workspace, and pairing routes.
- `src/agents/` and `defaults/agents/` — provider adapters and specialist definitions.
- `src/session/` — REPL commands, orchestration, fleet state, and the local Meter.
- `packages/dashboard/` — browser interface bundled into the CLI and built separately for the website.

## Requirements

- Node.js 22.12 or newer and npm.
- At least one supported CLI if you want Soupz to run agent prompts.

Provider support reflects the definitions that ship today:

| Provider lane | Detection / command | Notes |
| --- | --- | --- |
| Claude Code | `claude` | Runs in non-interactive print mode. |
| Codex CLI | `codex` | Runs `codex exec`; the current adapter enables unattended execution. |
| Gemini CLI | `gemini` | Uses streaming JSON output; the current adapter enables unattended execution. |
| GitHub Copilot CLI | standalone `copilot` | Requires the corresponding installed and authenticated CLI. |
| Kiro CLI | `kiro-cli` | Runs `kiro-cli chat`. Availability depends on that binary being installed. |

Specialists such as `architect`, `dev`, and `researcher` are prompt wrappers. They still need one of the available provider lanes above. Ollama is not currently a supported lane.

## First run

Run `npx soupz-cli` **inside the project folder**. The daemon serves the dashboard, API and WebSocket at the same address. No Supabase account or separate web server is needed.

| Device | Command | How to connect |
| --- | --- | --- |
| Laptop | `npx soupz-cli` | Open the printed address, normally `http://localhost:7533`. Local access signs you in automatically. |
| Phone on trusted Wi-Fi | `npx soupz-cli --lan` | Scan the terminal QR. It opens the laptop’s LAN address over unencrypted HTTP. |
| Phone on another network | `npx soupz-cli --cloud` | Scan the QR for the HTTPS tunnel. Keep the CLI and tunnel running. |

Use `--port 8000` to change the port or `--no-open` to skip browser launch. Phone links contain a single-use, nine-character code valid for five minutes. To pair manually, open the printed phone address at `/code` and enter the latest code. Reloading the dashboard reuses the session until expiry or daemon restart. Keep links and codes private.

The launch folder supplies files, git, terminals and agent runs. Starting in your home folder skips recursive indexing and watching. Select a project folder or restart from it. A folder without Git works too.

## Daily commands

At the shell:

| Command | Purpose |
| --- | --- |
| `soupz-cli` | Start the local daemon and REPL. |
| `soupz-cli agents` | Show shipped provider and specialist definitions and local availability. |
| `soupz-cli ask "prompt"` | Send one prompt through the default available lane. |
| `soupz-cli --port 8000` | Start on a different local port. |
| `soupz-cli --no-open` | Start without opening a browser. |
| `soupz-cli --no-motion` | Use deterministic, non-animated terminal output. |

Inside the REPL:

| Command | Purpose |
| --- | --- |
| `/help` | List available REPL commands. |
| `/kitchen` | Show provider lanes and whether each local binary is available. |
| `/agents` | List specialist prompt wrappers. |
| `/station <id>` | Select a provider lane. |
| `/fleet "prompt"` | Start a parallel fleet run. |
| `/fleet view` | Show all fleet agents, state counts, failures, and age. |
| `/fleet runs` | List recorded fleet runs. |
| `/fleet result <run-id>` | Show a run's synthesized result. |
| `/meter` | Show locally observed session and process usage. |
| `/exit` | Save local state and stop the session. |

## Configuration

Prefer environment variables for configuration. Do not put credentials in tracked files.

| Variable / flag | Default | Effect |
| --- | --- | --- |
| `SOUPZ_REMOTE_PORT` / `--port` | `7533` | Daemon port. The CLI flag takes precedence. |
| `SOUPZ_ROUTER` | `local` | Optional semantic routing via `copilot` or `api`. For API routing set `SOUPZ_API_PROVIDER`, `SOUPZ_API_MODEL` and the matching API key. Incomplete configuration falls back to local rules. |
| `SOUPZ_BIND_HOST` | `127.0.0.1` | Bind address. Setting `0.0.0.0` explicitly exposes the daemon to the network. |
| `SOUPZ_APP_URL` | daemon address | Override with a separately hosted dashboard. Its exact origin is trusted. Its CSP and transport must allow access to the daemon. |
| `SOUPZ_ALLOWED_ORIGINS` | built-in local and app origins | Comma-separated additional allowed browser origins. |
| `SOUPZ_ALLOWED_ROOTS` | home and launch folder | Colon-separated base paths that may be selected as workspace roots. |
| `SOUPZ_REDUCE_MOTION=1` / `--no-motion` | off | Disable terminal animation. CI, redirected output, `NO_COLOR`, and `TERM=dumb` also disable it. |
| `SOUPZ_SHOW_CODE_TIMER=1` | off | Show the pairing-code countdown in a capable TTY. |
| `SOUPZ_SUPABASE_URL`, `SOUPZ_SUPABASE_KEY` | unset | Configure the optional Supabase-backed remote path. Values are credentials/configuration and must stay out of git. |

Runtime data is written under `~/.soupz-cli/`. Older `~/.soupz-agents/` data is copied forward without deleting or overwriting the legacy source.

## Privacy and security boundaries

- The daemon binds to loopback by default. Use `--lan` only on a network you trust.
- Tunnel traffic always needs a pairing code or token. `--cloud` and `/tunnel` use a separate port that is never treated as local. If you run your own tunnel (ngrok, cloudflared, Tailscale Funnel), point it at the `tunnelPort` shown by `curl http://localhost:7533/api/system/pairing-config`, not at the main port: a proxy that hides its forwarding headers there would look like local use.
- Direct browser-to-daemon sessions keep transport on the selected local network path. Remote relay sessions can write commands and responses, including prompt or file text, to the configured Supabase tables in transit. That relay is not end-to-end encrypted.
- Every invoked provider CLI sends prompts and context according to that provider's behavior and terms. Soupz cannot make an external provider local.
- Pairing codes are short-lived credentials. Treat the code and resulting session token as secrets.
- Origin checks, pairing tokens, loopback defaults, and real-path containment protect the daemon boundary. They do not make a deliberately exposed daemon safe on an untrusted network.
- Provider adapters currently use unattended / permission-bypass flags where supported. An invoked agent can act with the permissions of your operating-system user.
- Session archives under `.soupz/output/` may contain raw prompts, stdout, plans, and events. They stay out of the npm package, but you should still treat local archives as sensitive.
- Meter is local observation, not billing. It records session inputs, process starts, terminal outcomes, and elapsed process time only when those events are available. Repeated terminal events are ignored. Provider token and cost lines remain unavailable unless explicit provider telemetry is supplied; Soupz never estimates them from text length.

## Agent, fleet, and Meter views

Run `soupz-cli agents` before the first session to confirm definitions load and to see which provider binaries are available. A definition can load correctly while its provider is unavailable; installing and authenticating that provider CLI is a separate step.

`/fleet view` starts with counts for needs-input, running, completed, failed, and unknown agents. Agents that need input are listed first, failures stay truncated on the same row, and age is right-aligned for scanning. The view reports unknown state or age when the runtime did not provide one rather than inventing a value.

`/meter` is intentionally conservative. It does not convert characters to tokens, infer prices, or count duplicate process close/error notifications.

## Development

```bash
git clone https://github.com/Soham-Prajapati/soupz-cli.git
cd soupz-cli
npm install
npm run build:dashboard
npm run dev
```

Run `npm run build:dashboard` after dashboard changes. The `prepack` hook runs it automatically for `npm pack` and publishing. Only the built dashboard in `packages/dashboard/build/` ships. End users do not run Vite. The first neural read-aloud request loads Kokoro in a sandboxed frame from esm.sh and downloads model data from Hugging Face. Browser speech is the fallback.

From a checkout, use `node bin/soupz.js` in place of `soupz-cli`.

## Verification matrix

| Check | Command | What it covers |
| --- | --- | --- |
| Unit/integration suite | `npm test` | Agent loading, lifecycle, Meter/fleet rendering, daemon, pairing, filesystem, git, and dashboard behavior. |
| CLI smoke | `npm run smoke:cli` | Help/version naming, isolated-home migration, and fresh-home agent loading. |
| Pairing smoke | `npm run smoke:pairing` | Local pair, validate, WebSocket auth, order creation, and cleanup. Uses a local test port. |
| Package preview | `npm pack --dry-run --ignore-scripts` | Intended tarball contents without publishing. |
| Whitespace check | `git diff --check` | Patch formatting. |

For a release candidate, also pack the tarball and install that tarball into a temporary project with a clean temporary `HOME`; then run its `soupz-cli --version`, `--help`, and `agents` commands. This verifies the artifact rather than relying on the source checkout.

## Troubleshooting

**No provider lanes are available**

Run `soupz-cli agents`, install one supported CLI from its provider, authenticate it using the provider's instructions, and retry. Loading a specialist definition does not install a provider.

**The terminal cannot start**

The terminal uses the optional native module `node-pty`. On macOS, Soupz repairs the execute bits on its spawn helper when npm skips install scripts. On Linux, version 1.1.0 ships without Linux prebuilds. Install Python 3, make and a C++ compiler, then rebuild `node-pty` in the Soupz installation with its build scripts enabled. Restart Soupz. Chat and editing work without this module.

**The browser cannot connect**

Use the address printed by the running CLI. On a phone scan a fresh QR and check that the network allows access to the laptop. If you changed the port, use the same port throughout the connection. Keep loopback binding unless LAN access is intentional.

**Port 7533 is already in use**

Stop the old daemon or run `soupz-cli --port 8000`. The CLI can attach its REPL while an existing daemon owns the configured port.

**Motion or ANSI output is undesirable**

Use `--no-motion` or set `SOUPZ_REDUCE_MOTION=1`. Redirected output and CI are static automatically.

**A fleet agent shows needs input**

Use `/fleet view` to find it, then `/fleet peek <worker-id>` to inspect captured output. Provider CLIs can still request authentication, approval, or interactive input even when an unattended adapter is configured.

**Fresh-home agents are missing**

Run `npm run smoke:cli`. It creates an isolated home, seeds the packaged definitions, and fails if they cannot be loaded. Do not repair this by copying credentials or private agent files into the repository.

## License

MIT
