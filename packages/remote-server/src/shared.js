import { getAgentRuntimeReadiness, noReadyMessage, priority, resolveAgentBinary, tools } from '../../../src/agents/runtime.js';
import { selectAgent } from '../../../src/agents/routing.js';
export { explainAgentSelection, selectAgent } from '../../../src/agents/routing.js';
export { getAgentRuntimeReadiness, resolveAgentBinary };

// shared.js — shared state, infrastructure, and cross-cutting utilities
// All modules import from here. This file does NOT import from any module file.

import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, join, resolve, relative } from 'path';
import { createClient } from '@supabase/supabase-js';
import os from 'os';
import { execSync, spawn } from 'child_process';

// node-pty is optional — terminal feature won't work if not installed
let pty = null;
try {
    const require = createRequire(import.meta.url);
    pty = require('node-pty');
} catch { /* terminal feature unavailable */ }
export { pty };

// ─── Paths ───────────────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const PACKAGE_ROOT = resolve(__dirname, '../../../');
export const REPO_ROOT = process.cwd();
export const CLI_ENTRY = join(PACKAGE_ROOT, 'bin/soupz.js');

// ─── Supabase ─────────────────────────────────────────────────────────────────

export const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
export const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
export const SUPABASE_TABLE = process.env.SOUPZ_SUPABASE_ORDERS_TABLE || 'soupz_orders';
export const supabase = SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
    : null;

// ─── Infrastructure ───────────────────────────────────────────────────────────

export const DEFAULT_PORT = 7070;
export const app = express();

// ─── Origin allowlist ─────────────────────────────────────────────────────────
// This daemon has shell and filesystem access to the user's machine, so a web
// page is a hostile caller by default. `Allow-Origin: *` combined with the
// localhost bypass in requireAuth meant any site the user visited could drive
// it. A request with no Origin header is a non-browser caller (curl, the CLI,
// a native client) and still has to pass the normal token check.
export const ALLOWED_ORIGINS = new Set([
    'https://soupz.vercel.app',
    'http://localhost:7534', 'http://127.0.0.1:7534',   // dashboard dev server
    'http://localhost:5173', 'http://127.0.0.1:5173',   // vite default
    ...(process.env.SOUPZ_APP_URL ? [process.env.SOUPZ_APP_URL.replace(/\/+$/, '')] : []),
    ...(process.env.SOUPZ_ALLOWED_ORIGINS || '')
        .split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean),
]);

export function isAllowedOrigin(origin, allowTunnels = true) {
    if (!origin) return true;                       // non-browser caller
    if (ALLOWED_ORIGINS.has(origin)) return true;
    if (['localhost', '127.0.0.1', '[::1]'].some(host =>
        origin === new URL(`http://${host}:${ctx.activePort}`).origin)) return true;
    if (!allowTunnels) return false;
    if (ctx.lanOrigins.has(origin)) return true;
    return [...getTunnelBaseUrls(), ctx.webTunnelUrl, ctx.webappBaseUrl].some(target => {
        if (!target) return false;
        try {
            const url = new URL(target);
            return /^https?:$/.test(url.protocol) && url.origin === origin;
        } catch { return false; }
    });
}

// Apply middleware BEFORE any module registers routes
app.use((req, res, next) => {
    const origin = req.headers.origin;
    res.header('Vary', 'Origin');
    res.header('Cache-Control', 'no-store');
    if (origin) {
        if (!isAllowedOrigin(origin)) {
            return res.status(403).json({ error: 'Origin not allowed' });
        }
        res.header('Access-Control-Allow-Origin', origin);
    }
    res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, X-Soupz-Token');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

app.use(express.json());

export const server = createServer(app);
export const tunnelServer = createServer(app);
// WebSocket upgrades are NOT covered by CORS — the browser will happily open a
// socket cross-origin. Without verifyClient, any page could stream from here.
export const wss = new WebSocketServer({
    noServer: true,
    verifyClient: ({ origin }) => isAllowedOrigin(origin),
});
for (const listener of [server, tunnelServer]) {
    listener.on('upgrade', (req, socket, head) => {
        wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
    });
}
wss.on('error', () => {}); // Suppress WSS errors (EADDRINUSE handled on server)

// ─── Mutable runtime state (use ctx.* for cross-module mutable primitives) ───

export const ctx = {
    // Set by startRemoteServer; read by pairing + health
    activePort: DEFAULT_PORT,
    silentMode: false,
    webappBaseUrl: process.env.SOUPZ_APP_URL || null,
    lanOrigins: new Set(),
    webTunnelUrl: null,
    // Managed by pairing.js
    currentPairingCode: null,
    codeRefreshTimer: null,
    codeRefreshCallback: null,
    // Service intervals (managed by index.js)
    healthBroadcastInterval: null,
    sessionCleanupInterval: null,
    dbCleanupInterval: null,
    orderCleanupInterval: null,
    terminalOrphanInterval: null,
    heartbeatInterval: null,
    // File watcher (managed by filesystem.js)
    fileWatcherAbortController: null,
    fileWatcherTask: null,
    // Command listener (managed by index.js)
    commandListenerChannel: null,
    // Runtime services flag (managed by index.js)
    runtimeServicesStarted: false,
};

// ─── Session / pairing state ──────────────────────────────────────────────────

// Active pairing codes: { code: { token, createdAt, expiresAt } }
export const pairingCodes = new Map();
// Active sessions: { token: { createdAt, lastSeen, clientType } }
export const activeSessions = new Map();
// Authenticated WebSocket clients
export const authenticatedClients = new WeakSet();

export const SESSION_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

// Terminal sessions: { token: { createdAt, expiresAt, terminalId } }
// Issued by POST /api/terminal/token; used by POST /api/terminal/exec to write to a PTY.
export const terminalSessions = new Map();
export const TERMINAL_SESSION_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes

// ─── Tunnel URLs ──────────────────────────────────────────────────────────────

export const runtimeTunnelBaseUrls = new Set();

// ─── Terminal state ───────────────────────────────────────────────────────────

export const MAX_TERMINALS = 5;
export const TERMINAL_BUFFER_MAX_LINES = 10000;
export const TERMINAL_ORPHAN_TIMEOUT_MS = 5 * 60 * 1000;
export const terminals = new Map();
let terminalCounter = 0;
export function nextTerminalId() { return ++terminalCounter; }

// ─── Fleet state ──────────────────────────────────────────────────────────────

// Track active parallel processes (Fleet)
export const activeFleet = new Map(); // commandId -> { agent, prompt, startTime }

// ─── WebSocket connection tracking ───────────────────────────────────────────

export const wsConnectionsPerIp = new Map(); // ip -> count

// ─── Order state ─────────────────────────────────────────────────────────────

export const WEB_AGENT_ALIASES = new Map([
    ['soupz-workflow', 'soupz-soupz'],
    ['codex-cli', 'codex'],
    ['openai-codex', 'codex'],
    ['gqt', 'codex'],
    ['gpt', 'codex'],
    ['code-kito', 'kiro'],
    ['code-kito-cli', 'kiro'],
    ['kito', 'kiro'],
]);

// In-memory order tracking for web dashboard workflow
export const orders = new Map();
let orderCounter = 0;
export function nextOrderId() { return `ord_${++orderCounter}`; }

export const orderRuntimes = new Map(); // orderId -> runtime metadata and child processes
export const ORDER_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour
export const orderMetrics = { total: 0, completed: 0, failed: 0, totalDurationMs: 0, byAgent: {} };

// ─── File cache ───────────────────────────────────────────────────────────────

export const fileCache = new Map(); // path -> { content, size, cachedAt }
export const FILE_CACHE_MAX_SIZE = 5 * 1024 * 1024; // 5MB total
export const FILE_CACHE_MAX_ENTRIES = 50;
export const MAX_FILE_SIZE = 1024 * 1024; // 1MB max for editor
export const IGNORED_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '__pycache__', '.DS_Store']);
let fileCacheTotalSize = 0;

