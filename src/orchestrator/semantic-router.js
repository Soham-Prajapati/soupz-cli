import { EventEmitter } from 'events';
import { execFile } from 'child_process';
import { callApiProvider, getBestApiProvider } from '../providers/api-runner.js';

import { readyTools, getAgentRuntimeReadiness } from '../agents/runtime.js';
import { explainAgentSelection } from '../agents/routing.js';

export class SemanticRouter extends EventEmitter {
    constructor(registry, contextManager, memory) {
        super();
        this.registry = registry;
        this.context = contextManager;
        this.memory = memory;
        this.routerMode = process.env.SOUPZ_ROUTER || 'local';

        this.semanticPatterns = {
            design: /\b(pretty|beautiful|ui|ux|interface|layout|design|wireframe|mockup|visual|aesthetic|user.?flow|screen|component|svg|icon|logo|brand|color|palette|typography|award|prototype|landing.?page|css|animation|gsap)\b/i,
            architecture: /\b(architect|system|design|structure|pattern|scalab|distributed|microservice|api|database|infra)\b/i,
            coding: /\b(fix|bug|implement|code|refactor|debug|function|class|method|error|crash)\b/i,
            research: /\b(explain|research|what|why|how|find|discover|learn|understand|compare|market|competitor|analysis)\b/i,
            planning: /\b(plan|roadmap|sprint|task|epic|story|timeline|milestone|schedule)\b/i,
            testing: /\b(test|qa|quality|bug|edge.?case|coverage|automation|e2e|unit)\b/i,
            devops: /\b(deploy|docker|kubernetes|ci.?cd|pipeline|infra|terraform|cloud|aws|gcp)\b/i,
            content: /\b(write|content|blog|article|documentation|readme|guide|tutorial|copy|marketing)\b/i,
            strategy: /\b(strategy|business|market|competitor|revenue|growth|investor|pitch|positioning)\b/i,
            orchestration: /\b(coordinate|orchestrate|complex|multiple.steps|end.to.end|full.project|full.stack|everything|breakdown|multi.step)\b/i,
            'file-operations': /\b(file|read|write|create|delete|search|grep|find)\b/i,
            'code-analysis': /\b(analyze|review|inspect|check|lint|format|structure)\b/i,
            finance: /\b(finance|financial|revenue|profit|loss|cash.?flow|valuation|DCF|IRR|NPV|cap.?table|funding|runway|burn|EBITDA|LTV|CAC|payback|raise|Series|seed.?round|unit.?economics)\b/i,
            legal: /\b(legal|contract|terms|privacy|GDPR|compliance|liability|IP|trademark|copyright|NDA|SAFE|incorporation|equity|vesting)\b/i,
            growth: /\b(growth|viral|retention|churn|conversion|funnel|A.?B.?test|DAU|MAU|activation|onboarding|referral|NPS|engagement|product.?led|PLG)\b/i,
            mobile: /\b(mobile|iOS|Android|React.?Native|Expo|app|phone|tablet|native|push.?notification|App.?Store|Play.?Store)\b/i,
            'ai-engineering': /\b(LLM|GPT|Claude|Gemini|embedding|vector|RAG|retrieval|fine.?tune|prompt|MCP|tool.?use|function.?calling|inference|token|context.?window|langchain)\b/i,
            security: /\b(security|OWASP|vulnerability|auth|authentication|authorization|XSS|CSRF|injection|encrypt|token|JWT|session|pentest|threat)\b/i,
        };
    }

    /** Route via API key provider (Anthropic/OpenAI/Groq/OpenRouter) */
    async _aiRouteViaApi(prompt, candidates, provider) {
        const options = candidates.map(c => {
            const desc = (c.description || c.capabilities?.slice(0, 3)?.join(', ') || 'general').slice(0, 80);
            return `${c.id}: ${desc}`;
        }).join('\n');

        const routingPrompt = `Pick the single best id from this list for the given task. Reply with ONLY the id, nothing else.\n\n${options}\n\nTask: ${prompt.slice(0, 400)}\nAnswer:`;

        try {
            const raw = await callApiProvider(routingPrompt, 'You are a routing engine. Reply with only the agent id.', { provider: provider.id, model: provider.model });
            const picked = raw.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
            let match = candidates.find(c => c.id === picked);
            if (!match) match = candidates.find(c => picked.startsWith(c.id) || c.id.startsWith(picked));
            if (match) return { agent: match.id, name: match.name, method: `api-${provider.id}` };
        } catch { /* fall through */ }
        return null;
    }

