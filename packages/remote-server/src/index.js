// index.js — lean entry point: CORS, system routes, WebSocket, server bootstrap

import { execSync, spawn, spawnSync } from 'child_process';
import { once } from 'events';
import { dirname, extname, join, resolve } from 'path';
import { mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import os from 'os';
import crypto from 'crypto';
import express from 'express';
import { discoverAllModels, categorizeModels, clearModelCache } from './model-discovery.js';

import {
    app,
    server,
    tunnelServer,
    wss,
    ctx,
    supabase,
    REPO_ROOT,
    PACKAGE_ROOT,
    CLI_ENTRY,
    DEFAULT_PORT,
    MAX_FILE_SIZE,
    orders,
    orderRuntimes,
    cancelOrderChildren,
    activeSessions,
    authenticatedClients,
    terminals,
    orderMetrics,
    ORDER_MAX_AGE_MS,
    SESSION_EXPIRY_MS,
    TERMINAL_ORPHAN_TIMEOUT_MS,
    _orderStarters,
    getSystemHealth,
    getLocalIPs,
    getTunnelBaseUrls,
    getConnections,
    isValidSession,
    isLocalRequest,
    requireAuth,
    broadcastOrderUpdate,
    broadcast,
    registerFleet,
    unregisterFleet,
    selectAgent,
    explainAgentSelection,
    isAgentInstalled,
    resolveAgentBinary,
    getAgentRuntimeReadiness,
    getInstalledAgentsInPriorityOrder,
    getReadyAgentsInPriorityOrder,
    resolveAutoRunAgent,
    resolveRunAgent,
    normalizeAllowedAgents,
    wsConnectionsPerIp,
    pty,
    MAX_TERMINALS,
    TERMINAL_BUFFER_MAX_LINES,
    nextTerminalId,
    terminateTerminal,
    revokeSession,
    terminalSessions,
    TERMINAL_SESSION_EXPIRY_MS,
} from './shared.js';

import { startCodeAutoRefresh, getCurrentCode, getCurrentPairingSnapshot, tryPairingCode } from './pairing.js';
import { startSingleAgentOrder } from './orders.js';
import { startDeepOrchestratedOrder } from './deep-mode.js';
import { startFileWatcher, stopFileWatcher, buildFileTree } from './filesystem.js';
import './git-endpoints.js';
import './workspace.js';

// ─── Wire late-bound order starters ──────────────────────────────────────────

_orderStarters.single = startSingleAgentOrder;
_orderStarters.deep = startDeepOrchestratedOrder;

// Middleware (CORS + express.json) applied in shared.js before module imports

// ─── Health endpoints ─────────────────────────────────────────────────────────

// PUBLIC: Health check (no auth needed — useful for discovery)
app.get('/health', (req, res) => {
    if (!isLocalRequest(req) && !isValidSession(req.headers['x-soupz-token'] || req.query.token)) {
        return res.json({ authenticated: false });
    }
    res.json({ ...getSystemHealth(), authenticated: false, port: ctx.activePort, lanIPs: getLocalIPs(), hostname: os.hostname() });
});

// AUTHENTICATED: Full health with session info
app.get('/health/full', requireAuth, (req, res) => {
    const token = req.headers['x-soupz-token'] || req.query.token;
    const session = activeSessions.get(token);
    res.json({
        ...getSystemHealth(),
        authenticated: true,
        session: {
            connectedSince: session?.createdAt,
            lastSeen: session?.lastSeen,
            activeSessions: activeSessions.size,
            activeTerminals: terminals.size,
        },
    });
});

// ─── Agent / model endpoints ──────────────────────────────────────────────────

// AUTHENTICATED: Check installed CLIs for the onboarding flow
app.get('/api/system/check-clis', requireAuth, (req, res) => {
    const clis = {
        gemini: {
            bin: 'gemini',
            versionCmd: 'gemini --version',
            installable: true,
            hint: 'Install via npm install -g @google/gemini-cli.',
        },
        claude: {
            bin: 'claude',
            versionCmd: 'claude --version',
            installable: true,
            hint: 'Install via npm install -g @anthropic-ai/claude-code.',
        },
        copilot: {
            bin: null,
            versionCmd: null,
            installable: true,
            hint: 'Install Copilot CLI or GitHub CLI + gh-copilot extension.',
        },
        codex: {
            bin: null,
            versionCmd: null,
            installable: true,
            hint: 'Install Codex CLI or GitHub CLI + gh-copilot extension.',
        },
        supabase: {
            bin: 'supabase',
            versionCmd: 'supabase --version',
            installable: true,
            hint: 'Install with Homebrew or npm globally.',
        },
        vercel: {
            bin: 'vercel',
            versionCmd: 'vercel --version',
            installable: true,
            hint: 'Install via npm install -g vercel.',
        },
        git: {
            bin: 'git',
            versionCmd: 'git --version',
            installable: false,
            hint: 'Install Git manually using your OS package manager.',
        },
    };

    const results = {};
    for (const [key, meta] of Object.entries(clis)) {
        const resolvedBinary = (key === 'copilot' || key === 'codex')
            ? resolveAgentBinary(key)
            : meta.bin;
        const versionCmd = (key === 'copilot' || key === 'codex')
            ? (resolvedBinary ? `${resolvedBinary} --version` : null)
            : meta.versionCmd;

        try {
            if (!resolvedBinary) throw new Error('not-installed');
            execSync(`command -v "${resolvedBinary}"`, { timeout: 1000, stdio: 'ignore' });
            results[key] = {
                installed: true,
                ready: !['copilot', 'codex'].includes(key),
                installable: meta.installable !== false,
                hint: meta.hint,
            };
            results[key].binary = resolvedBinary;
            try {
                const versionEnv = { ...process.env };
                if (meta.bin === 'supabase') versionEnv.SUPABASE_HIDE_UPDATE_MESSAGE = '1';
                if (versionCmd) {
                    const versionOutput = execSync(versionCmd, { timeout: 1500, env: versionEnv }).toString().trim();
                    results[key].version = versionOutput.split('\n')[0];
                }
            } catch { /* version lookup optional */ }
            if (key === 'copilot' || key === 'codex') {
                const state = getAgentRuntimeReadiness(key);
                results[key].ready = !!state.ready;

                if (!state.ready) {
                    if (state.reason === 'gh_not_logged_in') {
                        results[key].hint = 'GitHub CLI auth missing: run gh auth login.';
                    } else if (state.reason === 'copilot_extension_missing') {
                        results[key].hint = 'Install/auth gh-copilot extension: gh extension install github/gh-copilot then gh auth login.';
                    } else if (state.reason === 'codex_model_unavailable') {
                        results[key].hint = 'Codex lane is separate from Copilot and needs Codex-capable models in gh copilot models output.';
                    } else {
                        results[key].hint = `Runtime not ready (${state.reason || 'unknown'}).`;
                    }
                } else if (key === 'codex' && state.reason === 'codex_models_probe_unavailable') {
                    results[key].hint = 'Codex is treated separately from Copilot. Model probe is unavailable, so runtime checks occur at execution time.';
                }
            }
        } catch {
            results[key] = {
                installed: false,
                ready: false,
                installable: meta.installable !== false,
                hint: meta.hint,
            };
        }
    }
    res.json(results);
});

// AUTHENTICATED: Manage CLI (Install/Uninstall)
app.post('/api/system/manage-cli', requireAuth, (req, res) => {
    const requestedAction = String(req.body?.action || '').trim();
    const action = requestedAction === 'update' ? 'install' : requestedAction;
    const cli = String(req.body?.cli || '').trim();

    const commands = {
        install: {
            gemini: [
                { cmd: 'npm', args: ['install', '-g', '@google/gemini-cli'] },
            ],
            codex: [
                { cmd: 'gh', args: ['extension', 'install', 'github/gh-copilot'] },
            ],
            claude: [
                { cmd: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
            ],
            vercel: [
                { cmd: 'npm', args: ['install', '-g', 'vercel'] },
            ],
            supabase: [
                { cmd: 'brew', args: ['install', 'supabase/tap/supabase'] },
                { cmd: 'npm', args: ['install', '-g', 'supabase'] },
            ],
            copilot: [
                { cmd: 'gh', args: ['extension', 'install', 'github/gh-copilot'] },
            ],
        },
        uninstall: {
            gemini: [
                { cmd: 'npm', args: ['uninstall', '-g', '@google/gemini-cli'] },
            ],
            codex: [
                { cmd: 'gh', args: ['extension', 'remove', 'github/gh-copilot'] },
            ],
            claude: [
                { cmd: 'npm', args: ['uninstall', '-g', '@anthropic-ai/claude-code'] },
            ],
            vercel: [
                { cmd: 'npm', args: ['uninstall', '-g', 'vercel'] },
            ],
            supabase: [
                { cmd: 'brew', args: ['uninstall', 'supabase'] },
                { cmd: 'npm', args: ['uninstall', '-g', 'supabase'] },
            ],
            copilot: [
                { cmd: 'gh', args: ['extension', 'remove', 'github/gh-copilot'] },
            ],
        },
    };

    if (!commands[action]) {
        return res.status(400).json({ error: 'Invalid action. Use install, uninstall, or update.' });
    }

    if (cli === 'git') {
        return res.status(400).json({
            error: 'Git install is not managed by Soupz. Install Git manually with your OS package manager.',
            manual: true,
        });
    }

    const attempts = commands[action][cli];
    if (!attempts || attempts.length === 0) {
        return res.status(400).json({ error: `Unsupported CLI: ${cli}` });
    }

    const failures = [];
    for (const attempt of attempts) {
        const run = spawnSync(attempt.cmd, attempt.args, {
            encoding: 'utf8',
            timeout: 120000,
            env: process.env,
        });

        const stdout = String(run.stdout || '').trim();
        const stderr = String(run.stderr || '').trim();

        if (run.status === 0) {
            return res.json({
                success: true,
                output: stdout || `${cli} ${action} completed.`,
            });
        }

        failures.push({
            command: `${attempt.cmd} ${attempt.args.join(' ')}`,
            code: run.status,
            error: run.error?.message || stderr || stdout || 'Unknown failure',
        });
    }

    const primaryError = failures[0]?.error || `${action} failed`;
    return res.status(500).json({
        error: `Failed to ${action} ${cli}: ${primaryError}`,
        attempts: failures,
    });
});

// AUTHENTICATED: List available CLI agents with detailed status
app.get('/api/agents', requireAuth, (req, res) => {
    const installs = {
        gemini: isAgentInstalled('gemini'),
        codex: isAgentInstalled('codex'),
        'claude-code': isAgentInstalled('claude-code'),
        copilot: isAgentInstalled('copilot'),
        kiro: isAgentInstalled('kiro'),
    };

    const runtime = {
        gemini: getAgentRuntimeReadiness('gemini'),
        codex: getAgentRuntimeReadiness('codex'),
        'claude-code': getAgentRuntimeReadiness('claude-code'),
        copilot: getAgentRuntimeReadiness('copilot'),
        kiro: getAgentRuntimeReadiness('kiro'),
    };

    const agentStatus = {
        gemini: {
            installed: installs.gemini,
            ready: runtime.gemini.ready,
            tier: 'free',
            usagePolicy: 'free-tier-quota',
            reason: runtime.gemini.reason,
        },
        codex: {
            installed: installs.codex,
            ready: runtime.codex.ready,
            tier: 'freemium',
            usagePolicy: 'plan-quota',
            lane: 'codex-reasoning',
            reason: runtime.codex.reason,
        },
        'claude-code': {
            installed: installs['claude-code'],
            ready: runtime['claude-code'].ready,
            tier: 'premium',
            usagePolicy: 'subscription',
            reason: runtime['claude-code'].reason,
        },
        copilot: {
            installed: installs.copilot,
            ready: runtime.copilot.ready,
            tier: 'freemium',
            usagePolicy: 'plan-quota',
            lane: 'copilot-workflow',
            reason: runtime.copilot.reason,
        },
        kiro: {
            installed: installs.kiro,
            ready: runtime.kiro.ready,
            tier: 'premium',
            usagePolicy: 'subscription',
            reliability: 'low',
            reason: runtime.kiro.reason,
        },
    };

    const simple = {
        gemini: runtime.gemini.ready,
        codex: runtime.codex.ready,
        'claude-code': runtime['claude-code'].ready,
        copilot: runtime.copilot.ready,
        kiro: runtime.kiro.ready,
    };

    if (req.query.detailed === 'true') {
        res.json({ agents: agentStatus, available: Object.entries(simple).filter(([,v]) => v).map(([k]) => k) });
    } else {
        res.json(simple);
    }
});

// List discovered models for all CLI agents (cached 24h)
app.get('/api/models', requireAuth, async (req, res) => {
    try {
        const all = await discoverAllModels();
        const categorized = {};
        for (const [agent, models] of Object.entries(all)) {
            categorized[agent] = { available: models, recommended: categorizeModels(models) };
        }
        res.json({ agents: categorized });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Force re-probe all agent models (clears cache)
app.post('/api/models/refresh', requireAuth, async (req, res) => {
    try {
        clearModelCache();
        const all = await discoverAllModels();
        res.json({ refreshed: true, agents: Object.keys(all) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// PUBLIC: Classify a prompt using deterministic transparent routing logic.
app.post('/api/classify', (req, res) => {
    const { prompt, availableAgents = [] } = req.body || {};
    if (!prompt) return res.status(400).json({ error: 'Missing prompt' });

    const agentList = availableAgents.length ? availableAgents : ['claude-code', 'gemini', 'codex', 'copilot', 'kiro'];
    const specialistList = ['dev', 'architect', 'ai-engineer', 'devops', 'security', 'designer', 'ux-designer', 'researcher', 'analyst', 'strategist', 'pm', 'contentwriter', 'techwriter'];

    const lower = String(prompt || '').toLowerCase();
    let specialist = 'dev';
    if (/\b(architecture|module|boundary|tradeoff|system design)\b/.test(lower)) specialist = 'architect';
    else if (/\b(devops|infra|docker|k8s|deploy|pipeline|aws|gcp|azure|terraform)\b/.test(lower)) specialist = 'devops';
    else if (/\b(security|auth|privacy|threat|compliance|abuse)\b/.test(lower)) specialist = 'security';
    else if (/\b(ui|ux|design|layout|visual|prototype|accessibility)\b/.test(lower)) specialist = 'designer';
    else if (/\b(research|benchmark|compare|analysis|market|insight)\b/.test(lower)) specialist = 'researcher';
    else if (/\b(strategy|positioning|roadmap|go-to-market|pitch|plan)\b/.test(lower)) specialist = 'strategist';
    else if (/\b(product|mvp|scope|milestone|timeline|prioritization)\b/.test(lower)) specialist = 'pm';
    else if (/\b(write|copy|blog|documentation|doc|content)\b/.test(lower)) specialist = 'contentwriter';

    if (!specialistList.includes(specialist)) specialist = specialistList[0] || 'dev';

    const explained = explainAgentSelection(prompt, agentList);

    return res.json({
        cliAgent: explained.agent,
        specialist,
        method: explained.method,
        confidence: explained.confidence,
        justification: explained.justification,
    });
});

// AUTHENTICATED: Explain routing decision for transparency/debugging
app.post('/api/routing/explain', requireAuth, async (req, res) => {
    const prompt = (req.body?.prompt || '').toString().trim();
    if (!prompt) return res.status(400).json({ error: 'Missing prompt' });

    const cwd = (req.body?.cwd || REPO_ROOT).toString();
    const allowed = normalizeAllowedAgents(req.body?.allowedAgents);
    const readyState = getReadyAgentsInPriorityOrder(cwd, allowed);
    const pool = readyState.ready.length > 0
        ? readyState.ready
        : (readyState.installed.length > 0 ? readyState.installed : ['gemini']);

    const explained = explainAgentSelection(prompt, pool);
    return res.json({
        selected: explained.agent,
        method: explained.method,
        confidence: explained.confidence,
        justification: explained.justification,
        installed: readyState.installed,
        ready: readyState.ready,
        skipped: readyState.skipped,
    });
});

// ─── File execution ───────────────────────────────────────────────────────────

function runProcess(command, args, { cwd, timeoutMs = 120000, maxOutputBytes = 512000 } = {}) {
    return new Promise((resolvePromise) => {
        const startedAt = Date.now();
        let stdout = '';
        let stderr = '';
        let settled = false;
        let timedOut = false;

        const child = spawn(command, args, {
            cwd,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        const timer = setTimeout(() => {
            timedOut = true;
            try { child.kill('SIGTERM'); } catch {}
            setTimeout(() => {
                try { child.kill('SIGKILL'); } catch {}
            }, 1500).unref?.();
        }, timeoutMs);

        const append = (target, chunk) => {
            const text = chunk.toString();
            if (target.length >= maxOutputBytes) return target;
            return (target + text).slice(0, maxOutputBytes);
        };

        child.stdout.on('data', (chunk) => {
            stdout = append(stdout, chunk);
        });

        child.stderr.on('data', (chunk) => {
            stderr = append(stderr, chunk);
        });

        child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolvePromise({
                exitCode: 1,
                stdout,
                stderr: `${stderr}\n${err.message}`.trim(),
                timedOut,
                durationMs: Date.now() - startedAt,
            });
        });

        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolvePromise({
                exitCode: code ?? 1,
                stdout,
                stderr,
                timedOut,
                durationMs: Date.now() - startedAt,
            });
        });
    });
}

// POST /api/exec — Run a file with the appropriate runtime (authenticated)
app.post('/api/exec', requireAuth, async (req, res) => {
    const { path: filePath, root } = req.body;
    if (!filePath) return res.status(400).json({ error: 'Missing path' });

    const cwd = resolve(root || REPO_ROOT || process.cwd());
    const fullPath = resolve(cwd, filePath);

    if (!fullPath.startsWith(cwd)) {
        return res.status(403).json({ error: 'Access denied' });
    }

    if (!existsSync(fullPath)) return res.status(404).json({ error: 'File not found' });

    const ext = extname(filePath).toLowerCase();

    const runResultPayload = (commandString, result, extras = {}) => {
        const exitCode = Number.isFinite(result?.exitCode) ? result.exitCode : 1;
        return {
            ok: exitCode === 0 && !result?.timedOut,
            command: commandString,
            exitCode,
            timedOut: !!result?.timedOut,
            durationMs: Number.isFinite(result?.durationMs) ? result.durationMs : 0,
            stdout: result?.stdout || '',
            stderr: result?.stderr || '',
            ...extras,
        };
    };

    try {
        if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
            const result = await runProcess('node', [fullPath], { cwd: dirname(fullPath) });
            return res.json(runResultPayload(`node ${filePath}`, result));
        }

        if (ext === '.py') {
            const result = await runProcess('python3', [fullPath], { cwd: dirname(fullPath) });
            return res.json(runResultPayload(`python3 ${filePath}`, result));
        }

        if (ext === '.sh') {
            const result = await runProcess('bash', [fullPath], { cwd: dirname(fullPath) });
            return res.json(runResultPayload(`bash ${filePath}`, result));
        }

        if (ext === '.rb') {
            const result = await runProcess('ruby', [fullPath], { cwd: dirname(fullPath) });
            return res.json(runResultPayload(`ruby ${filePath}`, result));
        }

        if (ext === '.go') {
            const result = await runProcess('go', ['run', fullPath], { cwd: dirname(fullPath) });
            return res.json(runResultPayload(`go run ${filePath}`, result));
        }

        if (ext === '.c' || ext === '.cpp' || ext === '.cc' || ext === '.cxx') {
            const tempDir = await mkdtemp(join(os.tmpdir(), 'soupz-run-'));
            const binName = os.platform() === 'win32' ? 'run.exe' : 'run.out';
            const binaryPath = join(tempDir, binName);
            const compiler = ext === '.c' ? 'gcc' : 'g++';

            const compile = await runProcess(compiler, [fullPath, '-o', binaryPath], {
                cwd: dirname(fullPath),
                timeoutMs: 180000,
            });

            if (compile.exitCode !== 0 || compile.timedOut) {
                await rm(tempDir, { recursive: true, force: true }).catch(() => {});
                return res.json(runResultPayload(`${compiler} ${filePath} -o ${binName}`, compile, {
                    phase: 'compile',
                }));
            }

            const execute = await runProcess(binaryPath, [], {
                cwd: dirname(fullPath),
                timeoutMs: 180000,
            });
            await rm(tempDir, { recursive: true, force: true }).catch(() => {});

            return res.json(runResultPayload(`${compiler} ${filePath} -o ${binName} && ${binName}`, execute, {
                phase: 'execute',
                compileStdout: compile.stdout,
                compileStderr: compile.stderr,
            }));
        }

        return res.status(400).json({
            error: `Unsupported file type: ${ext || 'unknown'}`,
            supported: ['.js', '.mjs', '.cjs', '.py', '.sh', '.rb', '.go', '.c', '.cpp', '.cc', '.cxx'],
        });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to execute file' });
    }
});

// ─── Terminal session endpoints ───────────────────────────────────────────────

// AUTHENTICATED: Issue a new terminal session token (64-char hex, 30-min expiry).
// The caller should open a WebSocket, create a terminal, and pass this token as
// terminalToken in the create_terminal message to bind the PTY to this session.
app.post('/api/terminal/token', requireAuth, (req, res) => {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    terminalSessions.set(token, {
        createdAt: now,
        expiresAt: now + TERMINAL_SESSION_EXPIRY_MS,
        terminalId: null,
    });
    return res.json({ token, expiresIn: 1800 });
});

// PUBLIC: Validate a terminal session token without consuming it.
// Returns { valid: true, terminalId } or 401.
app.post('/api/terminal/validate', (req, res) => {
    const token = String(req.body?.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Missing token' });

    const session = terminalSessions.get(token);
    if (!session) return res.status(401).json({ valid: false, error: 'Unknown token' });
    if (Date.now() > session.expiresAt) {
        terminalSessions.delete(token);
        return res.status(401).json({ valid: false, error: 'Token expired' });
    }

    return res.json({ valid: true, terminalId: session.terminalId });
});

// PUBLIC: Write a command to the PTY associated with a terminal session token.
// Body: { token, command }  → writes command + "\n" to the PTY stdin.
app.post('/api/terminal/exec', (req, res) => {
    const token = String(req.body?.token || '').trim();
    const command = String(req.body?.command ?? '');

    if (!token) return res.status(400).json({ error: 'Missing token' });
    if (command === undefined || command === null) return res.status(400).json({ error: 'Missing command' });

    const session = terminalSessions.get(token);
    if (!session) return res.status(401).json({ error: 'Unknown terminal token' });
    if (Date.now() > session.expiresAt) {
        terminalSessions.delete(token);
        return res.status(401).json({ error: 'Terminal token expired' });
    }

    const terminalId = session.terminalId;
    if (terminalId === null || terminalId === undefined) {
        return res.status(409).json({ error: 'Terminal not yet associated with this token. Open a WebSocket and send create_terminal with this terminalToken first.' });
    }

    const terminal = terminals.get(terminalId);
    if (!terminal) return res.status(404).json({ error: 'Terminal not found or already closed' });
    if (!terminal.proc) return res.status(409).json({ error: 'Terminal process is not running' });

    try {
        terminal.proc.write(`${command}\n`);
        return res.json({ ok: true });
    } catch (err) {
        return res.status(500).json({ error: `Failed to write to terminal: ${err.message}` });
    }
});

// ─── Local command relay ──────────────────────────────────────────────────────

// POST /command — unified command endpoint for web IDE (no auth for local browser)
app.post('/command', (req, res) => {
    if (!isLocalRequest(req)) return res.status(403).json({ error: 'Command relay is local-only' });

    res.json({ ok: true, commandId: req.body.id || crypto.randomUUID() });
    // Commands are handled asynchronously and results pushed via WebSocket
});

// Both listeners share this public shell. Only ship Vite output, never the workspace.
const dashboard = join(PACKAGE_ROOT, 'packages/dashboard/build');
app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown API route' }));
app.get('*', (req, res) => {
    const path = req.params[0];
    if (/^\/api(?:\/|$)/i.test(path)) return res.status(404).json({ error: 'Unknown API route' });
    if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part.startsWith('.'))) {
        return res.sendStatus(404);
    }
    const asset = /^\/assets\/[\w.-]+$/.test(path);
    // External model code runs only in an opaque, sandboxed frame without daemon access.
    if (path === '/tts.html') {
        res.set('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' https://esm.sh https://cdn.jsdelivr.net; connect-src https://huggingface.co https://cdn-lfs.huggingface.co https://cas-bridge.xethub.hf.co https://cdn.jsdelivr.net https://esm.sh; worker-src blob:; frame-ancestors 'self'; base-uri 'none'");
        return res.sendFile('tts.html', { root: dashboard });
    }
    const manifest = path === '/manifest.json';
    if (!asset && !manifest && path !== '/index.html' && (extname(path) || path.startsWith('/assets/'))) {
        return res.sendStatus(404);
    }
    // Some browsers require an explicit WebSocket scheme even for same-origin sockets.
    const origin = [`http://localhost:${ctx.activePort}`, `http://127.0.0.1:${ctx.activePort}`,
        ...ctx.lanOrigins, ...getTunnelBaseUrls()].find(url => {
        try { return new URL(url).host === req.headers.host; } catch { return false; }
    });
    const socket = origin ? ' ' + new URL(origin).origin.replace(/^http/, 'ws') : '';
    res.set({
        'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'${socket}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    const file = asset || manifest ? path.slice(1) : 'index.html';
    res.sendFile(file, { root: dashboard, lastModified: asset, etag: asset }, err => {
        if (err && !res.headersSent) res.set('Cache-Control', 'no-store').sendStatus(404);
    });
});

// Express's default errors (including malformed JSON) expose local file paths.
app.use((err, req, res, next) => {
    if (res.headersSent || isLocalRequest(req)) return next(err);
    res.status(err.status || 500).json({ error: 'Request failed' });
});

// ─── WebSocket handler ────────────────────────────────────────────────────────

wss.on('connection', (ws, req) => {
    let wsAuthenticated = false;
    let wsToken = null;

    const isLocal = isLocalRequest(req);
    const clientIP = isLocal ? 'local' : req.socket.remoteAddress;

    const ipCount = (wsConnectionsPerIp.get(clientIP) || 0) + 1;
    if (ipCount > 20) {
        ws.close(1013, 'Too many connections');
        return;
    }
    wsConnectionsPerIp.set(clientIP, ipCount);

    ws._messageCount = 0;
    ws._messageCountResetTimer = setInterval(() => { ws._messageCount = 0; }, 1000);

    ws.on('close', () => {
        clearTimeout(authTimeout);
        const c = wsConnectionsPerIp.get(clientIP) || 1;
        if (c <= 1) wsConnectionsPerIp.delete(clientIP);
        else wsConnectionsPerIp.set(clientIP, c - 1);
        clearInterval(ws._messageCountResetTimer);
        for (const terminal of terminals.values()) {
            terminal.listeners.delete(ws);
        }
        authenticatedClients.delete(ws);
        console.log('  📱 Client disconnected');
    });

    ws._soupzAlive = true;
    ws.on('pong', () => { ws._soupzAlive = true; });

    const authTimeout = setTimeout(() => {
        if (!wsAuthenticated) {
            ws.send(JSON.stringify({ type: 'error', message: 'Authentication timeout. Send {type:"auth", token:"..."} within 10 seconds.' }));
            ws.close(4001, 'Auth timeout');
        }
    }, 10000);

    ws.on('message', (raw) => {
        if (typeof raw === 'string' && raw.length > 1024 * 1024) {
            ws.send(JSON.stringify({ type: 'error', message: 'Message too large (max 1MB)' }));
            return;
        }
        ws._messageCount++;
        if (ws._messageCount > 100) {
            ws.send(JSON.stringify({ type: 'error', message: 'Rate limited (max 100 msg/sec)' }));
            return;
        }
        try {
            const msg = JSON.parse(raw);

            if (!wsAuthenticated) {
                if (msg.type === 'auth') {
                    if (isLocal) {
                        wsAuthenticated = true;
                        wsToken = 'local-dev-token';
                        authenticatedClients.add(ws);
                        clearTimeout(authTimeout);
                        ws.send(JSON.stringify({
                            type: 'auth_success',
                            hostname: os.hostname(),
                            health: getSystemHealth(),
                        }));
                        console.log(`  💻 Local dashboard terminal authenticated automatically`);
                        return;
                    }

                    if (msg.token && isValidSession(msg.token)) {
                        wsAuthenticated = true;
                        wsToken = msg.token;
                        authenticatedClients.add(ws);
                        clearTimeout(authTimeout);

                        const session = activeSessions.get(msg.token);
                        if (session && msg.clientType) session.clientType = msg.clientType;

                        ws.send(JSON.stringify({
                            type: 'auth_success',
                            hostname: os.hostname(),
                            health: getSystemHealth(),
                        }));
                        console.log(`  📱 ${msg.clientType || 'Client'} authenticated`);
                        return;
                    }

                    if (msg.code) {
                        const { token, limited } = tryPairingCode(req, msg.code);
                        if (limited) {
                            ws.send(JSON.stringify({ type: 'auth_failed', message: 'Too many pairing attempts' }));
                            return;
                        }
                        if (token) {
                            wsAuthenticated = true;
                            wsToken = token;
                            authenticatedClients.add(ws);
                            clearTimeout(authTimeout);

                            const session = activeSessions.get(token);
                            if (session && msg.clientType) session.clientType = msg.clientType;

                            ws.send(JSON.stringify({
                                type: 'auth_success',
                                token,
                                hostname: os.hostname(),
                                health: getSystemHealth(),
                            }));
                            console.log(`  📱 ${msg.clientType || 'Client'} paired and authenticated (code: ${msg.code})`);
                            return;
                        }
                    }

                    ws.send(JSON.stringify({ type: 'auth_failed', message: 'Invalid token or pairing code' }));
                    return;
                }
                ws.send(JSON.stringify({ type: 'error', message: 'Must authenticate first. Send {type:"auth", token:"..."} or {type:"auth", code:"12345678"}' }));
                return;
            }

            switch (msg.type) {
                case 'subscribe': {
                    const terminal = terminals.get(msg.terminalId);
                    if (terminal) {
                        terminal.listeners.add(ws);
                        ws.send(JSON.stringify({
                            type: 'history',
                            terminalId: msg.terminalId,
                            data: terminal.buffer.join(''),
                        }));
                    }
                    break;
                }

                case 'input': {
                    const terminal = terminals.get(msg.terminalId);
                    if (terminal?.proc) {
                        terminal.proc.write(msg.data);
                    }
                    break;
                }

                case 'resize': {
                    const terminal = terminals.get(msg.terminalId);
                    if (terminal?.proc && msg.cols && msg.rows) {
                        terminal.proc.resize(msg.cols, msg.rows);
                    }
                    break;
                }

                case 'health': {
                    ws.send(JSON.stringify({ type: 'health', data: getSystemHealth() }));
                    break;
                }

                case 'create_terminal': {
                    if (!pty) {
                        ws.send(JSON.stringify({ type: 'error', message: 'Terminal unavailable (node-pty not installed)' }));
                        break;
                    }
                    if (terminals.size >= MAX_TERMINALS) {
                        ws.send(JSON.stringify({ type: 'error', message: `Maximum ${MAX_TERMINALS} terminals allowed` }));
                        break;
                    }
                    const id = nextTerminalId();
                    const shell = process.env.SHELL || (os.platform() === 'win32' ? 'powershell.exe' : 'bash');
                    const proc = pty.spawn(shell, [], {
                        name: 'xterm-256color',
                        cols: msg.cols || 80,
                        rows: msg.rows || 24,
                        cwd: msg.cwd || REPO_ROOT,
                        env: process.env,
                    });
                    const terminal = { id, proc, buffer: [], listeners: new Set([ws]), createdAt: Date.now(), lastActivity: Date.now() };

                    proc.onData((data) => {
                        terminal.buffer.push(data);
                        terminal.lastActivity = Date.now();
                        if (terminal.buffer.length > TERMINAL_BUFFER_MAX_LINES) terminal.buffer = terminal.buffer.slice(-TERMINAL_BUFFER_MAX_LINES);
                        for (const listener of terminal.listeners) {
                            listener.send(JSON.stringify({ type: 'output', terminalId: id, data }));
                        }
                    });

                    proc.onExit(({ exitCode }) => {
                        for (const listener of terminal.listeners) {
                            listener.send(JSON.stringify({ type: 'exit', terminalId: id, code: exitCode }));
                        }
                        terminals.delete(id);
                    });

                    terminals.set(id, terminal);

                    // If the client passed a terminalToken, bind this PTY's id to that session.
                    const terminalToken = String(msg.terminalToken || '').trim();
                    if (terminalToken) {
                        const tSession = terminalSessions.get(terminalToken);
                        if (tSession && Date.now() <= tSession.expiresAt) {
                            tSession.terminalId = id;
                        }
                    }

                    ws.send(JSON.stringify({ type: 'terminal_created', terminalId: id, pid: proc.pid }));
                    break;
                }

                case 'kill_terminal': {
                    terminateTerminal(msg.terminalId);
                    break;
                }

                case 'screenshot_captured': {
                    const size = msg.dataUrl ? Math.round(msg.dataUrl.length / 1024) : 0;
                    console.log(`  📸 Screenshot received from browser (${size}KB)`);
                    for (const client of wss.clients) {
                        if (client !== ws && client.readyState === 1 && authenticatedClients.has(client)) {
                            client.send(JSON.stringify({
                                type: 'browser_vision',
                                dataUrl: msg.dataUrl,
                                url: msg.url,
                                title: msg.title,
                                requestId: msg.requestId,
                            }));
                        }
                    }
                    break;
                }

                case 'dom_data':
                case 'page_summary':
                case 'visible_text':
                case 'element_info': {
                    for (const client of wss.clients) {
                        if (client !== ws && client.readyState === 1 && authenticatedClients.has(client)) {
                            client.send(JSON.stringify(msg));
                        }
                    }
                    break;
                }

                case 'logout': {
                    if (wsToken) revokeSession(wsToken);
                    ws.send(JSON.stringify({ type: 'logged_out' }));
                    ws.close(1000, 'Logged out');
                    break;
                }

                case 'ping': {
                    ws.send(JSON.stringify({ type: 'pong' }));
                    break;
                }
            }
        } catch (err) {
            ws.send(JSON.stringify({ type: 'error', message: err.message }));
        }
    });
});

// ─── Service intervals ────────────────────────────────────────────────────────

function startCoreIntervals() {
    if (!ctx.healthBroadcastInterval) {
        ctx.healthBroadcastInterval = setInterval(() => {
            const health = getSystemHealth();
            for (const client of wss.clients) {
                if (client.readyState === 1 && authenticatedClients.has(client)) {
                    client.send(JSON.stringify({ type: 'health', data: health }));
                }
            }
        }, 5000);
        ctx.healthBroadcastInterval.unref?.();
    }

    if (!ctx.sessionCleanupInterval) {
        ctx.sessionCleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [token, session] of activeSessions) {
                if (now - session.createdAt > SESSION_EXPIRY_MS) {
                    activeSessions.delete(token);
                }
            }
        }, 60000);
        ctx.sessionCleanupInterval.unref?.();
    }

    if (!ctx.orderCleanupInterval) {
        ctx.orderCleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [id, order] of orders) {
                if (order.status !== 'running' && order.status !== 'pending' && order.status !== 'queued') {
                    const refTime = order.finishedAt ? new Date(order.finishedAt).getTime() : (order.createdAt ? new Date(order.createdAt).getTime() : 0);
                    if (now - refTime > ORDER_MAX_AGE_MS) {
                        orders.delete(id);
                    }
                }
            }
        }, 5 * 60 * 1000);
        ctx.orderCleanupInterval.unref?.();
    }

    if (!ctx.terminalOrphanInterval) {
        ctx.terminalOrphanInterval = setInterval(() => {
            const now = Date.now();
            for (const [id, terminal] of terminals) {
                if (terminal.listeners.size === 0 && now - (terminal.lastActivity || terminal.createdAt || 0) > TERMINAL_ORPHAN_TIMEOUT_MS) {
                    terminal.proc?.kill();
                    terminals.delete(id);
                }
            }
        }, 60000);
        ctx.terminalOrphanInterval.unref?.();
    }
}

function stopCoreIntervals() {
    if (ctx.healthBroadcastInterval) clearInterval(ctx.healthBroadcastInterval);
    if (ctx.sessionCleanupInterval) clearInterval(ctx.sessionCleanupInterval);
    if (ctx.heartbeatInterval) clearInterval(ctx.heartbeatInterval);
    if (ctx.orderCleanupInterval) clearInterval(ctx.orderCleanupInterval);
    if (ctx.terminalOrphanInterval) clearInterval(ctx.terminalOrphanInterval);
    ctx.healthBroadcastInterval = null;
    ctx.sessionCleanupInterval = null;
    ctx.heartbeatInterval = null;
    ctx.orderCleanupInterval = null;
    ctx.terminalOrphanInterval = null;
}

// ─── Database maintenance ─────────────────────────────────────────────────────

async function runDatabaseCleanup() {
    if (!supabase) return;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    try {
        console.log(`  🧹 Running 30-day database cleanup (before ${thirtyDaysAgo})...`);

        await supabase
            .from('soupz_commands')
            .delete()
            .lt('created_at', thirtyDaysAgo);

        await supabase
            .from('soupz_pairing')
            .delete()
            .lt('expires_at', new Date().toISOString());

        console.log(`  ✔ Cleanup complete. Removed old records.`);
    } catch (err) {
        console.error('  ✖ Database cleanup failed:', err.message);
    }
}

function startDatabaseMaintenance() {
    if (!ctx.dbCleanupInterval) {
        ctx.dbCleanupInterval = setInterval(runDatabaseCleanup, 24 * 60 * 60 * 1000);
        ctx.dbCleanupInterval.unref?.();
    }
    runDatabaseCleanup();
}

function stopDatabaseMaintenance() {
    if (ctx.dbCleanupInterval) clearInterval(ctx.dbCleanupInterval);
    ctx.dbCleanupInterval = null;
}

// ─── Machine registration and shadow sync ─────────────────────────────────────

async function registerMachine() {
    if (!supabase) return;
    const machineId = os.hostname();
    try {
        await supabase.from('soupz_machines').upsert({
            id: machineId,
            name: machineId,
            last_seen: new Date().toISOString(),
            status: 'online',
            version: '0.3.0'
        });
    } catch (err) {
        console.error('  ✖ Machine registration failed:', err.message);
    }
}

async function runShadowSync() {
    if (!supabase) return;
    const root = REPO_ROOT;
    if (root === os.homedir()) return;
    try {
        let branch = 'main';
        let headSha = '';
        try {
            branch = execSync('git branch --show-current', { cwd: root, stdio: 'pipe', timeout: 2000 }).toString().trim() || 'main';
            headSha = execSync('git rev-parse HEAD', { cwd: root, stdio: 'pipe', timeout: 2000 }).toString().trim();
        } catch {}

        const out = execSync('git status --porcelain', { cwd: root, stdio: 'pipe', timeout: 3000 }).toString();
        const dirtyFiles = out.split('\n').filter(Boolean).map(l => ({
            status: l.slice(0, 2).trim(),
            path: l.slice(3).trim(),
        }));

        await supabase.from('soupz_shadow_manifest').upsert({
            machine_id: os.hostname(),
            branch_name: branch,
            head_sha: headSha,
            dirty_files: dirtyFiles,
            last_sync: new Date().toISOString()
        }, { onConflict: 'machine_id' });

    } catch {
        // Silently fail sync
    }
}

// ─── Supabase command listener ────────────────────────────────────────────────

async function startCommandListener() {
    if (!supabase || ctx.commandListenerChannel) return;

    try {
        const { data: pending, error } = await supabase
            .from('soupz_commands')
            .select('*')
            .eq('status', 'pending')
            .order('created_at', { ascending: true })
            .limit(20);

        if (error && error.code === '42P01') {
            console.error('\n  ✖ Supabase tables not found.');
            console.log('  Run: soupz-cli sync to setup your database.\n');
            return;
        }

        for (const cmd of pending || []) {
            executeCommand(cmd).catch(() => {});
        }
    } catch {
        // Silently fail if DB is not ready
    }

    ctx.commandListenerChannel = supabase
        .channel('soupz_cmd_listener')
        .on('postgres_changes', {
            event: 'INSERT',
            schema: 'public',
            table: 'soupz_commands',
        }, (payload) => {
            executeCommand(payload.new).catch(() => {});
        })
        .subscribe();
}

function stopCommandListener() {
    if (!supabase || !ctx.commandListenerChannel) return;
    try {
        supabase.removeChannel(ctx.commandListenerChannel);
    } catch {}
    try {
        ctx.commandListenerChannel.unsubscribe();
    } catch {}
    ctx.commandListenerChannel = null;
}

// ─── Runtime services ─────────────────────────────────────────────────────────

function startRuntimeServices() {
    if (ctx.runtimeServicesStarted) return;
    ctx.runtimeServicesStarted = true;
    startCoreIntervals();
    startDatabaseMaintenance();
    startFileWatcher();
    startCommandListener().catch(() => {});
}

function stopRuntimeServices() {
    if (!ctx.runtimeServicesStarted) return;
    ctx.runtimeServicesStarted = false;
    stopCoreIntervals();
    stopDatabaseMaintenance();
    stopFileWatcher();
    stopCommandListener();
}

// ─── Execute command (Supabase relay) ────────────────────────────────────────

async function executeCommand(cmd) {
    const { id, type, payload = {}, user_id } = cmd;

    await supabase.from('soupz_commands').update({ status: 'running' }).eq('id', id);

    let result;
    try {
        switch (type) {
            case 'FILE_TREE': {
                const root = resolve(payload.path || process.cwd());
                const tree = await buildFileTree(root, root);
                let changedFiles = [];
                try {
                    const out = execSync('git status --porcelain', { cwd: root, stdio: 'pipe', timeout: 3000 }).toString();
                    changedFiles = out.split('\n').map((line) => line.trimEnd()).filter(Boolean);
                } catch { /* not a git repo */ }
                result = { tree, changedFiles };
                break;
            }

            case 'FILE_READ': {
                const root = resolve(payload.root || process.cwd());
                const filePath = resolve(root, payload.path || '');
                if (!filePath.startsWith(root)) throw new Error('Access denied');
                const fileStats = await stat(filePath);
                if (fileStats.size > MAX_FILE_SIZE) throw new Error('File too large for editor');
                const content = await readFile(filePath, 'utf8');
                result = { content, path: payload.path };
                break;
            }

            case 'FILE_WRITE': {
                const root = resolve(payload.root || process.cwd());
                const filePath = resolve(root, payload.path || '');
                if (!filePath.startsWith(root)) throw new Error('Access denied');
                await writeFile(filePath, payload.content || '', 'utf8');
                result = { ok: true };
                break;
            }

            case 'GIT_STATUS': {
                const cwd = payload.path || REPO_ROOT;
                const out = execSync('git status --porcelain', { cwd, timeout: 5000 }).toString();
                const lines = out.split('\n').map((l) => l.trimEnd()).filter(Boolean);
                const staged = new Map();
                const unstaged = new Map();
                const files = new Map();

                const normalizePorcelainPath = (path = '') => {
                    const cleaned = String(path || '').trim();
                    if (!cleaned) return '';
                    if (cleaned.includes('->')) {
                        const parts = cleaned.split('->');
                        return parts[parts.length - 1].trim();
                    }
                    return cleaned;
                };

                const upsert = (map, path, type) => {
                    if (!path) return;
                    map.set(path, { path, type: type || 'M' });
                };

                lines.forEach((line) => {
                    const statusCode = line.slice(0, 2);
                    const path = normalizePorcelainPath(line.slice(3).trim());
                    const indexStatus = statusCode[0];
                    const workTreeStatus = statusCode[1];
                    if (indexStatus !== ' ' && indexStatus !== '?') upsert(staged, path, indexStatus);
                    if (workTreeStatus !== ' ' && workTreeStatus !== '?') upsert(unstaged, path, workTreeStatus);
                    if (statusCode === '??') upsert(unstaged, path, 'U');

                    const unifiedType = statusCode === '??'
                        ? 'U'
                        : (workTreeStatus !== ' ' && workTreeStatus !== '?')
                            ? workTreeStatus
                            : (indexStatus !== ' ' && indexStatus !== '?')
                                ? indexStatus
                                : 'M';
                    upsert(files, path, unifiedType);
                });
                let branch = 'main';
                try { branch = execSync('git branch --show-current', { cwd, timeout: 2000 }).toString().trim() || 'main'; } catch {}
                result = {
                    staged: Array.from(staged.values()),
                    unstaged: Array.from(unstaged.values()),
                    files: Array.from(files.values()),
                    branch,
                    porcelain: lines,
                };
                break;
            }

            case 'GIT_DIFF': {
                const cwd = payload.root || REPO_ROOT;
                const escaped = (payload.path || '').replace(/"/g, '\\"');
                const diff = execSync(`git diff -- "${escaped}"`, { cwd, timeout: 5000 }).toString();
                result = { diff, path: payload.path };
                break;
            }

            case 'GIT_STAGE': {
                const cwd = payload.root || REPO_ROOT;
                execSync(`git add -- "${(payload.path || '').replace(/"/g, '\\"')}"`, { cwd, timeout: 5000 });
                result = { ok: true };
                break;
            }

            case 'GIT_COMMIT': {
                const cwd = payload.root || REPO_ROOT;
                execSync(`git commit -m ${JSON.stringify(payload.message || 'Update')}`, { cwd, timeout: 10000 });
                result = { ok: true };
                break;
            }

            case 'GIT_PUSH': {
                const cwd = payload.root || REPO_ROOT;
                execSync('git push', { cwd, timeout: 30000 });
                result = { ok: true };
                break;
            }

            case 'RUN_FILE': {
                const { path: filePath, root } = payload;
                const cwd = root || REPO_ROOT || process.cwd();
                const ext = extname(filePath).toLowerCase();
                let cmdStr = '';
                if (ext === '.js') cmdStr = 'node';
                else if (ext === '.py') cmdStr = 'python3';
                else if (ext === '.sh') cmdStr = 'bash';
                result = { ok: true, command: `${cmdStr} ${filePath}`.trim() };
                break;
            }

            case 'AGENT_PROMPT': {
                let resolvedAgentId = payload.agentId;
                if (resolvedAgentId === 'auto') {
                    const agentBinaryMap = {
                        'claude-code': 'claude',
                        gemini: 'gemini',
                        codex: 'gh',
                        copilot: 'gh',
                    };
                    const available = ['claude-code', 'gemini', 'codex', 'copilot'].filter(id => {
                        try {
                            execSync(`which ${agentBinaryMap[id] || id}`, { timeout: 1000 });
                            return true;
                        }
                        catch { return false; }
                    });
                    resolvedAgentId = await selectAgent(payload.prompt, available);
                }
                result = await runAgentPrompt({ ...payload, agentId: resolvedAgentId }, id, user_id);
                break;
            }

            default:
                throw new Error(`Unknown command: ${type}`);
        }

        await supabase.from('soupz_responses').insert({
            command_id: id,
            user_id,
            type,
            result,
            status: 'success',
            created_at: new Date().toISOString(),
        });
        await supabase.from('soupz_commands').update({ status: 'done' }).eq('id', id);
    } catch (err) {
        await supabase.from('soupz_responses').insert({
            command_id: id,
            user_id,
            type,
            result: { error: err.message },
            status: 'error',
            created_at: new Date().toISOString(),
        });
        await supabase.from('soupz_commands').update({ status: 'error' }).eq('id', id);
    }
}

async function runAgentPrompt({ prompt, agentId = 'auto', mode, cwd: workDir }, commandId, userId) {
    if (commandId) registerFleet(commandId, agentId, prompt);

    return new Promise((resolve) => {
        const args = [CLI_ENTRY];
        if (agentId && agentId !== 'auto') {
            args.push('ask', agentId, prompt);
        } else {
            args.push('run', prompt);
        }

        const child = spawn(process.execPath, args, {
            cwd: workDir || REPO_ROOT,
            env: process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        let fullOutput = '';
        let stderr = '';

        child.stdout?.on('data', async (d) => {
            const chunk = d.toString();
            fullOutput += chunk;
            if (supabase && commandId) {
                try {
                    await supabase.from('soupz_output_chunks').insert({
                        order_id: commandId,
                        chunk,
                        created_at: new Date().toISOString(),
                    });
                } catch { /* ignore chunk insert errors */ }
            }
        });

        child.stderr?.on('data', (d) => { stderr += d.toString(); });

        child.on('close', (code) => {
            if (commandId) unregisterFleet(commandId);
            resolve({ output: fullOutput.trim() || stderr.trim(), exitCode: code });
        });
        child.on('error', (err) => {
            if (commandId) unregisterFleet(commandId);
            resolve({ error: err.message, exitCode: 1 });
        });
    });
}

// ─── Server bootstrap ─────────────────────────────────────────────────────────

/**
 * Shut the daemon down, releasing every handle that would otherwise keep the
 * host process alive.
 *
 * The old `stop()` did `server.close()` and nothing else, and returned
 * `undefined` — so `await handle.stop()` continued immediately. Three separate
 * things then survived shutdown:
 *
 *   1. Spawned agent child processes from in-flight orders. This is the one
 *      that actually stranded the test suite: a live ChildProcess (plus its
 *      stdio sockets) keeps the Node event loop alive forever, so the vitest
 *      worker never exited and kept port 17533 bound. The next `npm test` hit
 *      EADDRINUSE, got a null handle back, and every test in the file failed.
 *   2. node-pty terminal processes.
 *   3. Upgraded WebSocket sockets and pooled keep-alive HTTP sockets, which
 *      hold `server.close()` pending indefinitely.
 */
function stopServer() {
    clearInterval(ctx.codeRefreshTimer);
    ctx.codeRefreshTimer = null;
    ctx.codeRefreshCallback = null;
    ctx.lanOrigins.clear();
    stopRuntimeServices();

    // Reap spawned agent processes. Without this the event loop never drains.
    for (const [orderId, runtime] of orderRuntimes) {
        try {
            cancelOrderChildren(orders.get(orderId), runtime, 'daemon_shutdown');
        } catch { /* best effort — keep tearing down */ }
    }
    orderRuntimes.clear();

    // Reap PTY terminals.
    for (const terminalId of [...terminals.keys()]) {
        try { terminateTerminal(terminalId); } catch { /* already gone */ }
    }

    return new Promise((resolve) => {
        const listeners = [server, tunnelServer].filter(listener => listener.listening);
        if (!listeners.length) {
            resolve();
            return;
        }

        let settled = false;
        let guard;
        const done = () => {
            if (settled) return;
            settled = true;
            clearTimeout(guard);
            resolve();
        };

        // Upgraded WebSocket sockets hold the server open indefinitely. Drop
        // them before closing both listeners. Keep wss reusable on restart.
        for (const client of wss.clients) {
            try { client.terminate(); } catch { /* already gone */ }
        }

        let pending = listeners.length;
        for (const listener of listeners) {
            listener.close(() => { if (--pending === 0) done(); });
            listener.closeAllConnections?.();
        }

        // Shutdown must never hang a caller, even if a socket refuses to die.
        guard = setTimeout(done, 5000);
        guard.unref?.();
    });
}

export function startRemoteServer(port = DEFAULT_PORT, opts = {}) {
    ctx.silentMode = !!opts.silent;
    ctx.webappBaseUrl = opts.webapp || process.env.SOUPZ_APP_URL || null;
    return new Promise((resolve, reject) => {
        // Bind to loopback by default. This daemon exposes shell and filesystem
        // access, so listening on every interface hands it to everyone on the
        // network — college wifi, a cafe, a hotel. Set SOUPZ_BIND_HOST=0.0.0.0
        // to opt into direct LAN pairing on a network you actually trust; the
        // Supabase relay path keeps working either way.
        const bindHost = opts.lan ? '0.0.0.0' : process.env.SOUPZ_BIND_HOST || '127.0.0.1';

        // `server` is a module-level singleton, so an `.on('error')` added per
        // call would accumulate across repeated start/stop cycles.
        const onListenError = (err) => {
            server.removeListener('listening', onListening);
            if (err.code === 'EADDRINUSE') {
                resolve(null);
            } else {
                reject(err);
            }
        };
        server.once('error', onListenError);

        const onListening = async () => {
            server.removeListener('error', onListenError);
            port = server.address().port;
            ctx.activePort = port;
            let tunnelPort;
            try {
                tunnelServer.listen(0, '127.0.0.1');
                await once(tunnelServer, 'listening');
                tunnelPort = tunnelServer.address().port;
                // Publish the public URL before registering the first pairing code.
                await opts.startTunnel?.(tunnelPort);
            } catch (err) {
                await stopServer();
                reject(err);
                return;
            }
            const localIPs = getLocalIPs();
            ctx.lanOrigins = new Set(localIPs
                .filter(ip => !ip.includes(':') && (bindHost === '0.0.0.0' || bindHost === '::' || bindHost === ip))
                .map(ip => new URL(`http://${ip}:${port}`).origin));
            await startCodeAutoRefresh();
            startRuntimeServices();
            // Model probing can be slow on machines with many CLIs; skip it in silent/test runs.
            if (!opts.silent && process.env.SOUPZ_DISABLE_MODEL_BOOT_DISCOVERY !== '1') {
                setTimeout(() => {
                    discoverAllModels().catch(() => {});
                }, 15000);
            }

            ctx.heartbeatInterval = setInterval(() => {
                wss.clients.forEach(ws => {
                    if (ws._soupzAlive === false) {
                        ws.terminate();
                        return;
                    }
                    ws._soupzAlive = false;
                    ws.ping();
                });
            }, 30000);

            if (!ctx.silentMode) {
                console.log(`\n  \x1b[32m● Soupz running\x1b[0m  http://localhost:${port}\n`);
            }

            const handle = {
                server, wss, port, tunnelPort, localIPs,
                getCode: getCurrentPairingSnapshot,
                getConnections,
                onCodeRefresh: (cb) => { ctx.codeRefreshCallback = cb; },
                // Returns a promise; await it to know the port is free again.
                stop: stopServer,
            };
            resolve(handle);
        };
        server.listen(port, bindHost, onListening);
    });
}

// ─── Direct run ───────────────────────────────────────────────────────────────

const isDirectRun = process.argv[1]?.endsWith('index.js') || process.argv[1]?.includes('remote-server');
if (isDirectRun) {
    const port = process.env.SOUPZ_REMOTE_PORT || DEFAULT_PORT;
    startRemoteServer(port);
}
