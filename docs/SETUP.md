# Soupz Setup Guide

Get Soupz running on your machine and connected to the web dashboard.

## Prerequisites

- Node.js 22.12+
- npm
- For chat, install one supported tool and sign in on the computer running Soupz.
  - Claude Code uses `claude auth login`.
  - Codex uses `codex login`.
  - Gemini uses `gemini` to choose an authentication method.
  - GitHub Copilot uses the standalone `@github/copilot` CLI and `copilot login`.
  - Kiro uses `kiro-cli login`.
- Optional Supabase project for a separately hosted dashboard

## 1. Start in your project folder

Run `npx soupz-cli` and open the printed localhost address. For phone access scan the terminal QR from `npx soupz-cli --lan` on trusted Wi-Fi (unencrypted) or `npx soupz-cli --cloud` from anywhere. No separate dashboard server or Supabase configuration is needed.

For development in this checkout run `npm run build:dashboard` before `node bin/soupz.js`. The optional Vite development stack is available via `SOUPZ_ENABLE_FREE_TUNNELS=0 npm run dev:web`.

### Individual processes

```bash
# Terminal 1: Daemon with bundled dashboard
npx soupz-cli

# Terminal 2: Web app dev server
cd packages/dashboard && npm run dev
```

## 2. Optional Supabase configuration for separate hosting

### Create OAuth credentials

#### Google OAuth