// ─── Order concurrency limits ─────────────────────────────────────────────────

export const MAX_CONCURRENT_ORDERS = 5;
export const pendingOrderQueue = [];

// ─── Order processing constants ───────────────────────────────────────────────

export const WORKER_STALL_MS = Math.max(10000, Number.parseInt(process.env.SOUPZ_WORKER_STALL_MS || '45000', 10) || 45000);

export function resolveTimeoutMs(value, fallbackMs = 0) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return Math.max(0, fallbackMs);
    return Math.max(0, parsed);
}

export const DEEP_INPUT_TIMEOUT_MS = Math.max(15000, resolveTimeoutMs(process.env.SOUPZ_DEEP_INPUT_TIMEOUT_MS, 90000));
export const DEEP_WORKER_TIMEOUT_MS = Math.max(30000, resolveTimeoutMs(process.env.SOUPZ_DEEP_WORKER_TIMEOUT_MS, 180000));
export const DEEP_SYNTHESIS_TIMEOUT_MS = resolveTimeoutMs(process.env.SOUPZ_DEEP_SYNTHESIS_TIMEOUT_MS, 0);
export const DEEP_NESTED_ENABLED_DEFAULT = process.env.SOUPZ_DEEP_NESTED_DEFAULT === 'true';
export const DEEP_NESTED_MAX_PARENTS = Math.max(1, Number.parseInt(process.env.SOUPZ_DEEP_NESTED_MAX_PARENTS || '3', 10) || 3);
export const DEEP_NESTED_SUBAGENTS_PER_PARENT = Math.max(1, Number.parseInt(process.env.SOUPZ_DEEP_NESTED_SUBAGENTS_PER_PARENT || '2', 10) || 2);
export const DEEP_NESTED_TIMEOUT_MS = Math.max(5000, Number.parseInt(process.env.SOUPZ_DEEP_NESTED_TIMEOUT_MS || '45000', 10) || 45000);
export const DEEP_NESTED_SYNTH_TIMEOUT_MS = Math.max(10000, Number.parseInt(process.env.SOUPZ_DEEP_NESTED_SYNTH_TIMEOUT_MS || '60000', 10) || 60000);
export const ORDER_EVENT_RING_MAX = Math.max(500, Number.parseInt(process.env.SOUPZ_ORDER_EVENT_RING_MAX || '2000', 10) || 2000);
export const ORDER_LANE_RING_MAX = Math.max(4000, Number.parseInt(process.env.SOUPZ_ORDER_LANE_RING_MAX || '20000', 10) || 20000);
export const OUTPUT_DELTA_EVENT_MIN_MS = Math.max(0, Number.parseInt(process.env.SOUPZ_OUTPUT_DELTA_EVENT_MIN_MS || '250', 10) || 250);
export const ORDER_STREAM_CHUNK_MAX = Math.max(512, Number.parseInt(process.env.SOUPZ_STREAM_CHUNK_MAX || '4096', 10) || 4096);

// ─── Agent constants ──────────────────────────────────────────────────────────

// Agent binary map for checking availability at order time
export const AGENT_BINARY_MAP = Object.fromEntries(priority.map(id => [id, tools[id].binary]));
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/;

export function normalizeModelId(value) {
    const trimmed = String(value || '').trim();
    if (!trimmed) return null;
    if (!MODEL_ID_RE.test(trimmed)) return null;
    return trimmed;
}

export function normalizeAgentModelMap(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const normalized = {};
    for (const [agentId, model] of Object.entries(raw)) {
        if (!agentId || !AGENT_BINARY_MAP[agentId]) continue;
        const safeModel = normalizeModelId(model);
        if (safeModel) normalized[agentId] = safeModel;
    }
    return normalized;
}

export function getSelectedModelForAgent(order, agentId) {
    if (!order || !agentId) return null;
    const mapModel = normalizeModelId(order.agentModels?.[agentId]);
    if (mapModel) return mapModel;

    const directModel = normalizeModelId(order.selectedModel);
    if (!directModel) return null;
    if (order.agent === agentId || order.runAgent === agentId) return directModel;
    return null;
}
export const DEFAULT_DEEP_WORKERS = Math.max(1, Number.parseInt(process.env.SOUPZ_DEEP_WORKER_COUNT || '4', 10) || 4);
export const DEFAULT_SPECIALIST_SEQUENCE = ['architect', 'researcher', 'strategist', 'pm', 'developer', 'designer', 'qa', 'devops', 'analyst', 'evaluator', 'finance', 'security'];
export const AGENT_SPECIALIST_ALLOWLIST = {
    'codex': new Set(['architect', 'researcher', 'strategist', 'pm', 'developer', 'designer', 'qa', 'devops', 'analyst', 'evaluator', 'finance', 'security']),
    'copilot': new Set(['architect', 'researcher', 'strategist', 'pm', 'developer', 'designer', 'qa', 'devops', 'analyst', 'evaluator', 'finance', 'security']),
    'gemini': new Set(['researcher', 'strategist', 'pm', 'developer', 'designer', 'qa', 'devops', 'analyst', 'evaluator']),
    'claude-code': new Set(['architect', 'researcher', 'strategist', 'pm', 'developer', 'designer', 'qa', 'devops', 'analyst', 'evaluator', 'finance', 'security']),
    'kiro': new Set(['developer', 'qa', 'devops', 'analyst']),
};
export const DEFAULT_SPECIALIST_BY_AGENT = {
    'codex': 'developer',
    'copilot': 'developer',
    'gemini': 'analyst',
    'claude-code': 'architect',
    'kiro': 'devops',
};

const AGENT_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;
const agentRateLimitCooldowns = new Map(); // agentId -> { until, reason, at }

export const MAX_DEEP_WORKERS = Math.max(
    DEFAULT_DEEP_WORKERS,
    Number.parseInt(process.env.SOUPZ_DEEP_WORKER_MAX || '64', 10) || 64,
);
export const SAFE_DEEP_WORKER_MAX = Math.max(
    DEFAULT_DEEP_WORKERS,
    Math.min(
        MAX_DEEP_WORKERS,
        Number.parseInt(process.env.SOUPZ_DEEP_WORKER_SAFE_MAX || '8', 10) || 8,
    ),
);
export const ALLOW_UNSAFE_DEEP_WORKERS = process.env.SOUPZ_DEEP_ALLOW_UNSAFE_BURST === 'true';

export function resolveDeepWorkerLimit() {
    return ALLOW_UNSAFE_DEEP_WORKERS ? MAX_DEEP_WORKERS : SAFE_DEEP_WORKER_MAX;
}

