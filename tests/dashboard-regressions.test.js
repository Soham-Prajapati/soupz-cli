import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { checkSystemCLIs, hasReadyAgent, manageSystemCLI } from '../packages/dashboard/src/lib/daemon.js';

const source = file => readFileSync('packages/dashboard/src/' + file, 'utf8');

it('completes setup with one ready chat tool even if other tools are missing', () => {
    const tools = [{ name: 'git', ready: true }, { name: 'ollama', ready: true },
        { name: 'gemini', installed: true, ready: false }, { name: 'codex', installed: false }];
    expect(hasReadyAgent(tools)).toBe(false);
    expect(hasReadyAgent([...tools, { name: 'claude', ready: true }])).toBe(true);
    expect(source('App.jsx')).toContain('if (!hasReadyAgent(clis))');
    const wizard = source('components/shared/SetupWizard.jsx');
    expect(wizard).toContain('hasReadyAgent(clis)');
    expect(wizard).toContain('cli.installed ? null : canInstall');
});

it('can check and manage tools locally without a phone token', async () => {
    const storage = { getItem: () => null };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);
    const request = vi.fn(async () => new Response('{"codex":{"ready":true}}'));
    vi.stubGlobal('fetch', request);
    try {
        expect(await checkSystemCLIs()).toEqual([{ name: 'codex', ready: true }]);
        expect(await manageSystemCLI('codex')).toEqual({ success: true, output: '' });
        for (const [, options] of request.mock.calls) expect(options.headers).not.toHaveProperty('X-Soupz-Token');
    } finally {
        vi.unstubAllGlobals();
    }
});

it('reserves a scrollable row for phone tabs and keeps onboarding off chat', () => {
    const app = source('App.jsx');
    expect(app).toContain("path === '/dashboard' && <OnboardingChecklist");
    expect(app).toContain('max-lg:flex-wrap');
    expect(app.match(/overflow-x-auto max-lg:order-last max-lg:w-full/g)).toHaveLength(2);
});

it.each(['pro/TerminalPanel', 'terminal/TerminalPage'])('%s shows the daemon error and preserves it on close', name => {
    const component = source('components/' + name + '.jsx');
    expect(component).toContain("msg.type === 'error' || msg.type === 'auth_failed'");
    expect(component).toContain('setError(msg.message');
    expect(component).toContain("previous || 'Terminal connection closed'");
    expect(component).toContain('{error}');
});
