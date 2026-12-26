import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAgentRuntimeReadiness, clearReadiness, localModels } from '../src/agents/runtime.js';
import { getParser } from '../src/agents/parsers.js';

const calls = () => readFileSync(join(process.env.HOME, 'calls'), 'utf8').trim().split('\n');

describe('AI tools', () => {

    it('uses cached sign-in checks and never returns status output', () => {
        clearReadiness();
        const check = getAgentRuntimeReadiness;
        expect(check('claude-code').ready).toBe(true);
        expect(JSON.stringify(check('claude-code'))).not.toContain('never-show-this');
        expect(check('codex').signedIn).toBe(true);
        expect(check('copilot').ready).toBe(true);
        expect(check('gemini')).toMatchObject({ installed: true, ready: false, hint: 'Run gemini' });
        expect(check('kiro').ready).toBe(false);
        expect(calls()).toEqual(['claude auth status --json', 'codex login status', 'kiro-cli whoami']);
    });

    it('discovers only visible models and never prompts', async () => {
        writeFileSync(join(process.env.CODEX_HOME, 'models_cache.json'), JSON.stringify({ models: [
            { slug: 'visible', visibility: 'list' }, { slug: 'hidden', visibility: 'hide' }, { slug: 'unknown' },
        ] }));
        const { discoverAllModels } = await import('../packages/remote-server/src/model-discovery.js');
        const before = calls().length;
        expect(await discoverAllModels()).toEqual({
            codex: ['visible'], 'claude-code': ['opus', 'sonnet', 'haiku'], copilot: [], gemini: [], kiro: [], ollama: ['model:tag'],
        });
        expect(calls().slice(before)).toEqual(['ollama list']);
        writeFileSync(join(process.env.CODEX_HOME, 'models_cache.json'), '{');
        expect(localModels('codex')).toEqual([]);
    });

    it.each(['claude-code', 'codex', 'copilot'])('ask %s streams only the answer and no model flag', id => {
        const run = spawnSync(process.execPath, ['bin/soupz.js', 'ask', id, 'x=y'], { encoding: 'utf8', timeout: 5000 });
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toBe('PONG\n');
        expect(run.stderr).toBe('');
        expect(calls().at(-1)).toContain('x=y');
        expect(calls().at(-1)).not.toContain('--model');
    });

    it('preserves typed models and raw diagnostics separately', () => {
        const run = spawnSync(process.execPath, ['bin/soupz.js', 'ask', 'codex', 'hello', '--model', 'my:model', '--raw'], { encoding: 'utf8' });
        expect(run.stdout).toBe('PONG\n');
        expect(run.stderr).toContain('thread.started');
        expect(calls().at(-1)).toContain('--model my:model');
    });

    it('ignores user echoes and extracts errors from structured events', () => {
        const parse = getParser('gemini');
        expect(parse('{"type":"message","role":"user","content":"echo"}')).toBeNull();
        expect(parse('{"type":"message","role":"assistant","delta":true,"content":" hello"}').text).toBe(' hello');
        expect(getParser('codex')('{"type":"turn.failed","error":{"message":"denied"}}')).toEqual({ type: 'error', text: 'denied' });
    });
});

describe('dashboard order lifecycle', () => {
    let daemon, base;
    beforeAll(async () => {
        const { startRemoteServer } = await import('../packages/remote-server/src/index.js');
        daemon = await startRemoteServer(0, { silent: true });
        base = 'http://127.0.0.1:' + daemon.server.address().port + '/api/orders';
    });
    afterAll(async () => { await daemon?.stop(); });
    async function submit(prompt, options = {}) {
        const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, agent: 'auto', cwd: process.env.HOME, ...options }) });
        expect(r.status).toBe(202);
        return r.json();
    }
    async function finished(order) {
        let detail;
        await vi.waitFor(async () => {
            detail = await (await fetch(base + '/' + order.id + '?raw=true')).json();
            expect(detail.finishedAt).toBeTruthy();
        }, { timeout: 3000, interval: 30 });
        return detail;
    }
    it('prefers Claude, retries sign-in once and resets the model', async () => {
        const order = await submit('expired', { selectedModel: 'opus' });
        expect(order.runAgent).toBe('claude-code');
        const detail = await finished(order);
        expect(detail).toMatchObject({ runAgent: 'codex', status: 'completed', stdout: 'PONG\n', fallback: { from: 'claude-code', to: 'codex' } });
        expect(detail.rawLog).toContain('session id');
        expect(calls().filter(l => l.includes('expired'))).toHaveLength(2);
        expect(calls().at(-1)).not.toContain('opus');
    });
    it('does not make a third attempt', async () => {
        expect((await finished(await submit('expired-twice'))).status).toBe('failed');
        expect(calls().filter(l => l.includes('expired-twice'))).toHaveLength(2);
    });
    it('fails without a prompt when no allowed tool is ready', async () => {
        const order = await submit('no-ready', { allowedAgents: ['gemini'] });
        expect(order.status).toBe('failed');
        expect(order.error).toMatch(/Run gemini/);
        expect(calls().some(l => l.includes('no-ready'))).toBe(false);
    });
    it('shows the actual pinned Gemini error without retry', async () => {
        const detail = await finished(await submit('pinned', { agent: 'gemini' }));
        expect(detail).toMatchObject({ exitCode: 41, status: 'failed', error: 'Please set an Auth method' });
        expect(calls().filter(l => l.includes('pinned'))).toHaveLength(1);
    });
    it('does not replay a fast task failure', async () => {
        const detail = await finished(await submit('real-error'));
        expect(detail.error).toBe('build failed');
        expect(calls().filter(l => l.includes('real-error'))).toHaveLength(1);
    });
    it('cancels a silent process without retrying it', async () => {
        const order = await submit('wait-forever');
        await fetch(base + '/' + order.id + '/cancel', { method: 'POST' });
        expect((await finished(order)).status).toBe('cancelled');
    });
});

it('uses only the explicitly configured API model and matching provider key', async () => {
    const { getBestApiProvider } = await import('../src/providers/api-runner.js');
    vi.stubEnv('OPENAI_API_KEY', 'fixture');
    vi.stubEnv('SOUPZ_API_PROVIDER', 'openai');
    try {
        expect(getBestApiProvider()).toBeNull();
        vi.stubEnv('SOUPZ_API_MODEL', 'my-model');
        expect(getBestApiProvider()).toMatchObject({ id: 'openai', model: 'my-model' });
        vi.stubEnv('SOUPZ_API_PROVIDER', 'anthropic');
        expect(getBestApiProvider()).toBeNull();
    } finally {
        vi.unstubAllEnvs();
    }
});
