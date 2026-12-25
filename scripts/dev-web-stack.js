#!/usr/bin/env node

import { spawn, spawnSync } from 'child_process';
import { setTimeout as wait } from 'timers/promises';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { config } from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load .env so SOUPZ_REMOTE_PORT and other vars are available
config({ path: join(__dirname, '..', '.env') });

const REMOTE_PORT = process.env.SOUPZ_REMOTE_PORT || '7533';
const BACKEND_URL = `http://localhost:${REMOTE_PORT}`;
const DASHBOARD_REMOTE_URL = (process.env.SOUPZ_REMOTE_URL || BACKEND_URL).trim();
const DASHBOARD_PORT = process.env.SOUPZ_DASHBOARD_PORT || '5173';
const REPO_ROOT = join(__dirname, '..');
const DASHBOARD_DIR = join(REPO_ROOT, 'packages/dashboard');
const REMOTE_ENTRY = join(REPO_ROOT, 'packages/remote-server/src/index.js');
const tunnelFlagRaw = (process.env.SOUPZ_ENABLE_FREE_TUNNELS || '1').trim().toLowerCase();
const ENABLE_FREE_TUNNELS = !['0', 'false', 'off', 'no'].includes(tunnelFlagRaw);
const TUNNEL_TIMEOUT_MS = 30000;
const TUNNEL_PROVIDER = (process.env.SOUPZ_TUNNEL_PROVIDER || 'auto').trim().toLowerCase();
const TAILSCALE_DAEMON_URL = String(process.env.SOUPZ_TAILSCALE_DAEMON_URL || process.env.SOUPZ_TUNNEL_URL || '').trim().replace(/\/$/, '');
const TAILSCALE_WEB_URL = String(process.env.SOUPZ_TAILSCALE_WEB_URL || process.env.SOUPZ_APP_URL || '').trim().replace(/\/$/, '');

function hasCmd(cmd) {
  const out = spawnSync('sh', ['-lc', `command -v ${cmd}`], { stdio: 'ignore' });
  return out.status === 0;
}

function preferredPm() {
  if (process.env.SOUPZ_PM) return process.env.SOUPZ_PM;
  return hasCmd('pnpm') ? 'pnpm' : 'npm';
}

const PM = preferredPm();

let backendProc = null;
let dashboardProc = null;
let daemonTunnelProc = null;
let webTunnelProc = null;
let isShuttingDown = false;

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function prefixedPipe(proc, prefix) {
  proc.stdout.on('data', (buf) => {
    const text = buf.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) log(`${prefix} ${line}`);
    }
  });
  proc.stderr.on('data', (buf) => {
    const text = buf.toString();
    for (const line of text.split('\n')) {
      if (line.trim()) log(`${prefix} ${line}`);
    }
  });
}

async function waitForHealth(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BACKEND_URL}/health`);
      if (res.ok) return true;
    } catch {
      // ignore until server is up
    }
    await wait(400);
  }
  return false;
}

async function createToken() {
  const attempts = 4;
  let lastError = null;

  for (let i = 0; i < attempts; i += 1) {
    try {
      const pairRes = await fetch(`${BACKEND_URL}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!pairRes.ok) throw new Error(`Failed to create pairing code (${pairRes.status})`);
      const pairJson = await pairRes.json();
      const code = pairJson.code;
      if (!code) throw new Error('Pairing code missing in /pair response');

      const endpoints = ['/pair/validate', '/api/pair'];
      for (const endpoint of endpoints) {
        const validateRes = await fetch(`${BACKEND_URL}${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        if (!validateRes.ok) {
          lastError = new Error(`Failed to validate pairing code (${validateRes.status}) via ${endpoint}`);
          continue;
        }
        const validateJson = await validateRes.json();
        if (validateJson?.token) return validateJson.token;
        lastError = new Error(`Token missing in ${endpoint} response`);
      }
    } catch (err) {
      lastError = err;
    }

    await wait(120 + (i * 80));
  }

  throw lastError || new Error('Failed to obtain pairing token');
}

function extractPinggyUrl(line) {
  const match = line.match(/https:\/\/[a-z0-9-.]+\.pinggy-free\.link/i);
  return match ? match[0] : null;
}

function waitForPinggyUrl(proc, prefix, timeoutMs = TUNNEL_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`${prefix} Pinggy tunnel URL not received within ${timeoutMs}ms`));
    }, timeoutMs);

    const onData = (buf) => {
      const text = buf.toString();
      for (const line of text.split('\n')) {
        if (line.trim() && !line.includes('Pseudo-terminal')) log(`${prefix} ${line}`);
        const url = extractPinggyUrl(line);
        if (url) {
          cleanup();
          resolve(url);
          return;
        }
      }
    };

    const onExit = (code) => {
      cleanup();
      reject(new Error(`${prefix} exited before URL was available (${code ?? 'null'})`));
    };

    function cleanup() {
      clearTimeout(timer);
      proc.stdout.off('data', onData);
      proc.stderr.off('data', onData);
      proc.off('exit', onExit);
    }

    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', onExit);
  });
}

async function updatePairingRuntimeConfig({ webappUrl, tunnelUrls, webTunnelUrl }) {
  const res = await fetch(`${BACKEND_URL}/api/system/pairing-config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ webappUrl, tunnelUrls, webTunnelUrl }),
  });
  if (!res.ok) throw new Error(`Failed to update pairing runtime config (${res.status})`);
  return res.json();
}