export function clampDeepWorkerCount(value, fallback = DEFAULT_DEEP_WORKERS) {
    const parsed = Number.parseInt(value, 10);
    const base = Number.isFinite(parsed) ? parsed : fallback;
    const upper = resolveDeepWorkerLimit();
    return Math.max(1, Math.min(upper, base));
}

function getAgentRateLimitCooldown(agentId) {
    const entry = agentRateLimitCooldowns.get(agentId);
    if (!entry) return null;
    if (Date.now() >= entry.until) {
        agentRateLimitCooldowns.delete(agentId);
        return null;
    }
    return entry;
}

export function reportAgentRateLimit(agentId, reason = 'rate_limited') {
    if (!agentId) return;
    agentRateLimitCooldowns.set(agentId, {
        at: Date.now(),
        until: Date.now() + AGENT_RATE_LIMIT_COOLDOWN_MS,
        reason,
    });
}

export function isAgentCoolingDown(agentId) {
    return !!getAgentRateLimitCooldown(agentId);
}

// ─── processOrderQueue — late-bound to avoid circular imports ─────────────────

export const _orderStarters = { single: null, deep: null };

export function getActiveOrderCount() {
    return Array.from(orders.values()).filter(o => o.status === 'running' || o.status === 'pending').length;
}

export function processOrderQueue() {
    while (pendingOrderQueue.length > 0 && getActiveOrderCount() < MAX_CONCURRENT_ORDERS) {
        const nextId = pendingOrderQueue.shift();
        const nextOrder = orders.get(nextId);
        if (nextOrder && nextOrder.status === 'queued') {
            nextOrder.status = 'pending';
            broadcastOrderUpdate(nextOrder);
            const orchestrationMode = nextOrder.orchestrationMode || 'single';
            const mcpServers = nextOrder.mcpServers || [];
            if (orchestrationMode === 'parallel') {
                void _orderStarters.deep?.(nextOrder, nextOrder.runAgent, mcpServers);
            } else {
                _orderStarters.single?.(nextOrder, nextOrder.runAgent, mcpServers);
            }
        }
    }
}

// ─── Order runtime utilities ──────────────────────────────────────────────────

export function createOrderRuntime(order) {
    const runtime = {
        orderId: order.id,
        status: 'running',
        cancelRequested: false,
        cancelReason: '',
        startedAt: Date.now(),
        children: new Map(),
        workerWatchdogs: new Map(),
        outputDeltaBuckets: new Map(),
    };
    orderRuntimes.set(order.id, runtime);
    return runtime;
}

export function getOrderRuntime(orderId) {
    return orderRuntimes.get(orderId) || null;
}

export function cleanupOrderRuntime(orderId) {
    const runtime = orderRuntimes.get(orderId);
    if (!runtime) return;
    for (const timer of runtime.workerWatchdogs.values()) {
        clearInterval(timer);
    }
    runtime.workerWatchdogs.clear();
    orderRuntimes.delete(orderId);
}

export function appendLaneBuffer(order, laneId, text) {
    if (!order.laneBuffers) order.laneBuffers = {};
    const prev = order.laneBuffers[laneId] || '';
    const next = `${prev}${text}`;
    order.laneBuffers[laneId] = next.length > ORDER_LANE_RING_MAX ? next.slice(-ORDER_LANE_RING_MAX) : next;
}

export function toStreamChunk(text) {
    if (!text || text.length <= ORDER_STREAM_CHUNK_MAX) return text;
    const omitted = text.length - ORDER_STREAM_CHUNK_MAX;
    return `${text.slice(0, ORDER_STREAM_CHUNK_MAX)}\n[stream chunk truncated: omitted ${omitted} chars]\n`;
}

export function pushOrderOutputDelta(order, runtime, bucketKey, eventType, data = {}) {
    if (!runtime || !bucketKey || OUTPUT_DELTA_EVENT_MIN_MS <= 0) {
        pushOrderEvent(order, eventType, data);
        return;
    }

    const now = Date.now();
    let bucket = runtime.outputDeltaBuckets.get(bucketKey);
    if (!bucket) {
        bucket = {
            eventType,
            lastEmitAt: 0,
            pendingChars: 0,
            pendingData: {},
        };
        runtime.outputDeltaBuckets.set(bucketKey, bucket);
    }

    bucket.eventType = eventType;
    bucket.pendingChars += Number.isFinite(data.chars) ? data.chars : 0;
    bucket.pendingData = {
        ...bucket.pendingData,
        ...data,
    };

    if ((now - bucket.lastEmitAt) < OUTPUT_DELTA_EVENT_MIN_MS) return;
    pushOrderEvent(order, bucket.eventType, {
        ...bucket.pendingData,
        chars: Math.max(1, bucket.pendingChars),
    });
    bucket.lastEmitAt = now;
    bucket.pendingChars = 0;
    bucket.pendingData = {};
}

export function flushOrderOutputDeltas(order, runtime, bucketPrefix = '') {
    if (!runtime?.outputDeltaBuckets) return;
    for (const [key, bucket] of runtime.outputDeltaBuckets.entries()) {
        if (bucketPrefix && !key.startsWith(bucketPrefix)) continue;
        if (bucket.pendingChars > 0) {
            pushOrderEvent(order, bucket.eventType, {
                ...bucket.pendingData,
                chars: Math.max(1, bucket.pendingChars),
            });
        }
        runtime.outputDeltaBuckets.delete(key);
    }
}

export function setChildFinished(runtime, childKey, exitCode = null) {
    const childMeta = runtime?.children?.get(childKey);
    if (!childMeta) return;
    childMeta.finished = true;
    childMeta.exitCode = exitCode;
    childMeta.finishedAt = Date.now();
}

export function registerOrderChild(runtime, childKey, child, meta = {}) {
    if (!runtime || !child || !childKey) return;
    runtime.children.set(childKey, {
        child,
        childKey,
        kind: meta.kind || 'unknown',
        workerId: meta.workerId || null,
        agent: meta.agent || null,
        startedAt: Date.now(),
        lastOutputAt: Date.now(),
        stalledAt: null,
        finished: false,
        exitCode: null,
    });
}

export function touchOrderChild(runtime, childKey) {
    const childMeta = runtime?.children?.get(childKey);
    if (!childMeta || childMeta.finished) return;
    childMeta.lastOutputAt = Date.now();
}

export function startWorkerWatchdog(order, runtime, childKey, workerMeta) {
    if (!runtime) return;
    const workerId = workerMeta?.workerId;
    if (!workerId) return;
    const timer = setInterval(() => {
        const childMeta = runtime.children.get(childKey);
        if (!childMeta || childMeta.finished) {
            clearInterval(timer);
            runtime.workerWatchdogs.delete(childKey);
            return;
        }
        const elapsedSinceOutput = Date.now() - (childMeta.lastOutputAt || childMeta.startedAt || Date.now());
        if (elapsedSinceOutput >= WORKER_STALL_MS && !childMeta.stalledAt) {
            childMeta.stalledAt = Date.now();
            pushOrderEvent(order, 'worker.stalled', {
                workerId,
                workerLabel: workerMeta.workerLabel,
                specialist: workerMeta.specialist,
                focus: workerMeta.focus,
                agent: workerMeta.agent,
                role: workerMeta.role,
                stalledAfterMs: elapsedSinceOutput,
            });
            broadcastOrderUpdate(order);
        }
    }, 5000);
    runtime.workerWatchdogs.set(childKey, timer);
}

