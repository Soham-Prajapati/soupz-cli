import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { request } from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';

const origin = 'https://abc.pinggy-free.link';
let daemon, main, tunnel;

// Use node:http so the actual Host header can differ from the TCP destination.
function http(port, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, path, method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...headers },
    }, async res => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, body: JSON.parse(text) });
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function auth(port, credentials = {}, headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers });
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'auth', ...credentials }));
    const [reply] = await once(ws, 'message');
    return JSON.parse(reply);
  } finally {
    ws.close();
  }
}

describe('Tunnel authentication', () => {
  beforeAll(async () => {
    vi.stubEnv('SOUPZ_TUNNEL_URL', origin);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    const { startRemoteServer } = await import('../packages/remote-server/src/index.js');
    daemon = await startRemoteServer(0, {
      silent: true,
      startTunnel: port => { tunnel = port; },
    });
    main = daemon.server.address().port;
  });

  afterAll(async () => {
    await daemon?.stop();
    vi.unstubAllEnvs();
  });

  it('hands the launcher and local dev stack the bound, separate port', async () => {
    expect(tunnel).toBeGreaterThan(0);
    expect(tunnel).not.toBe(main);
    expect(daemon.tunnelPort).toBe(tunnel);
    expect((await http(main, '/api/system/pairing-config')).body.tunnelPort).toBe(tunnel);
  });

  it('requires login on the tunnel even with a forged local Host and no Origin', async () => {
    for (const Host of ['localhost', '127.0.0.1:7533', '[::1]', 'abc.pinggy-free.link']) {
      expect((await http(tunnel, '/api/terminal/token', { Host }, {})).status).toBe(401);
    }
    for (const path of ['/api/fs/roots', '/api/orders', '/terminals', '/health/full', '/api/agents']) {
      expect((await http(tunnel, path)).status).toBe(401);
    }
  });

  it('keeps codes, config, command relay and machine details private', async () => {
    for (const path of ['/pair/current', '/api/system/pairing-config', '/api/system/tunnel-targets']) {
      expect((await http(tunnel, path)).status).toBe(403);
    }
    for (const path of ['/pair', '/command', '/api/system/pairing-config', '/api/system/tunnel-targets']) {
      expect((await http(tunnel, path, {}, {})).status).toBe(403);
    }
    expect((await http(tunnel, '/health')).body).toEqual({ authenticated: false });
  });

  it('rejects forwarded or non-loopback requests on the main listener', async () => {
    for (const headers of [
      { Host: 'abc.pinggy-free.link', 'X-Forwarded-For': '127.0.0.1' },
      { Host: 'localhost.example.com' }, { Host: '127.0.0.1@evil.test' }, { Host: 'abc.pinggy-free.link' },
      { Forwarded: 'for=127.0.0.1' }, { 'X-Forwarded-Whatever': '' }, { 'X-Real-IP': '::1' },
      { 'CF-Connecting-IP': '127.0.0.1' }, { Via: 'proxy' }, { Origin: origin },
    ]) {
      expect((await http(main, '/api/terminal/token', headers, {})).status).toBe(401);
      expect((await http(main, '/pair/current', headers)).status).toBe(403);
    }
  });

  it('applies the same boundary to WebSocket upgrades', async () => {
    expect((await auth(tunnel, {}, { Host: 'localhost' })).type).toBe('auth_failed');
    expect((await auth(main, {}, { Host: 'abc.pinggy-free.link' })).type).toBe('auth_failed');
    expect((await auth(main, {}, { 'X-Forwarded-Proto': 'https' })).type).toBe('auth_failed');
  });

  it('preserves local CLI and dashboard access', async () => {
    for (const Host of ['localhost', 'LOCALHOST:5173', '127.0.0.1', '[::1]:7533']) {
      expect((await http(main, '/api/terminal/token', { Host }, {})).status).toBe(200);
    }
    const headers = { Origin: 'http://localhost:5173' };
    expect((await http(main, '/pair', headers, {})).body.code).toHaveLength(9);
    expect((await auth(main, {}, headers)).type).toBe('auth_success');
  });

  it('accepts the exact tunnel origin and hosted dashboard for pairing and token use', async () => {
    for (const [path, Origin] of [['/api/pair', origin], ['/pair/validate', 'https://soupz.vercel.app']]) {
      const { code } = daemon.getCode();
      const { body: { token } } = await http(tunnel, path, { Origin }, { code });
      expect(token).toHaveLength(64);
      expect((await http(tunnel, '/api/terminal/token', { Origin, 'X-Soupz-Token': token }, {})).status).toBe(200);
      expect((await auth(tunnel, { token }, { Origin })).type).toBe('auth_success');
    }
    const other = { Origin: 'https://other.pinggy-free.link' };
    expect((await http(tunnel, '/health', other)).status).toBe(403);
    await expect(auth(tunnel, {}, other)).rejects.toThrow(/401/);
  });

  it('issues a usable session for WebSocket pairing', async () => {
    const { token } = await auth(tunnel, { code: daemon.getCode().code });
    expect(token).toHaveLength(64);
    expect((await http(tunnel, '/terminals', { 'X-Soupz-Token': token })).status).toBe(200);
  });

  it('shares a temporary failure limit across routes and sockets without blocking local use', async () => {
    const { token } = await auth(tunnel, { code: daemon.getCode().code });
    const wrong = { code: '111111111' };
    for (let i = 0; i < 9; i++) {
      const path = i % 2 ? '/pair/validate' : '/api/pair';
      expect((await http(tunnel, path, { 'X-Forwarded-For': String(i) }, wrong)).status).toBe(401);
    }
    expect((await auth(tunnel, wrong)).type).toBe('auth_failed');
    const valid = { code: daemon.getCode().code };
    for (const path of ['/pair/validate', '/api/pair']) {
      expect((await http(tunnel, path, {}, valid)).status).toBe(429);
    }
    expect((await auth(tunnel, valid)).message).toMatch(/too many/i);
    expect((await auth(tunnel, { token })).type).toBe('auth_success');
    expect((await http(main, '/api/pair', {}, valid)).status).toBe(200);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      expect((await http(tunnel, '/api/pair', {}, { code: daemon.getCode().code })).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
  });
});