1. Go to [Supabase Dashboard](https://supabase.com/dashboard) > select your project
2. Navigate to **Authentication** > **Providers** > **Google**
3. Toggle **Enabled**
4. Go to [Google Cloud Console](https://console.cloud.google.com)
5. Navigate to **APIs & Services** > **Credentials**
6. Click **+ Create Credentials** > **OAuth 2.0 Client ID**
7. Application type: **Web application**
8. Add **Authorized JavaScript origins**:
   - `https://soupz.vercel.app`
   - `http://localhost:7534`
9. Add **Authorized redirect URIs**:
   - `https://<your-supabase-project>.supabase.co/auth/v1/callback`
10. Copy **Client ID** and **Client Secret**
11. Paste both into Supabase Google provider settings
12. Click **Save**

#### GitHub OAuth

1. Go to [GitHub Developer Settings](https://github.com/settings/developers) > **OAuth Apps** > **New OAuth App**
2. Fill in:
   - **Application name**: `Soupz`
   - **Homepage URL**: `https://soupz.vercel.app`
   - **Authorization callback URL**: `https://<your-supabase-project>.supabase.co/auth/v1/callback`
3. Click **Register application**
4. Copy **Client ID**
5. Click **Generate a new client secret** and copy it
6. Go to Supabase Dashboard > **Authentication** > **Providers** > **GitHub**
7. Toggle **Enabled**, paste Client ID and Secret
8. Click **Save**

### Initialize database tables

Run this SQL in your Supabase SQL Editor:

```sql
-- ─── Commands (web → daemon) ──────────────────────────────────────────────────
create table if not exists soupz_commands (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users(id) on delete cascade,
    type        text not null,
    payload     jsonb default '{}',
    status      text not null default 'pending',
    created_at  timestamptz default now()
);

-- ─── Responses (daemon → web) ─────────────────────────────────────────────────
create table if not exists soupz_responses (
    id          uuid primary key default gen_random_uuid(),
    command_id  uuid references soupz_commands(id) on delete cascade,
    user_id     uuid not null references auth.users(id) on delete cascade,
    type        text not null,
    result      jsonb default '{}',
    status      text not null default 'success',
    created_at  timestamptz default now()
);

-- ─── Pairing (anonymous link) ────────────────────────────────────────────────
create table if not exists soupz_pairing (
    code        text primary key,
    token       text not null,
    hostname    text,
    lan_ips     jsonb default '[]',
    public_ip   text,
    port        integer default 7533,
    created_at  timestamptz default now(),
    expires_at  timestamptz not null
);

-- ─── Row Level Security ───────────────────────────────────────────────────────
alter table soupz_commands  enable row level security;
alter table soupz_responses enable row level security;
alter table soupz_pairing   enable row level security;

create policy "commands: user owns rows" on soupz_commands
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "responses: user owns rows" on soupz_responses
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create policy "pairing: public read" on soupz_pairing
    for select using (true);

-- ─── Realtime ─────────────────────────────────────────────────────────────────
alter publication supabase_realtime add table soupz_commands;
alter publication supabase_realtime add table soupz_responses;
alter publication supabase_realtime add table soupz_pairing;
```

## 3. Environment Variables

Create a `.env` file in the project root:

```env
# Supabase
VITE_SUPABASE_URL=https://<your-project>.supabase.co
VITE_SUPABASE_ANON_KEY=<your-anon-key>

# Daemon port (optional, defaults to 7533)
SOUPZ_REMOTE_PORT=7533

# Optional: free tunnel startup (default is 1)
SOUPZ_ENABLE_FREE_TUNNELS=1

# Optional: tunnel provider selection
# auto (default), cloudflare, or tailscale
SOUPZ_TUNNEL_PROVIDER=auto

# Optional: Tailscale Funnel URLs when provider=tailscale
SOUPZ_TAILSCALE_DAEMON_URL=https://<your-daemon-funnel>.ts.net
SOUPZ_TAILSCALE_WEB_URL=https://<your-dashboard>.ts.net

# Optional: deep orchestration reliability defaults (recommended)
SOUPZ_DEEP_WORKER_SAFE_MAX=8
SOUPZ_DEEP_WORKER_TIMEOUT_MS=180000
SOUPZ_DEEP_INPUT_TIMEOUT_MS=90000
SOUPZ_DEEP_NESTED_DEFAULT=false

# Advanced only: allow high fanout up to SOUPZ_DEEP_WORKER_MAX
# SOUPZ_DEEP_ALLOW_UNSAFE_BURST=true

# Optional: Speech-to-text API
SARVAM_API_KEY=<your-sarvam-key>

# Optional: Custom agent paths
PATH_COPILOT_CLI=/path/to/copilot
PATH_GEMINI_CLI=/path/to/gemini-cli
```

## 4. First Run

1. Run `npx soupz-cli` inside a project. Check that the file tree matches that folder.
2. On the laptop open `http://localhost:7533` or the printed custom address.
3. For phone access start with `--lan` or `--cloud`, scan the QR within five minutes and reload the dashboard to check your session.

### Restarting Cleanly

If UI/runtime behavior appears stale after changes:

1. Stop the active dev process (`Ctrl+C` in terminal)
2. Restart full stack:
    ```bash
    npm run dev:web
    ```
3. Hard refresh browser (`Cmd+Shift+R`)

## 5. Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd+1` | Chat mode |
| `Cmd+2` | IDE mode |
| `Cmd+O` | Open folder |
| `Cmd+K` | Command palette |
| `Cmd+Shift+P` | Command palette (alternate) |
| `Cmd+Shift+F` | Search files |
| `Cmd+S` | Save file |

## 6. Deployment

### Vercel

Vercel serves the landing page and docs. The running daemon serves the workspace.

1. Push to GitHub
2. Connect your repo to Vercel at [vercel.com](https://vercel.com)
3. Use the dashboard Vite build without Supabase credentials
4. Vercel auto-deploys on push to `main`

The daemon always runs locally on the user's machine (`npx soupz-cli` or `npm run dev:web`).

## Troubleshooting

### "Cannot find module" on startup
```bash
npm install
```

### Daemon won't start
- Check port 7533 is available: `lsof -i :7533`
- Change port: `SOUPZ_REMOTE_PORT=8000 npx soupz-cli`

### Phone cannot connect

- The laptop-only default does not display a QR. Use `--lan` or `--cloud`.
- Scan the latest QR. Each code works once. You can also enter the code at `/code` on the phone address printed in the terminal.
- For LAN access check Wi-Fi isolation and your firewall. For cloud access check that SSH can reach Pinggy.

### OAuth login fails
- Verify redirect URIs match exactly in Google Cloud Console / GitHub settings
- Check Supabase project URL matches in `.env`
- Clear browser cookies and try again

### No agents available
- Install at least one CLI agent: `npm install -g @google/gemini-cli`
- Verify agent is in PATH: `which gemini-cli`
- Restart daemon after installing agents