export function stopWorkerWatchdog(runtime, childKey) {
    const timer = runtime?.workerWatchdogs?.get(childKey);
    if (!timer) return;
    clearInterval(timer);
    runtime.workerWatchdogs.delete(childKey);
}

export function cancelOrderChildren(order, runtime, reason = 'cancel_requested') {
    if (!runtime) return { killed: 0, alreadyExited: 0 };
    runtime.cancelRequested = true;
    runtime.cancelReason = reason;
    let killed = 0;
    let alreadyExited = 0;

    for (const [, childMeta] of runtime.children) {
        if (!childMeta || childMeta.finished) {
            alreadyExited += 1;
            continue;
        }
        try {
            childMeta.child?.kill('SIGTERM');
            setTimeout(() => {
                if (!childMeta.finished && childMeta.child?.exitCode == null && childMeta.child?.signalCode == null) {
                    childMeta.child?.kill('SIGKILL');
                }
            }, 1500).unref();
            killed += 1;
        } catch {
            // Ignore kill failures and continue.
        }
    }

    pushOrderEvent(order, 'order.cancel.requested', { reason, killed, alreadyExited });
    broadcastOrderUpdate(order);
    return { killed, alreadyExited };
}

// ─── File cache utilities ─────────────────────────────────────────────────────

export function getCachedFile(filePath) {
    const entry = fileCache.get(filePath);
    if (!entry) return null;
    // Move to end (most recently used)
    fileCache.delete(filePath);
    fileCache.set(filePath, entry);
    return entry.content;
}

export function setCachedFile(filePath, content) {
    const size = Buffer.byteLength(content, 'utf8');
    // Evict oldest entries until we have room
    while ((fileCacheTotalSize + size > FILE_CACHE_MAX_SIZE || fileCache.size >= FILE_CACHE_MAX_ENTRIES) && fileCache.size > 0) {
        const [oldestKey, oldestEntry] = fileCache.entries().next().value;
        fileCacheTotalSize -= oldestEntry.size;
        fileCache.delete(oldestKey);
    }
    fileCache.set(filePath, { content, size, cachedAt: Date.now() });
    fileCacheTotalSize += size;
}

export function invalidateCachedFile(filePath) {
    const entry = fileCache.get(filePath);
    if (entry) {
        fileCacheTotalSize -= entry.size;
        fileCache.delete(filePath);
    }
}

// ─── Terminal utilities ───────────────────────────────────────────────────────

export function buildTerminalSummary(id, terminal) {
    const startedAt = terminal?.createdAt || Date.now();
    return {
        id,
        pid: terminal?.proc?.pid,
        alive: !!terminal?.proc,
        lines: Array.isArray(terminal?.buffer) ? terminal.buffer.length : 0,
        startedAt,
        ageSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
    };
}

export function terminateTerminal(terminalId) {
    const id = Number.parseInt(String(terminalId), 10);
    if (!Number.isFinite(id)) return { ok: false, reason: 'invalid_id' };
    const terminal = terminals.get(id);
    if (!terminal) return { ok: false, reason: 'not_found' };

    try {
        terminal.proc?.kill();
    } catch {
        // Ignore kill errors and continue cleanup.
    }

    for (const ws of terminal.listeners || []) {
        if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'exit', terminalId: id, code: -1, reason: 'terminated' }));
        }
    }

    terminals.delete(id);
    return { ok: true, id };
}

// ─── Fleet management ─────────────────────────────────────────────────────────

export function registerFleet(id, agent, prompt) {
    activeFleet.set(id, { agent, prompt, startTime: Date.now() });
    broadcast({ type: 'fleet_update', active: Array.from(activeFleet.values()) });
}

export function unregisterFleet(id) {
    activeFleet.delete(id);
    broadcast({ type: 'fleet_update', active: Array.from(activeFleet.values()) });
}

// ─── Auth middleware ──────────────────────────────────────────────────────────

const FORWARDING_HEADERS = new Set([
    'forwarded', 'via', 'x-forwarded', 'x-real-ip', 'cf-connecting-ip',
    'cf-connecting-ipv6', 'cf-ray', 'true-client-ip', 'x-client-ip',
    'fastly-client-ip', 'x-original-host', 'x-envoy-external-address',
    'x-cluster-client-ip', 'x-proxyuser-ip', 'x-original-forwarded-for',
]);

export function isLocalRequest(req) {
    // Only the main listener can grant local access. SSH can forward arbitrary
    // headers and its TCP peer is always loopback, even for remote clients.
    if (req.socket?.server !== server) return false;
    const ip = req.socket.remoteAddress;
    if (ip !== '127.0.0.1' && ip !== '::1' && ip !== '::ffff:127.0.0.1') return false;
    const host = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i.exec(req.headers.host);
    if (!host || Number(host[1]) > 65535) return false;
    if (Object.keys(req.headers).some(name => name.startsWith('x-forwarded-') || FORWARDING_HEADERS.has(name))) return false;
    // A tunnel origin can use pairing and tokens, never the local bypass.
    return isAllowedOrigin(req.headers.origin, false);
}

export function isValidSession(token) {
    const session = activeSessions.get(token);
    if (!session) return false;
    if (Date.now() - session.createdAt > SESSION_EXPIRY_MS) {
        activeSessions.delete(token);
        return false;
    }
    session.lastSeen = Date.now();
    return true;
}

export function revokeSession(token) {
    activeSessions.delete(token);
}

// Middleware: require auth token for REST endpoints (except pairing)
export function requireAuth(req, res, next) {
    if (isLocalRequest(req)) {
        return next();
    }

    const token = req.headers['x-soupz-token'] || req.query.token;
    if (!token || !isValidSession(token)) {
        return res.status(401).json({ error: 'Unauthorized. Use /pair to get a pairing code.' });
    }
    next();
}

// ─── Broadcast utilities ──────────────────────────────────────────────────────

export function broadcast(msg) {
    const message = JSON.stringify(msg);
    for (const client of wss.clients) {
        try {
            if (client.readyState === 1 && authenticatedClients.has(client)) {
                client.send(message);
            }
        } catch { /* skip failed client */ }
    }
}

// Broadcast order update to all authenticated clients
export function broadcastOrderUpdate(order) {
    const message = JSON.stringify({ type: 'order_update', data: toOrderSummary(order) });
    for (const client of wss.clients) {
        if (client.readyState === 1 && authenticatedClients.has(client)) {
            client.send(message);
        }
    }
}

// ─── Order event utilities ────────────────────────────────────────────────────

export function nowIso() {
    return new Date().toISOString();
}

