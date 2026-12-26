import { priority } from './runtime.js';

const ROUTING_SIGNALS = {
    code: ['code', 'function', 'bug', 'fix', 'debug', 'implement', 'typescript', 'javascript', 'python', 'module', 'feature'],
    architecture: ['architecture', 'system design', 'tradeoff', 'boundary', 'scalable', 'design pattern', 'refactor'],
    research: ['research', 'analyze', 'benchmark', 'compare', 'insight', 'study', 'market', 'summarize'],
    github: ['github', 'pull request', 'pr', 'issue', 'workflow', 'action', 'merge', 'branch', 'commit'],
    devops: ['devops', 'infra', 'deploy', 'docker', 'kubernetes', 'k8s', 'terraform', 'pipeline', 'ci', 'cd', 'aws', 'gcp', 'azure'],
    privacy: ['local', 'offline', 'privacy', 'on-device', 'airgapped', 'no cloud'],
    product: ['ux', 'ui', 'design', 'user journey', 'persona', 'prototype', 'content', 'copy'],
    security: ['security', 'auth', 'authorization', 'threat', 'vulnerability', 'compliance', 'privacy policy'],
};

const AGENT_SIGNAL_WEIGHTS = {
    codex:       { code: 1.35, architecture: 1.2, research: 0.8, github: 1.0, devops: 0.85, privacy: 0.5, product: 0.7, security: 1.0 },
    gemini:      { code: 0.95, architecture: 1.0, research: 1.4, github: 0.75, devops: 0.8, privacy: 0.55, product: 1.15, security: 0.95 },
    copilot:     { code: 1.1, architecture: 0.95, research: 0.75, github: 1.4, devops: 1.0, privacy: 0.45, product: 0.7, security: 0.85 },
    'claude-code': { code: 1.25, architecture: 1.35, research: 0.95, github: 0.85, devops: 0.95, privacy: 0.5, product: 1.0, security: 1.35 },
    kiro:        { code: 0.85, architecture: 1.0, research: 0.75, github: 0.65, devops: 1.45, privacy: 0.5, product: 0.6, security: 0.9 },
};

function normalizeText(text = '') {
    return String(text || '').toLowerCase();
}

function scorePromptSignals(prompt = '') {
    const lower = normalizeText(prompt);
    const signals = [];
    for (const [signal, keywords] of Object.entries(ROUTING_SIGNALS)) {
        const matched = keywords.filter((kw) => new RegExp(`\\b${kw}\\b`).test(lower));
        if (matched.length > 0) {
            signals.push({ signal, hits: matched.length, keywords: matched.slice(0, 6) });
        }
    }
    return signals;
}

function buildAgentScorecard(prompt = '', availableAgents = []) {
    const signalScores = scorePromptSignals(prompt);
    const signalMap = new Map(signalScores.map((item) => [item.signal, item.hits]));
    const lowerPrompt = normalizeText(prompt);
    const isComplexPrompt = /\b(complex|end-to-end|full stack|production|architecture|orchestration|multi-service|distributed)\b/.test(lowerPrompt);
    const candidates = [];

    for (const agent of availableAgents) {
        const weights = AGENT_SIGNAL_WEIGHTS[agent] || {};
        let score = agent === 'claude-code' ? 0.15 : 0;
        const reasons = [];

        for (const [signal, hits] of signalMap.entries()) {
            const weight = Number(weights[signal] || 0.5);
            const contribution = hits * weight;
            score += contribution;
            if (contribution > 0) {
                reasons.push(`${signal} x${hits} @ ${weight.toFixed(2)}`);
            }
        }

        const complexityBoost = isComplexPrompt ? 0.35 : 0;
        if (complexityBoost > 0 && (agent === 'codex' || agent === 'claude-code' || agent === 'gemini')) {
            score += complexityBoost;
            reasons.push(`complexity bonus ${complexityBoost.toFixed(2)}`);
        }

        candidates.push({
            agent,
            score: Number(score.toFixed(3)),
            reasons,
        });
    }

    candidates.sort((a, b) => b.score - a.score);
    return { signalScores, candidates };
}

export function explainAgentSelection(prompt = '', availableAgents = []) {
    const agents = priority.filter(id => availableAgents?.includes(id));
    if (agents.length === 0) {
        return {
            agent: null,
            confidence: 0,
            method: 'reasoning-scorecard-v2',
            justification: {
                selected: null,
                reason: 'No ready agents.',
                candidates: [],
                signals: [],
            },
        };
    }

    const { signalScores, candidates } = buildAgentScorecard(prompt, agents);
    const selected = candidates[0]?.agent || agents[0];
    const top = candidates[0]?.score || 0;
    const second = candidates[1]?.score || 0;
    const margin = Math.max(0, top - second);
    const confidence = Math.max(0.2, Math.min(0.98, 0.5 + (margin * 0.15)));

    return {
        agent: selected,
        confidence: Number(confidence.toFixed(2)),
        method: 'reasoning-scorecard-v2',
        justification: {
            selected,
            reason: candidates.length > 1
                ? `Selected ${selected} with highest score (${top.toFixed(2)}) over ${candidates[1].agent} (${second.toFixed(2)}).`
                : `Selected ${selected} as the only available agent.`,
            candidates: candidates.map((c) => ({ agent: c.agent, score: c.score, reasons: c.reasons.slice(0, 4) })),
            signals: signalScores,
        },
    };
}

export async function selectAgent(prompt, availableAgents, options = {}) {
    const explained = explainAgentSelection(prompt, availableAgents);
    if (options?.withJustification) return explained;
    return explained.agent;
}