async function startFreeTunnels(webPort, tunnelPort) {
  log('Starting zero-config Pinggy tunnels (daemon + web)...');

  const sshArgs = (port) => [
    '-p', '443',
    `-R0:127.0.0.1:${port}`,
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=30',
    'a.pinggy.io'
  ];

  daemonTunnelProc = spawn('ssh', sshArgs(tunnelPort), {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  webTunnelProc = spawn('ssh', sshArgs(webPort), {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const [daemonTunnelUrl, webTunnelUrl] = await Promise.all([
    waitForPinggyUrl(daemonTunnelProc, '[tunnel:daemon]'),
    waitForPinggyUrl(webTunnelProc, '[tunnel:web]'),
  ]);

  await updatePairingRuntimeConfig({
    webappUrl: 'https://soupz.vercel.app', // Force to hosted site by default for better UX
    tunnelUrls: [daemonTunnelUrl],
    webTunnelUrl,
  });

  log('');
  log('Free Pinggy endpoints (expires in 60m):');
  log(`Daemon tunnel: ${daemonTunnelUrl}`);
  log(`Web tunnel:    ${webTunnelUrl} (Local dev)`);
  log('');
  log('Phone testing URL (using Hosted Vercel App):');
  log(`https://soupz.vercel.app/code`);
  log('');

  return { daemonTunnelUrl, webTunnelUrl };
}

async function startTailscaleTunnelConfig() {
  if (!TAILSCALE_DAEMON_URL) {
    log('Tailscale provider selected, but no daemon tunnel URL is configured.');
    log('Set SOUPZ_TAILSCALE_DAEMON_URL (or SOUPZ_TUNNEL_URL) to your Tailscale Funnel HTTPS URL.');
    return null;
  }

  const webTunnelUrl = TAILSCALE_WEB_URL || 'https://soupz.vercel.app';
  await updatePairingRuntimeConfig({
    webappUrl: webTunnelUrl,
    tunnelUrls: [TAILSCALE_DAEMON_URL],
  });

  log('Using Tailscale tunnel provider.');
  log(`Daemon tunnel: ${TAILSCALE_DAEMON_URL}`);
  log(`Web app URL:    ${webTunnelUrl}`);
  log('');
  log('Phone testing URL:');
  log(`${webTunnelUrl}/code`);
  log('');

  return { daemonTunnelUrl: TAILSCALE_DAEMON_URL, webTunnelUrl };
}

async function startBackend() {
  log('Starting backend...');
  backendProc = spawn(process.execPath, [REMOTE_ENTRY], {
    cwd: REPO_ROOT,
    env: { ...process.env, SOUPZ_REMOTE_PORT: REMOTE_PORT },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  prefixedPipe(backendProc, '[backend]');

  backendProc.on('exit', (code) => {
    if (!isShuttingDown) {
      log(`[backend] exited (${code ?? 'null'})`);
    }
  });

  const healthy = await waitForHealth();
  if (!healthy) throw new Error(`Backend did not become healthy at ${BACKEND_URL}`);
  log(`Backend is healthy at ${BACKEND_URL}`);
}

function startDashboard(token, tunnelPort) {
  return new Promise((resolve, reject) => {
    log(`Starting dashboard with ${PM}...`);

    const devArgs = PM === 'pnpm'
      ? ['run', 'dev', '--host', '0.0.0.0', '--port', `${DASHBOARD_PORT}`]
      : ['run', 'dev', '--', '--host', '0.0.0.0', '--port', `${DASHBOARD_PORT}`];

    dashboardProc = spawn(PM, devArgs, {
      cwd: DASHBOARD_DIR,
      // Vite rewrites Host to localhost. Its public proxy must still require auth.
      env: { ...process.env, SOUPZ_REMOTE_PORT: String(tunnelPort) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const onLine = (line) => {
      const localMatch = line.match(/(http:\/\/127\.0\.0\.1:\d+)/i) || line.match(/(http:\/\/localhost:\d+)/i);
      if (localMatch) {
        const base = localMatch[1].replace('127.0.0.1', 'localhost');
        const params = new URLSearchParams({ remote: DASHBOARD_REMOTE_URL });
        if (token) params.set('token', token);
        const finalUrl = `${base}/?${params.toString()}`;
        log('');
        log('Ready. Open this URL:');
        log(finalUrl);
        log('');
        log('Tip: Save as bookmark named "Soupz Web".');

        if (process.platform === 'darwin') {
          const opener = spawn('open', [finalUrl], { stdio: 'ignore' });
          opener.on('error', () => {});
        }
        resolve(finalUrl);
      }
    };

    dashboardProc.stdout.on('data', (buf) => {
      const text = buf.toString();
      for (const line of text.split('\n')) {
        if (line.trim()) {
          log(`[dashboard] ${line}`);
          onLine(line);
        }
      }
    });

    dashboardProc.stderr.on('data', (buf) => {
      const text = buf.toString();
      for (const line of text.split('\n')) {
        if (line.trim()) log(`[dashboard] ${line}`);
      }
    });

    dashboardProc.on('exit', (code) => {
      if (!isShuttingDown) {
        reject(new Error(`Dashboard exited (${code ?? 'null'})`));
      }
    });
  });
}

async function shutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  log('\nShutting down...');

  if (dashboardProc && dashboardProc.exitCode === null) {
    dashboardProc.kill('SIGTERM');
  }
  if (backendProc && backendProc.exitCode === null) {
    backendProc.kill('SIGTERM');
  }
  if (daemonTunnelProc && daemonTunnelProc.exitCode === null) {
    daemonTunnelProc.kill('SIGTERM');
  }
  if (webTunnelProc && webTunnelProc.exitCode === null) {
    webTunnelProc.kill('SIGTERM');
  }

  await wait(250);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

(async function main() {
  try {
    await startBackend();
    const configRes = await fetch(`${BACKEND_URL}/api/system/pairing-config`);
    const { tunnelPort } = await configRes.json();
    if (!configRes.ok || !Number.isInteger(tunnelPort) || tunnelPort <= 0 || tunnelPort === Number(REMOTE_PORT)) {
      throw new Error('Daemon does not have a separate tunnel listener');
    }
    let token = null;
    try {
      token = await createToken();
    } catch (err) {
      log(`Warning: pairing bootstrap failed (${err.message}). Continuing in local no-token mode.`);
    }
    const localDashboardUrl = await startDashboard(token, tunnelPort);
    if (ENABLE_FREE_TUNNELS) {
      let webPort = DASHBOARD_PORT;
      try {
        webPort = String(new URL(localDashboardUrl).port || DASHBOARD_PORT);
      } catch {
        // Keep configured fallback port.
      }
      const provider = TUNNEL_PROVIDER === 'auto'
        ? (TAILSCALE_DAEMON_URL ? 'tailscale' : 'cloudflare')
        : TUNNEL_PROVIDER;

      if (provider === 'tailscale') {
        await startTailscaleTunnelConfig();
      } else {
        await startFreeTunnels(webPort, tunnelPort);
      }
    } else {
      log('Free tunnel setup disabled by SOUPZ_ENABLE_FREE_TUNNELS. Set it to 1 (default) to auto-start cloudflared.');
    }
    log('Dev stack running. Press Ctrl+C to stop both backend and dashboard.');
  } catch (err) {
    log(`Fatal: ${err.message}`);
    await shutdown();
  }
})();