export function toOrderSummary(order) {
    return {
        id: order.id,
        prompt: order.prompt,
        agent: order.agent,
        runAgent: order.runAgent,
        error: order.status === 'failed' ? order.stderr?.trim().slice(-4000) || 'Agent failed' : undefined,
        waiting: !!order.waiting && order.status === 'running',
        fallback: order.fallback,
        modelPolicy: order.modelPolicy,
        status: order.status,
        createdAt: order.createdAt,
        startedAt: order.startedAt,
        finishedAt: order.finishedAt,
        durationMs: order.startedAt && order.finishedAt ? (new Date(order.finishedAt).getTime() - new Date(order.startedAt).getTime()) : null,
        eventCount: order.events.length,
        cancelRequested: !!order.cancelRequested,
        createdFiles: Array.isArray(order.createdFiles) ? order.createdFiles : [],
        pendingQuestionCount: Array.isArray(order.pendingQuestions) ? order.pendingQuestions.length : 0,
    };
}

export function pushOrderEvent(order, type, data = {}) {
    const event = {
        type,
        at: nowIso(),
        ...data,
    };
    order.events.push(event);

    const maxEvents = ORDER_EVENT_RING_MAX;
    if (order.events.length <= maxEvents) return;

    const lifecycleTypes = new Set([
        'order.created',
        'route.selected',
        'parallel.plan',
        'artifacts.initialized',
        'artifacts.init_failed',
        'worker.started',
        'worker.stalled',
        'worker.finished',
        'nested.plan',
        'nested.worker.started',
        'nested.worker.finished',
        'nested.synthesis.started',
        'nested.synthesis.finished',
        'nested.failed',
        'parallel.collected',
        'parallel.timeout',
        'synthesis.started',
        'synthesis.finished',
        'synthesis.fallback.used',
        'input.requested',
        'input.received',
        'order.completed',
        'order.failed',
        'order.cancelled',
    ]);

    // Keep critical lifecycle events for UI visibility/debugging by dropping noisy deltas first.
    while (order.events.length > maxEvents) {
        const dropIdx = order.events.findIndex((e) => /\.output\.delta$/.test(String(e.type || '')));
        if (dropIdx >= 0) {
            order.events.splice(dropIdx, 1);
            continue;
        }

        const nonLifecycleIdx = order.events.findIndex((e) => !lifecycleTypes.has(String(e.type || '')));
        if (nonLifecycleIdx >= 0) {
            order.events.splice(nonLifecycleIdx, 1);
            continue;
        }

        // Last resort if everything remaining is lifecycle events.
        order.events.shift();
    }
}

export function toOrderRecord(order) {
    return {
        id: order.id,
        prompt: order.prompt,
        agent: order.agent,
        run_agent: order.runAgent,
        model_policy: order.modelPolicy,
        status: order.status,
        created_at: order.createdAt,
        started_at: order.startedAt,
        finished_at: order.finishedAt,
        duration_ms: order.startedAt && order.finishedAt
            ? (new Date(order.finishedAt).getTime() - new Date(order.startedAt).getTime())
            : null,
        exit_code: order.exitCode,
        stdout: order.stdout,
        stderr: order.stderr,
        events: order.events,
        lane_buffers: order.laneBuffers || {},
    };
}

export async function persistOrder(order) {
    if (!supabase) return;
    try {
        await supabase
            .from(SUPABASE_TABLE)
            .upsert(toOrderRecord(order), { onConflict: 'id' });
    } catch (err) {
        // Non-blocking persistence path; runtime should continue even if DB write fails.
        console.error(`[supabase] order persist failed (${order.id}): ${err.message}`);
    }
}

// ─── Agent utilities ──────────────────────────────────────────────────────────

export function isAgentInstalled(agentId) {
    return !!resolveAgentBinary(agentId);
}

export function normalizeAllowedAgents(input) {
    if (!Array.isArray(input)) return null;
    const normalized = input
        .map((value) => (WEB_AGENT_ALIASES.get(String(value || '').trim()) || String(value || '').trim()))
        .filter((agentId) => Object.prototype.hasOwnProperty.call(AGENT_BINARY_MAP, agentId));
    return Array.from(new Set(normalized));
}

export function getInstalledAgentsInPriorityOrder() {
    return priority.filter(isAgentInstalled);
}

export function canAgentHandleSpecialist(agentId, specialist) {
    const allow = AGENT_SPECIALIST_ALLOWLIST[agentId];
    if (!allow) return true;
    return allow.has(specialist);
}

export function fallbackSpecialistForAgent(agentId) {
    return DEFAULT_SPECIALIST_BY_AGENT[agentId] || 'developer';
}

export function assignSpecialistsToWorkers(workers = [], candidateSpecialists = [], prompt = '') {
    const pool = Array.isArray(candidateSpecialists) ? [...candidateSpecialists] : [];
    const assigned = {};

    for (const worker of workers) {
        const agentId = worker.agent;
        const matchIdx = pool.findIndex((specialist) => canAgentHandleSpecialist(agentId, specialist));
        let specialist = matchIdx >= 0 ? pool.splice(matchIdx, 1)[0] : null;

        if (!specialist) {
            const inferred = inferExecutionRole(agentId, prompt);
            if (canAgentHandleSpecialist(agentId, inferred)) {
                specialist = inferred;
            }
        }

        if (!specialist || !canAgentHandleSpecialist(agentId, specialist)) {
            specialist = fallbackSpecialistForAgent(agentId);
        }

        assigned[worker.workerId] = specialist;
    }

    return assigned;
}

export function inferExecutionRole(agentId, prompt = '') {
    const text = String(prompt || '').toLowerCase();

    if (/\b(ui|ux|design|visual|layout|css|theme|accessibility)\b/.test(text)) {
        return 'designer';
    }
    if (/\b(product|user journey|experience|workflow|persona|journey|interaction|frontend|web app|mobile app)\b/.test(text)) {
        return 'designer';
    }
    if (/\b(devops|infra|infrastructure|docker|k8s|kubernetes|deploy|ci\/cd|pipeline|aws|gcp|azure)\b/.test(text)) {
        return 'devops';
    }
    if (/\b(test|qa|quality|regression|edge case|risk|checklist)\b/.test(text)) {
        return 'qa';
    }
    if (/\b(architecture|tradeoff|module|boundary|system design)\b/.test(text)) {
        return 'architect';
    }

    const defaults = {
        codex: 'developer',
        copilot: 'developer',
        gemini: 'analyst',
        'claude-code': 'architect',
        kiro: 'devops',
    };
    return defaults[agentId] || 'developer';
}

export function inferSpecialistsFromPrompt(prompt = '', count = DEFAULT_DEEP_WORKERS) {
    const text = String(prompt || '').toLowerCase();
    const picked = [];

    const maybePush = (name, condition) => {
        if (condition && !picked.includes(name)) picked.push(name);
    };

    maybePush('architect', /\b(architecture|module|boundary|tradeoff|system design|component graph|domain model)\b/.test(text));
    maybePush('researcher', /\b(research|competitor|benchmark|survey|market scan|references?)\b/.test(text));
    maybePush('strategist', /\b(strategy|positioning|go-to-market|pitch|judges?|differentiator|moat)\b/.test(text));
    maybePush('pm', /\b(mvp|scope|roadmap|milestone|prioritization|timeline|execution plan)\b/.test(text));
    maybePush('designer', /\b(ui|ux|design|visual|layout|css|accessibility|product|user journey|experience|workflow|persona|interaction|frontend|web app|mobile app)\b/.test(text));
    maybePush('qa', /\b(test|qa|checklist|edge case|risk|validation)\b/.test(text));
    maybePush('devops', /\b(devops|infra|docker|k8s|deploy|pipeline|ci\/cd|aws|gcp|azure)\b/.test(text));
    maybePush('analyst', /\b(analysis|benchmark|metrics|performance|investigate|compare)\b/.test(text));
    maybePush('finance', /\b(cost|budget|pricing|financial|economics)\b/.test(text));
    maybePush('evaluator', /\b(evaluate|review|score|audit|judge)\b/.test(text));
    maybePush('security', /\b(security|auth|privacy|compliance|threat|abuse|attack)\b/.test(text));
    maybePush('developer', true);

    for (const specialist of DEFAULT_SPECIALIST_SEQUENCE) {
        if (picked.length >= count) break;
        if (!picked.includes(specialist)) picked.push(specialist);
    }

    return picked.slice(0, count);
}

