import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import WebSocket from 'ws';

// HOME-dependent npm shims need the original PATH and HOME, including for nested npm runs.
function runNpm(args, timeout) {
  return execFileSync('npm', args, {
    env: { ...process.env, ...inject('npmEnv') },
    timeout,
    killSignal: 'SIGKILL',
    stdio: 'pipe',
  });
}

const build = 'packages/dashboard/build';
const project = resolve('packages/dashboard/public/docs');
const home = dirname(project);
const lanIP = '192.168.2.8';
let daemon, main, tunnel, lan;

describe('Packaged dashboard', () => {
  beforeAll(async () => {
    // A fresh checkout has no generated files. Exercise the release build before previewing the tarball.
    if (!existsSync(`${build}/index.html`)) {
      runNpm(['run', 'build:dashboard'], 110000);
    }
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.stubEnv('SOUPZ_TUNNEL_URL', '');
    vi.stubEnv('SOUPZ_TUNNEL_URLS', '');
    vi.stubEnv('SOUPZ_APP_URL', '');
    vi.stubEnv('SOUPZ_ALLOWED_ROOTS', home);
    vi.stubEnv('GIT_CEILING_DIRECTORIES', home);
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      wifi: [{ address: lanIP, family: 'IPv4', internal: false }],
    });
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(project);
    const { startRemoteServer } = await import('../packages/remote-server/src/index.js');
    cwd.mockRestore();
    daemon = await startRemoteServer(0, { silent: true, lan: true });
    main = `http://127.0.0.1:${daemon.port}`;
    tunnel = `http://127.0.0.1:${daemon.tunnelPort}`;
    lan = `http://${lanIP}:${daemon.port}`;
  }, 120000);

  afterAll(async () => {
    await daemon?.stop();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('packs the built HTML and its assets without dashboard sources, state or speech models', () => {
    const [pack] = JSON.parse(runNpm(['pack', '--dry-run', '--ignore-scripts', '--json'], 25000));
    const paths = pack.files.map(f => f.path).filter(path => path.startsWith('packages/dashboard/'));
    expect(paths).toContain(`${build}/index.html`);
    expect(paths.some(path => /\/assets\/index-.*\.js$/.test(path))).toBe(true);
    expect(paths.every(path => path.startsWith(build + '/'))).toBe(true);
    expect(paths.join('\n')).not.toMatch(/\/kokoro|\.onnx|\.wasm|\.map$|stall-state|sw\.js/im);
  }, 30000);

  it('serves a public SPA and immutable assets on both listeners', async () => {
    for (const origin of [main, tunnel]) {
      const res = await fetch(origin + '/dashboard/code');
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toEqual(await (await fetch(origin + '/')).text());
      expect(res.headers.get('cache-control')).toContain('no-cache');
      expect(res.headers.get('content-security-policy')).toContain("script-src 'self';");
      expect(res.headers.get('content-security-policy')).toContain("connect-src 'self'");
      const [, src] = html.match(/src="(\/assets\/[^"]+\.js)"/);
      const asset = await fetch(origin + src);
      expect(asset.headers.get('cache-control')).toContain('immutable');
      expect(asset.headers.get('content-type')).toContain('javascript');
    }
  });

  it('keeps missing APIs JSON, files private and traversal out of the SPA', async () => {
    for (const path of ['/api', '/api/missing', '/api/missing/file.js']) {
      const res = await fetch(tunnel + path);
      expect(res.status).toBe(404);
      expect(await res.json()).toHaveProperty('error');
    }
    for (const path of ['/package.json', '/.env', '/assets/..%2f..%2fpackage.json', '/stall-state.json', '/assets/missing.js']) {
      expect((await fetch(tunnel + path)).status).toBe(404);
    }
    expect((await fetch(tunnel + '/api/fs/tree')).status).toBe(401);
  });

  it('allows the bound port locally and only exact LAN origins for pairing', async () => {
    expect(daemon.server.address().address).toBe('0.0.0.0');
    const { connectUrl } = daemon.getCode();
    expect(new URL(connectUrl).origin).toBe(lan);
    expect(new URL(connectUrl).searchParams.has('remote')).toBe(false);
    const check = Origin => fetch(main + '/health/full', { headers: { Origin } });
    expect((await check(`http://localhost:${daemon.port}`)).status).toBe(200);
    expect((await check(lan)).status).toBe(401);
    for (const bad of [lan + '/', lan + '.evil', lan + '0', 'http://localhost:7533', 'null']) {
      expect((await check(bad)).status).toBe(403);
    }
  });

  it('pairs on the tunnel origin and reuses the token for reload and WebSocket auth', async () => {
    const Origin = 'https://unit.pinggy-free.link';
    vi.stubEnv('SOUPZ_TUNNEL_URL', Origin);
    const url = new URL(daemon.getCode().connectUrl);
    expect(url.origin).toBe(Origin);
    expect(url.pathname).toBe('/code');
    expect(url.searchParams.has('remote')).toBe(false);
    expect((await fetch(tunnel + url.pathname + url.search)).status).toBe(200);
    const pair = () => fetch(tunnel + '/api/pair', {
      method: 'POST', headers: { Origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: url.searchParams.get('code') }),
    });
    const { token } = await (await pair()).json();
    expect((await pair()).status).toBe(401);
    const headers = { Origin, 'X-Soupz-Token': token };
    expect((await fetch(tunnel + '/health/full', { headers })).status).toBe(200);
    const ws = new WebSocket(tunnel.replace('http:', 'ws:'), { origin: Origin });
    try {
      await once(ws, 'open');
      ws.send(JSON.stringify({ type: 'auth', token }));
      const [response] = await once(ws, 'message');
      expect(JSON.parse(response).type).toBe('auth_success');
    } finally {
      ws.close();
      vi.stubEnv('SOUPZ_TUNNEL_URL', '');
    }
  });

  it('retains an explicit separately hosted dashboard and passes it the daemon address', async () => {
    const url = main + '/api/system/pairing-config';
    const webappUrl = 'https://dashboard.example.org';
    await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ webappUrl }),
    });
    const link = new URL(daemon.getCode().connectUrl);
    expect(link.origin).toBe(webappUrl);
    expect(link.searchParams.get('remote')).toBe(lan);
    expect((await fetch(main + '/health', { headers: { Origin: webappUrl } })).status).toBe(200);
  });

  it('uses the launch folder for a quiet non-Git workspace and keeps the CLI package-relative', async () => {
    const { CLI_ENTRY, REPO_ROOT } = await import('../packages/remote-server/src/shared.js');
    expect(CLI_ENTRY).toBe(resolve('bin/soupz.js'));
    expect(REPO_ROOT).toBe(project);
    const { tree, changedFiles } = await (await fetch(main + '/api/fs/tree')).json();
    expect(tree.children.map(child => child.name)).toContain('quickstart.md');
    expect(changedFiles).toEqual([]);
    const branch = await fetch(main + '/api/git/branch');
    expect(branch.status).toBe(200);
    expect(await branch.json()).toMatchObject({ current: null, branches: [] });
    expect((await fetch(main + '/api/changes')).status).toBe(200);
  });

  it('does not index home or serve an installed copy as project files', async () => {
    const { tree } = await (await fetch(main + '/api/fs/tree?root=' + encodeURIComponent(home))).json();
    expect(tree.children).toEqual([]);
    expect((await fetch(main + '/api/fs/file?path=node_modules/soupz-cli/package.json')).status).toBe(403);
  });
});