    /** Route via Copilot (smarter but slower — 5-10s) */
    async _aiRouteCopilot(prompt, candidates) {
        const options = candidates.map(c => {
            const desc = (c.description || c.capabilities?.slice(0, 3)?.join(', ') || 'general').slice(0, 80);
            return `${c.id}: ${desc}`;
        }).join('\n');

        const routingPrompt = `You are a routing engine. Pick the single best id from this list for the given task. Reply with ONLY the id, nothing else. No explanation.

${options}

Task: ${prompt.slice(0, 400)}
Answer:`;

        return new Promise((resolve) => {
            const model = process.env.SOUPZ_COPILOT_ROUTING_MODEL;
            execFile('copilot', ['--silent', ...(model ? ['--model', model] : []), '-p', routingPrompt, '--allow-all-tools'], {
                timeout: 30000,
                maxBuffer: 1024 * 64,
            }, (err, stdout) => {
                if (err) { resolve(null); return; }
                const raw = stdout.trim().toLowerCase().replace(/[^a-z0-9-_ \n]/g, '').trim();
                const picked = raw.split(/[\s,\n]+/)[0];
                let match = candidates.find(c => c.id === picked);
                if (!match) match = candidates.find(c => picked.startsWith(c.id) || c.id.startsWith(picked));
                if (!match) match = candidates.find(c => picked.includes(c.id) || c.id.includes(picked));
                if (!match) match = candidates.find(c => c.name.toLowerCase().includes(picked));
                if (match) { resolve({ agent: match.id, name: match.name, method: 'copilot-ai' }); return; }
                resolve(null);
            });
        });
    }

    async _smartRoute(prompt, candidates) {
        if (this.routerMode === 'api') {
            const provider = getBestApiProvider();
            if (provider) return this._aiRouteViaApi(prompt, candidates, provider);
        }
        if (this.routerMode === 'copilot' && getAgentRuntimeReadiness('copilot').ready) {
            return this._aiRouteCopilot(prompt, candidates);
        }
        return null;
    }

    /** Synchronous route — rule-based only (backward compat) */
    route(prompt, options = {}) {
        return this._routeRuleBased(prompt, options);
    }

    async routeAI(prompt, options = {}) {
        const agents = readyTools(this.registry);
        if (!agents.length) return null;
        if (!options.forceAgent && agents.length > 1) {
            const choice = await this._smartRoute(prompt, agents);
            if (choice) return { ...choice, reason: 'AI router', confidence: 0.9, alternatives: [] };
        }
        return this._routeRuleBased(prompt, options);
    }

    /** Use the configured router with a local rules fallback */
    async routePersonaAI(prompt) {
        const personas = this.registry.personas();
        if (personas.length === 0) return null;

        const aiResult = await this._smartRoute(prompt, personas);
        if (aiResult) {
            const persona = personas.find(p => p.id === aiResult.agent);
            return {
                agent: aiResult.agent, score: 100, name: aiResult.name,
                method: aiResult.method,
                systemPrompt: persona?.system_prompt || persona?.body || '',
            };
        }

        // Fallback to rule-based only when all AI unavailable
        return this._routePersonaRuleBased(prompt);
    }

    /** Rule-based persona routing (fallback) */
    routePersona(prompt) {
        return this._routePersonaRuleBased(prompt);
    }

    /** Rule-based agent/tool routing (fallback when all AI unavailable) */
    _routeRuleBased(prompt, options = {}) {
        const ids = readyTools(this.registry).map(a => a.id);
        if (!ids.length) return null;
        if (ids.includes(options.forceAgent)) return { agent: options.forceAgent, reason: 'User override', confidence: 1, method: 'rules' };
        const result = explainAgentSelection(prompt, ids);
        return { ...result, reason: result.justification.reason, alternatives: result.justification.candidates.slice(1) };
    }

    _routePersonaRuleBased(prompt) {
        const personas = this.registry.personas();
        if (personas.length === 0) return null;

        const lower = prompt.toLowerCase();
        const scores = personas.map((p) => {
            let score = p.grade || 50;
            const keywords = p.routing_keywords || [];
            for (const kw of keywords) {
                if (lower.includes(kw.toLowerCase())) score += 15;
            }
            const caps = p.capabilities || [];
            for (const [category, pattern] of Object.entries(this.semanticPatterns)) {
                if (pattern.test(prompt)) {
                    if (caps.includes(category)) score += 25;
                    if (caps.includes(`${category}-expert`)) score += 35;
                }
            }
            const usageCount = p.usage_count || 0;
            score += Math.min(usageCount * 0.5, 10);
            return { agent: p.id, score, name: p.name, method: 'rules', systemPrompt: p.system_prompt || p.body || '' };
        });

        scores.sort((a, b) => b.score - a.score);
        const best = scores[0];
        if (best.score <= 55) return null;
        return best;
    }
}
