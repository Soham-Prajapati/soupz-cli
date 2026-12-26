import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { join, dirname } from 'path';
import { execSync } from 'child_process';
import { tools, whichBinary } from './agents/runtime.js';
import { parse as parseYaml } from 'yaml';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function normalizeAgentCliDefaults(meta) {
    if (!Object.hasOwn(tools, meta.id) || meta.id === 'ollama') return meta;
    // Seeded copies survive upgrades. Use the shipped CLI protocol without rewriting user files.
    const raw = readFileSync(join(DEFAULTS_DIR, meta.id + '.md'), 'utf8');
    const current = parseYaml(raw.split('---')[1]);
    const normalized = { ...meta };
    for (const key of ['binary', 'auth_command', 'logout_command', 'status_command', 'build_args', 'output_format', 'description']) {
        normalized[key] = current[key];
    }
    delete normalized.free_model;
    delete normalized.available_models;
    return normalized;
}

// ─── Paths ──────────────────────────────────────────────────────────────────
// `soupz-cli` owns new writes. The legacy directory remains read-compatible and
// is copied, never moved or deleted, on first use so upgrades cannot lose data.
export const LEGACY_DATA_DIR = join(homedir(), '.soupz-agents');
export const DATA_DIR = join(homedir(), '.soupz-cli');
export const AGENTS_DIR = join(DATA_DIR, 'agents');
export const AUTH_DIR = join(DATA_DIR, 'auth');
export const CONTEXT_DIR = join(DATA_DIR, 'context');
export const MEMORY_DIR = join(DATA_DIR, 'memory');
export const ANALYTICS_DIR = join(DATA_DIR, 'analytics');
export const DEFAULTS_DIR = join(__dirname, '..', 'defaults', 'agents');

// These are authoring references that accidentally lived beside persona
// definitions. They are not runnable agents and must neither be seeded into a
// user's agent directory nor be included in the published persona set.
const NON_AGENT_DEFAULT_FILES = new Set(['SKILL_ANALYSIS.md', 'SKILL_TEMPLATE.md']);

function isAgentDefinitionFile(file) {
    return file.endsWith('.md') && !NON_AGENT_DEFAULT_FILES.has(file);
}

function copyMissingPath(source, destination) {
    const sourceStat = statSync(source);
    if (sourceStat.isDirectory()) {
        if (existsSync(destination) && !statSync(destination).isDirectory()) return;
        if (!existsSync(destination)) mkdirSync(destination, { recursive: true });
        for (const child of readdirSync(source)) {
            copyMissingPath(join(source, child), join(destination, child));
        }
        return;
    }

    if (!existsSync(destination)) {
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(source, destination);
    }
}

/**
 * Copy legacy persisted data into the canonical data directory without
 * overwriting newer files or deleting the legacy source. Safe to call often.
 */
export function migrateLegacyData() {
    if (!existsSync(LEGACY_DATA_DIR)) return false;
    try {
        copyMissingPath(LEGACY_DATA_DIR, DATA_DIR);
        return true;
    } catch {
        // The legacy directory is intentionally left untouched. Read fallback
        // below still gives callers access to any file that could not be copied.
        return false;
    }
}

/** Return the canonical path for writes, or an existing legacy path for reads. */
export function resolveDataReadPath(...parts) {
    const canonicalPath = join(DATA_DIR, ...parts);
    if (existsSync(canonicalPath)) return canonicalPath;

    const legacyPath = join(LEGACY_DATA_DIR, ...parts);
    return existsSync(legacyPath) ? legacyPath : canonicalPath;
}

// Run the copy-only migration as soon as persistence is configured. Individual
// modules can then safely use the canonical directory even outside bin/soupz.js.
migrateLegacyData();

// ─── Ensure directories exist ───────────────────────────────────────────────
export function ensureDirectories() {
    migrateLegacyData();
    const dirs = [DATA_DIR, AGENTS_DIR, AUTH_DIR, CONTEXT_DIR, MEMORY_DIR,
        join(MEMORY_DIR, 'projects'), ANALYTICS_DIR, join(CONTEXT_DIR, 'archive')];
    for (const dir of dirs) {
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    }
    // Copy default agents if none exist, and sync any new defaults
    const existingAgents = readdirSync(AGENTS_DIR).filter(isAgentDefinitionFile);
    if (existsSync(DEFAULTS_DIR)) {
        const defaultAgents = readdirSync(DEFAULTS_DIR).filter(isAgentDefinitionFile);
        for (const file of defaultAgents) {
            if (!existingAgents.includes(file)) {
                copyFileSync(join(DEFAULTS_DIR, file), join(AGENTS_DIR, file));
            }
        }
    }
}

// ─── Agent Loader ───────────────────────────────────────────────────────────
export function loadAgentDefinition(filePath) {
    const raw = readFileSync(filePath, 'utf8');
    const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
    if (!fmMatch) return null;

    const parsedMeta = parseYaml(fmMatch[1]);
    const meta = normalizeAgentCliDefaults(parsedMeta);
    const body = fmMatch[2].trim();

    // Support both 'agent' (new) and 'persona' (legacy) type names
    const isAgentWrapper = meta.type === 'agent' || meta.type === 'persona';
    let agentAvailable = false;
    if (isAgentWrapper) {
        if (meta.uses_tool === 'auto') {
            // Available if any headless tool is installed — check all supported providers
            agentAvailable = !!whichBinary('gemini') || !!whichBinary('codex') || !!whichBinary('copilot') || !!whichBinary('claude')
                || !!whichBinary('kiro-cli') || !!whichBinary('aider') || !!process.env.OPENAI_API_KEY
                || !!process.env.ANTHROPIC_API_KEY || !!process.env.GROQ_API_KEY
                || !!process.env.OPENROUTER_API_KEY || !!process.env.GEMINI_API_KEY;
        } else {
            agentAvailable = !!whichBinary(meta.uses_tool);
        }
    }
    const binaryPath = isAgentWrapper ? null : whichBinary(meta.binary);
    const binaryAvailable = !!binaryPath;

    return {
        ...meta,
        body,
        filePath,
        binaryPath,
        available: isAgentWrapper ? agentAvailable : binaryAvailable,
        state: 'idle',
        currentTask: null,
        lastOutput: '',
        startTime: null,
        error: null,
        pid: null,
    };
}

export function loadAllAgents() {
    ensureDirectories();
    const files = readdirSync(AGENTS_DIR).filter(isAgentDefinitionFile);
    const agents = [];
    for (const file of files) {
        if (file === 'ollama.md') continue;
        // A single malformed persona file must not take down the whole CLI.
        // These files are user-editable and are also seeded from defaults/, so a
        // bad YAML frontmatter block here used to throw straight out of
        // `soupz-cli agents` with a raw stack trace.
        let agent;
        try {
            agent = loadAgentDefinition(join(AGENTS_DIR, file));
        } catch (err) {
            console.warn(`  ! Skipping agent "${file}": ${err.message.split('\n')[0]}`);
            continue;
        }
        if (agent?.id === 'ollama') continue;
        if (agent) agents.push(agent);
    }
    return agents;
}

// ─── Helpers ────────────────────────────────────────────────────────────────
export function isProcessRunning(name) {
    try {
        const result = execSync(`pgrep -f "${name}" 2>/dev/null`, { encoding: 'utf8' });
        return result.trim().length > 0;
    } catch {
        return false;
    }
}
