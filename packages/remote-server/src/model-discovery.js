import { tools, localModels } from '../../../src/agents/runtime.js';

const modelCache = new Map();
const CACHE_TTL = 60_000;

export async function probeAgentModels(agentId) {
    const cached = modelCache.get(agentId);
    if (cached && Date.now() - cached.probedAt < CACHE_TTL) return cached;
    const entry = { models: localModels(agentId), probedAt: Date.now() };
    modelCache.set(agentId, entry);
    return entry;
}

export async function discoverAllModels() {
    const result = {};
    for (const agentId of Object.keys(tools)) {
        const { models } = await probeAgentModels(agentId);
        result[agentId] = models;
    }
    return result;
}

export function categorizeModels(models) {
    if (!models || models.length === 0) return { reasoning: null, code: null, fast: null };
    return {
        reasoning: models.find(m => /claude.*sonnet|opus/i.test(m))
            || models.find(m => /claude/i.test(m))
            || models.find(m => /pro/i.test(m))
            || models[0],
        code: models.find(m => /codex(?!.*mini)/i.test(m))
            || models[0],
        fast: models.find(m => /mini/i.test(m))
            || models.find(m => /flash.*lite|lite/i.test(m))
            || models.find(m => /flash/i.test(m))
            || models[0],
    };
}

export function selectModelForTask(agentId, taskType) {
    const cached = modelCache.get(agentId);
    if (!cached) return null;
    const cat = categorizeModels(cached.models);
    return cat[taskType] || cat.fast || null;
}

export function clearModelCache() { modelCache.clear(); }
export function getModelCache() { return Object.fromEntries(modelCache); }