export function estimateDeepWorkerCount(prompt = '', requestedWorkerCount = null) {
    if (Number.isFinite(requestedWorkerCount)) {
        return clampDeepWorkerCount(requestedWorkerCount, DEFAULT_DEEP_WORKERS);
    }

    const text = String(prompt || '');
    const lower = text.toLowerCase();
    const tokenBudget = lower.split(/\s+/).filter(Boolean).length;

    const signalPatterns = [
        /\barchitecture\b/g,
        /\bapi\b/g,
        /\bdatabase|schema|sql\b/g,
        /\breal[-\s]?time|stream|websocket\b/g,
        /\bsecurity|auth|privacy|compliance\b/g,
        /\bdeploy|infra|devops|ci\/cd\b/g,
        /\boffline|sync|conflict|merge\b/g,
        /\bml|ai|model|inference|training\b/g,
        /\bperformance|benchmark|latency|scale\b/g,
        /\broadmap|milestone|execution plan\b/g,
    ];

    const matchedSignals = signalPatterns.reduce((acc, pattern) => {
        const matches = lower.match(pattern);
        return acc + (matches ? Math.min(2, matches.length) : 0);
    }, 0);

    const numberedItems = (text.match(/(^|\n)\s*\d+[\).:-]/g) || []).length;
    const sectionHeaders = (text.match(/(^|\n)\s*(key features|objectives|background|brownie points|submission deliverables|advanced considerations)\b/gi) || []).length;

    const sizeScore = Math.min(14, Math.floor(tokenBudget / 180));
    const structureScore = Math.min(10, Math.floor(numberedItems / 4) + sectionHeaders);
    const domainScore = Math.min(12, matchedSignals);
    const base = DEFAULT_DEEP_WORKERS;

    const estimated = base + sizeScore + structureScore + domainScore;
    return clampDeepWorkerCount(estimated, DEFAULT_DEEP_WORKERS);
}

export function specialistFocusSummary(specialist) {
    const map = {
        architect: 'define architecture and module boundaries',
        researcher: 'surface deep research, references, and comparative insights',
        strategist: 'shape winning narrative, differentiation, and judge strategy',
        pm: 'define feasible MVP scope and execution milestones',
        developer: 'implement core functionality and code paths',
        designer: 'own UI/UX behavior and accessibility details',
        qa: 'validate edge cases, regressions, and testability',
        devops: 'handle runtime, infra, and deployment concerns',
        analyst: 'analyze structure, tradeoffs, and performance',
        evaluator: 'review quality and decision robustness',
        finance: 'optimize cost and resource usage decisions',
        security: 'identify trust boundaries, misuse risks, and mitigation controls',
    };
    return map[specialist] || 'deliver concrete implementation guidance';
}

export function nestedFocusSummary(specialist) {
    const map = {
        architect: 'validate architecture boundaries and failure modes against implementation reality',
        researcher: 'validate external assumptions and provide source-backed facts with URLs',
        strategist: 'stress-test positioning and rebuttal logic for likely objections',
        pm: 'validate MVP scope, sequencing, and concrete execution dependencies',
        developer: 'turn requirements into concrete implementation details and file-level steps',
        designer: 'audit usability, accessibility, and interaction consistency',
        qa: 'derive tests, edge cases, regressions, and release confidence checks',
        devops: 'validate deployability, observability, and operational safeguards',
        analyst: 'quantify tradeoffs and check internal consistency of claims',
        evaluator: 'score quality, identify weak spots, and prioritize fixes',
        finance: 'validate cost assumptions, ranges, and budget risk',
        security: 'identify trust boundaries, abuse paths, and mitigation actions',
    };
    return map[specialist] || 'validate and improve this worker lane with concrete, actionable findings';
}

export function getReadyAgentsInPriorityOrder(cwd = REPO_ROOT, allowedAgents = null) {
    const allowedSet = Array.isArray(allowedAgents) && allowedAgents.length > 0
        ? new Set(allowedAgents)
        : null;
    const installed = getInstalledAgentsInPriorityOrder().filter((agent) => !allowedSet || allowedSet.has(agent));
    const ready = [];
    const skipped = [];

    for (const agent of installed) {
        const cooldown = getAgentRateLimitCooldown(agent);
        if (cooldown) {
            skipped.push({ agent, reason: 'rate_limit_cooldown', until: cooldown.until });
            continue;
        }
        const state = getAgentRuntimeReadiness(agent, cwd);
        if (state.ready) {
            ready.push(agent);
        } else {
            skipped.push({ agent, reason: state.reason });
        }
    }

    return { installed, ready, skipped };
}

export async function resolveAutoRunAgent(prompt, cwd = REPO_ROOT, allowedAgents = null) {
    const { installed, ready, skipped } = getReadyAgentsInPriorityOrder(cwd, allowedAgents);

    if (!ready.length) {
        return { agent: null, method: 'no-ready-agent', error: noReadyMessage(allowedAgents || priority), available: installed, ready, skipped };
    }
    const result = await selectAgent(prompt, ready, { withJustification: true });
    return { ...result, available: installed, ready, skipped };
}

export function selectParallelWorkers(primaryAgent, maxWorkers = DEFAULT_DEEP_WORKERS, cwd = REPO_ROOT, deepPolicy = {}, allowedAgents = null) {
    const { ready, skipped } = getReadyAgentsInPriorityOrder(cwd, allowedAgents);
    const count = clampDeepWorkerCount(maxWorkers, DEFAULT_DEEP_WORKERS);
    const readySet = new Set(ready);
    const workerSlots = [];
    const perAgentCounts = {};
    const primaryCopies = Number.isFinite(deepPolicy.primaryCopies)
        ? Math.max(1, Math.min(count, deepPolicy.primaryCopies))
        : Math.max(2, Math.min(count, Math.ceil(count * 0.35)));
    const sameAgentOnly = deepPolicy.sameAgentOnly === true;

    const pushSlot = (agent) => {
        if (!agent) return;
        perAgentCounts[agent] = (perAgentCounts[agent] || 0) + 1;
        workerSlots.push({ workerId: `${agent}-${perAgentCounts[agent]}`, agent });
    };

    const canUsePrimary = primaryAgent && readySet.has(primaryAgent);
    if (canUsePrimary) {
        // Fan out configurable copies for the selected primary model.
        for (let i = 0; i < primaryCopies; i++) pushSlot(primaryAgent);
    }

    if (!sameAgentOnly) {
        const others = ready.filter((agent) => agent !== primaryAgent);
        for (const agent of others) {
            if (workerSlots.length >= count) break;
            pushSlot(agent);
        }
    }

    while (workerSlots.length < count && canUsePrimary) {
        pushSlot(primaryAgent);
    }

    if (workerSlots.length === 0 && ready.length > 0) {
        pushSlot(ready[0]);
    }

    return { workers: workerSlots, skipped };
}

