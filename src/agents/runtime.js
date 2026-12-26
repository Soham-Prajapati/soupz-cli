import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export const tools = {
    'claude-code': { binary: 'claude', login: 'claude auth login', logout: 'claude auth logout', status: ['auth', 'status', '--json'] },
    codex: { binary: 'codex', login: 'codex login', logout: 'codex logout', status: ['login', 'status'] },
    copilot: { binary: 'copilot', login: 'copilot login' },
    gemini: { binary: 'gemini', login: 'gemini' },
    kiro: { binary: 'kiro-cli', login: 'kiro-cli login', logout: 'kiro-cli logout', status: ['whoami'] },
    ollama: { binary: 'ollama', login: 'ollama serve', status: ['list'] },
};
export const priority = ['claude-code', 'codex', 'copilot', 'gemini', 'kiro'];

export function whichBinary(name) {
    if (!name) return null;
    const dirs = [...(process.env.PATH || '').split(delimiter), join(homedir(), '.local/bin'),
        '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
        join(homedir(), 'Library/Application Support/Code/User/globalStorage/github.copilot-chat/copilotCli')];
    for (const dir of dirs.filter(Boolean)) {
        const path = name.startsWith('/') ? name : join(dir, name);
        try {
            accessSync(path, constants.X_OK);
            if (statSync(path).isFile()) return path;
        } catch { /* not on this path */ }
    }
    return null;
}

export function resolveAgentBinary(id) {
    return whichBinary(tools[id]?.binary);
}

function readConfig(file) {
    try {
        // Copilot config can include JSONC comment lines.
        return JSON.parse(readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
    } catch { return {}; }
}

function localLogin(id) {
    const env = process.env;
    if (id === 'copilot') {
        const token = env.COPILOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN;
        if (token) return !token.startsWith('ghp_');
        const config = readConfig(join(env.COPILOT_HOME || join(homedir(), '.copilot'), 'config.json'));
        return !!config.lastLoggedInUser?.login;
    }
    const dir = join(homedir(), '.gemini');
    const method = readConfig(join(dir, 'settings.json')).security?.auth?.selectedType;
    const oauth = readConfig(join(dir, 'oauth_creds.json'));
    const google = !!(oauth.refresh_token || (oauth.access_token && oauth.expiry_date > Date.now()));
    if (method === 'oauth-personal') return google;
    if (method === 'vertex-ai' || env.GOOGLE_GENAI_USE_VERTEXAI === 'true') {
        return !!(env.GOOGLE_API_KEY || (env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_LOCATION &&
            readConfig(env.GOOGLE_APPLICATION_CREDENTIALS || join(homedir(), '.config/gcloud/application_default_credentials.json')).type));
    }
    return !!env.GEMINI_API_KEY || (!method && google);
}

const cache = new Map();
export function clearReadiness(id) {
    if (id) cache.delete(id);
    else cache.clear();
}

export function getAgentRuntimeReadiness(id) {
    const binary = resolveAgentBinary(id);
    const tool = tools[id];
    if (!binary) return { installed: false, signedIn: false, ready: false, reason: 'not_installed', hint: 'Install ' + (tool?.binary || id) };
    const last = cache.get(id);
    if (last?.binary === binary && last.home === homedir() && Date.now() - last.at < 15000) return last.state;

    let ready = false;
    let reason = 'not_signed_in';
    if (tool.status) {
        const result = spawnSync(binary, tool.status, {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 128 * 1024,
        });
        if (result.error) reason = result.error.code === 'ETIMEDOUT' ? 'status_timed_out' : 'status_failed';
        else if (id === 'ollama') {
            ready = result.status === 0;
            reason = 'server_unavailable';
        } else if (result.status === 0) {
            if (id === 'claude-code') {
                try { ready = JSON.parse(result.stdout).loggedIn === true; } catch { reason = 'status_failed'; }
            } else {
                ready = !/not (?:logged|signed) in|unauthenticated/i.test(result.stdout + result.stderr);
            }
        }
    } else {
        ready = localLogin(id);
    }
    // Never cache or propagate status stdout/stderr, which can contain account details.
    const state = { installed: true, signedIn: id === 'ollama' ? null : ready, ready,
        reason: ready ? 'ready' : reason, hint: ready ? '' : 'Run ' + tool.login };
    cache.set(id, { binary, home: homedir(), at: Date.now(), state });
    return state;
}

export function readyTools(registry) {
    return priority.map(id => registry.get(id)).filter(a => a?.headless && a.available && getAgentRuntimeReadiness(a.id).ready);
}

export function noReadyMessage(ids = priority) {
    const hints = ids.map(id => getAgentRuntimeReadiness(id).hint).filter(Boolean);
    return 'No ready agent. ' + (hints.join('. ') || 'Check enabled agents and rate limits.');
}

export function canRetryStart(message, code) {
    return code === 41 || code === 126 || code === 127 ||
        /not (?:logged|signed) in|not authenticated|unauthenticated|authentication (?:required|failed)|unauthorized|\b401\b|(?:please|must|run|requires?) .*?(?:login|log in|sign in|auth method)|invalid (?:api key|token)|(?:token|credentials?).*expired|spawn .*?(?:ENOENT|EACCES)|not installed|failed to start/i.test(message);
}

export function localModels(id) {
    if (id === 'claude-code') return ['opus', 'sonnet', 'haiku'];
    if (id === 'codex') {
        const { models } = readConfig(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json'));
        if (Array.isArray(models)) return [...new Set(models.filter(m => m?.visibility === 'list' && typeof m.slug === 'string' && m.slug).map(m => m.slug))];
    }
    if (id === 'ollama' && resolveAgentBinary(id)) {
        const result = spawnSync(resolveAgentBinary(id), ['list'], { encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL' });
        if (result.status === 0) return result.stdout.trim().split('\n').slice(1).map(line => line.trim().split(/\s+/)[0]).filter(Boolean);
    }
    return [];
}