// ─── runChildAgent ────────────────────────────────────────────────────────────

function isTrustDirectoryFailure(text = '') {
    const sample = String(text || '').toLowerCase();
    if (!sample) return false;
    return (
        sample.includes('not inside a trusted directory') ||
        sample.includes('--skip-git-repo-check') ||
        sample.includes('detected dubious ownership') ||
        sample.includes('unsafe repository') ||
        sample.includes('not a git repository')
    );
}

function ensureGitSafeDirectory(targetCwd = '') {
    const safePath = resolve(targetCwd || REPO_ROOT);
    const quotedPath = JSON.stringify(safePath);

    try {
        execSync(`git -C ${quotedPath} rev-parse --is-inside-work-tree`, {
            timeout: 2500,
            stdio: 'ignore',
        });
    } catch {
        return false;
    }

    let configured = '';
    try {
        configured = String(execSync('git config --global --get-all safe.directory', {
            timeout: 2500,
            encoding: 'utf8',
        }) || '');
    } catch {
        configured = '';
    }

    const entries = configured
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

    if (entries.includes('*') || entries.includes(safePath)) {
        return true;
    }

    try {
        execSync(`git config --global --add safe.directory ${quotedPath}`, {
            timeout: 2500,
            stdio: 'ignore',
        });
        return true;
    } catch {
        return false;
    }
}

export async function runChildAgent({ agent, prompt, cwd, mcpServers, onStdout, onStderr, runtime, childKey, childMeta, model = null, timeoutMs = 0 }) {
    const args = [CLI_ENTRY, 'ask', agent, prompt];
    const selectedModel = normalizeModelId(model);
    if (selectedModel) {
        args.push('--model', selectedModel);
    }
    const spawnEnv = { ...process.env };
    if (mcpServers.length > 0) {
        spawnEnv.SOUPZ_MCP_SERVERS = JSON.stringify(mcpServers);
    }

    const runOnce = async (attemptCwd) => await new Promise((resolveAttempt) => {
        const child = spawn(process.execPath, args, {
            cwd: attemptCwd,
            env: spawnEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (runtime && childKey) {
            registerOrderChild(runtime, childKey, child, childMeta);
        }

        let stdout = '';
        let stderr = '';
        let settled = false;
        let timeoutHandle = null;
        let killHandle = null;

        const finish = (payload) => {
            if (settled) return;
            settled = true;
            if (timeoutHandle) clearTimeout(timeoutHandle);
            if (killHandle) clearTimeout(killHandle);
            if (runtime && childKey) {
                setChildFinished(runtime, childKey, payload.code);
            }
            resolveAttempt(payload);
        };

        const timeoutBudget = Math.max(0, Number.parseInt(timeoutMs, 10) || 0);
        if (timeoutBudget > 0) {
            timeoutHandle = setTimeout(() => {
                if (settled) return;
                try {
                    child.kill('SIGTERM');
                } catch {
                    // Ignore kill failures and rely on close/error events.
                }
                killHandle = setTimeout(() => {
                    if (settled) return;
                    try {
                        child.kill('SIGKILL');
                    } catch {
                        // Ignore kill failures.
                    }
                }, 1500);
                killHandle.unref?.();
                finish({
                    code: 124,
                    stdout,
                    stderr: `${stderr}\n[timeout] Agent execution exceeded ${timeoutBudget}ms`.trim(),
                    pid: child.pid,
                    timedOut: true,
                    cwd: attemptCwd,
                });
            }, timeoutBudget);
            timeoutHandle.unref?.();
        }

        child.stdout.on('data', (chunk) => {
            const text = chunk.toString();
            stdout += text;
            if (runtime && childKey) touchOrderChild(runtime, childKey);
            onStdout?.(text, child.pid);
        });

        child.stderr.on('data', (chunk) => {
            const text = chunk.toString();
            stderr += text;
            if (runtime && childKey) touchOrderChild(runtime, childKey);
            onStderr?.(text, child.pid);
        });

        child.on('error', (err) => {
            finish({ code: 1, stdout, stderr: `${stderr}\n${err.message}`.trim(), pid: child.pid, errored: true, cwd: attemptCwd });
        });

        child.on('close', (code) => {
            finish({ code: code ?? 1, stdout, stderr, pid: child.pid, cwd: attemptCwd });
        });
    });

    const primaryCwd = resolve(cwd || REPO_ROOT);
    const first = await runOnce(primaryCwd);
    if (first.code === 0) return first;

    const trustFailure = isTrustDirectoryFailure(`${first.stderr || ''}\n${first.stdout || ''}`);
    if (trustFailure) {
        const trusted = ensureGitSafeDirectory(primaryCwd);
        if (trusted) {
            onStderr?.(`[auto-retry] ${agent} detected git trust error in ${primaryCwd}; added safe.directory and retrying in place\n`, first.pid);
            const retriedInPlace = await runOnce(primaryCwd);
            if (retriedInPlace.code === 0) return retriedInPlace;
        }
    }

    const fallbackCwd = resolve(REPO_ROOT);
    const canRetryFromRoot = trustFailure && primaryCwd !== fallbackCwd;

    if (!canRetryFromRoot) return first;

    onStderr?.(`[auto-retry] ${agent} failed workspace trust checks in ${primaryCwd}; retrying from ${fallbackCwd}\n`, first.pid);
    const retried = await runOnce(fallbackCwd);
    return retried;
}

// ─── Network utilities ────────────────────────────────────────────────────────

export function getLocalIPs() {
    const tunnelUrls = getTunnelBaseUrls();
    const interfaces = os.networkInterfaces();
    const ips = [...tunnelUrls];
    for (const name of Object.keys(interfaces)) {
        const iface = interfaces[name];
        for (const addr of iface) {
            if (addr.family === 'IPv4' && !addr.internal) {
                ips.push(addr.address);
            }
        }
    }
    const all = Array.from(new Set(ips));
    return all.sort((a, b) => {
        const aIsCf = a.includes('trycloudflare.com');
        const bIsCf = b.includes('trycloudflare.com');
        if (aIsCf && !bIsCf) return -1;
        if (!aIsCf && bIsCf) return 1;
        return 0;
    });
}

export function getTunnelBaseUrls() {
    // Accept comma-separated tunnel URLs, for example:
    // SOUPZ_TUNNEL_URL="https://abc.pinggy-free.link"
    // SOUPZ_TUNNEL_URLS="https://a.ngrok-free.app,https://b.pinggy-free.link"
    const configured = [
        process.env.SOUPZ_TUNNEL_URL || '',
        process.env.SOUPZ_TUNNEL_URLS || '',
    ]
        .flatMap((value) => value.split(','))
        .map((value) => value.trim())
        .filter(Boolean)
        .map((value) => value.replace(/\/$/, ''));

    const all = Array.from(new Set([...configured, ...Array.from(runtimeTunnelBaseUrls)]));
    // Prioritize Pinggy tunnels (usually what we want for public access)
    return all.sort((a, b) => {
        const aIsCf = a.includes('pinggy-free.link') || a.includes('pinggy.io');
        const bIsCf = b.includes('pinggy-free.link') || b.includes('pinggy.io');
        if (aIsCf && !bIsCf) return -1;
        if (!aIsCf && bIsCf) return 1;
        return 0;
    });
}

// ─── Path utilities ───────────────────────────────────────────────────────────

export function isPathInside(parent, candidate) {
    try {
        const rel = relative(resolve(parent), resolve(candidate));
        return rel === '' || (!rel.startsWith('..') && !rel.includes(':'));
    } catch {
        return false;
    }
}

// ─── Workspace utilities ──────────────────────────────────────────────────────

export function summarizePromptForWorkspace(prompt = '', maxChars = 3000) {
    const text = String(prompt || '').trim();
    if (text.length <= maxChars) return text;
    return `${text.slice(0, maxChars)}\n\n[truncated ${text.length - maxChars} chars for workspace brief]`;
}

export function registerCreatedFile(order, filePath) {
    if (!order || !filePath) return;
    if (!Array.isArray(order.createdFiles)) order.createdFiles = [];
    if (!order.createdFiles.includes(filePath)) {
        order.createdFiles.push(filePath);
    }
}

export function toWorkspaceRelativePath(cwd, filePath) {
    try {
        const root = resolve(cwd || REPO_ROOT);
        const rel = relative(root, filePath);
        return rel && !rel.startsWith('..') ? rel : filePath;
    } catch {
        return filePath;
    }
}

// ─── Connections ──────────────────────────────────────────────────────────────

export function getConnections() {
    const conns = [];
    for (const [token, session] of activeSessions) {
        conns.push({
            clientType: session.clientType || 'unknown',
            connectedSince: session.createdAt,
            lastSeen: session.lastSeen,
        });
    }
    return conns;
}

// ─── System health ────────────────────────────────────────────────────────────

export function getSystemHealth() {
    // Restricted hosts can deny uptime. Don't lose an auth_success response
    // after consuming a one-time pairing code just because telemetry failed.
    let uptime = null;
    try { uptime = os.uptime(); } catch { /* unavailable */ }
    const cpus = os.cpus();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const cpuLoad = os.loadavg();

    let cpuTemp = null;
    try {
        const tempOut = execSync('which osx-cpu-temp >/dev/null 2>&1 && osx-cpu-temp 2>/dev/null || echo "N/A"', { timeout: 2000 }).toString().trim();
        if (tempOut !== 'N/A') cpuTemp = parseFloat(tempOut);
    } catch { /* not available */ }

    // macOS swap memory (vm_stat + sysctl)
    let swapUsed = 0, swapTotal = 0;
    try {
        if (os.platform() === 'darwin') {
            const swapOut = execSync('sysctl vm.swapusage 2>/dev/null', { timeout: 2000 }).toString().trim();
            // Format: "vm.swapusage: total = 2048.00M  used = 1234.50M  free = 813.50M  ..."
            const totalMatch = swapOut.match(/total\s*=\s*([\d.]+)M/);
            const usedMatch = swapOut.match(/used\s*=\s*([\d.]+)M/);
            if (totalMatch) swapTotal = parseFloat(totalMatch[1]) * 1024 * 1024;
            if (usedMatch) swapUsed = parseFloat(usedMatch[1]) * 1024 * 1024;
        } else {
            // Linux: read from /proc/meminfo
            const meminfo = execSync('cat /proc/meminfo 2>/dev/null', { timeout: 2000 }).toString();
            const swapTotalMatch = meminfo.match(/SwapTotal:\s+(\d+)\s+kB/);
            const swapFreeMatch = meminfo.match(/SwapFree:\s+(\d+)\s+kB/);
            if (swapTotalMatch) swapTotal = parseInt(swapTotalMatch[1]) * 1024;
            if (swapFreeMatch) swapUsed = swapTotal - parseInt(swapFreeMatch[1]) * 1024;
        }
    } catch { /* swap info not available */ }

    const formatBytes = (bytes) => {
        if (bytes >= 1024 ** 3) return (bytes / (1024 ** 3)).toFixed(1) + ' GB';
        return (bytes / (1024 ** 2)).toFixed(0) + ' MB';
    };

    // Disk space
    let disk = null;
    try {
        if (os.platform() === 'darwin' || os.platform() === 'linux') {
            const dfOut = execSync("df -k / 2>/dev/null | tail -1", { timeout: 2000 }).toString().trim();
            const parts = dfOut.split(/\s+/);
            if (parts.length >= 4) {
                const diskTotal = parseInt(parts[1]) * 1024;
                const diskUsed = parseInt(parts[2]) * 1024;
                const diskFree = parseInt(parts[3]) * 1024;
                disk = {
                    total: diskTotal, used: diskUsed, free: diskFree,
                    usagePercent: diskTotal > 0 ? Math.round((diskUsed / diskTotal) * 100) : 0,
                    totalFormatted: formatBytes(diskTotal),
                    usedFormatted: formatBytes(diskUsed),
                    freeFormatted: formatBytes(diskFree),
                };
            }
        }
    } catch { /* disk info not available */ }

    return {
        platform: os.platform(),
        arch: os.arch(),
        hostname: os.hostname(),
        uptime,
        cpu: {
            model: cpus[0]?.model,
            cores: cpus.length,
            loadAvg: { '1m': cpuLoad[0], '5m': cpuLoad[1], '15m': cpuLoad[2] },
            temperature: cpuTemp,
        },
        memory: {
            total: totalMem,
            used: usedMem,
            free: freeMem,
            usagePercent: Math.round((usedMem / totalMem) * 100),
            totalFormatted: formatBytes(totalMem),
            usedFormatted: formatBytes(usedMem),
            freeFormatted: formatBytes(freeMem),
        },
        swap: {
            total: swapTotal,
            used: swapUsed,
            free: swapTotal - swapUsed,
            usagePercent: swapTotal > 0 ? Math.round((swapUsed / swapTotal) * 100) : 0,
            totalFormatted: formatBytes(swapTotal),
            usedFormatted: formatBytes(swapUsed),
            freeFormatted: formatBytes(swapTotal - swapUsed),
        },
        disk,
        warnings: [
            ...(usedMem / totalMem > 0.9 ? [`⚠️ RAM usage above 90% (${formatBytes(usedMem)} / ${formatBytes(totalMem)})`] : []),
            ...(swapUsed > 0 ? [`💾 Swap in use: ${formatBytes(swapUsed)} / ${formatBytes(swapTotal)}`] : []),
            ...(swapTotal > 0 && swapUsed / swapTotal > 0.7 ? ['⚠️ Swap usage above 70% — system may be slow'] : []),
            ...(cpuLoad[0] > cpus.length * 0.8 ? ['⚠️ CPU load is high'] : []),
            ...(cpuTemp && cpuTemp > 85 ? ['🔥 CPU temperature is high'] : []),
            ...(disk && disk.usagePercent > 90 ? [`⚠️ Disk almost full: ${disk.freeFormatted} remaining`] : []),
        ],
        activeConnections: wss ? wss.clients.size : 0,
    };
}
