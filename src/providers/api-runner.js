/**
 * API-based AI Provider Runner
 * Handles providers that use API keys rather than CLI binaries.
 * Supports: Anthropic (Claude), OpenAI, Groq, OpenRouter, Google Gemini API
 */

export const SUPPORTED_API_PROVIDERS = {
    anthropic: {
        name: 'Anthropic (Claude)',
        envKey: 'ANTHROPIC_API_KEY',
        endpoint: 'https://api.anthropic.com/v1/messages',
        icon: '🧠',
    },
    openai: {
        name: 'OpenAI (GPT)',
        envKey: 'OPENAI_API_KEY',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        icon: '🤖',
    },
    groq: {
        name: 'Groq (Ultra-fast)',
        envKey: 'GROQ_API_KEY',
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        icon: '⚡',
    },
    openrouter: {
        name: 'OpenRouter',
        envKey: 'OPENROUTER_API_KEY',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        icon: '🌐',
    },
    gemini: {
        name: 'Google Gemini API',
        envKey: 'GEMINI_API_KEY',
        endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
        icon: '🔮',
    },
};

/**
 * Get available API providers (those with env keys set)
 */
export function getAvailableApiProviders() {
    return Object.entries(SUPPORTED_API_PROVIDERS)
        .filter(([, config]) => !!process.env[config.envKey])
        .map(([id, config]) => ({ id, ...config }));
}

// API endpoints require an explicit model. Never guess a model or send it
// to another provider just because a different API key is present.
export function getBestApiProvider(id = process.env.SOUPZ_API_PROVIDER, model = process.env.SOUPZ_API_MODEL) {
    const config = SUPPORTED_API_PROVIDERS[id];
    if (!config || !process.env[config.envKey] || !model?.trim()) return null;
    return { id, ...config, model: model.trim() };
}

export async function runWithApiProvider(prompt, systemPrompt = '', options = {}) {
    const provider = getBestApiProvider(options.provider, options.model);
    if (!provider) {
        throw new Error('Set SOUPZ_API_PROVIDER, SOUPZ_API_MODEL and the matching API key.');
    }

    const apiKey = process.env[provider.envKey];

    if (provider.id === 'anthropic') {
        return runAnthropic(prompt, systemPrompt, provider.model, apiKey, options);
    } else if (provider.id === 'gemini') {
        return runGeminiApi(prompt, systemPrompt, provider.model, apiKey, options);
    } else {
        // OpenAI-compatible: OpenAI, Groq, OpenRouter
        return runOpenAICompatible(prompt, systemPrompt, provider.model, apiKey, provider.endpoint, options);
    }
}

async function runAnthropic(prompt, systemPrompt, model, apiKey, options = {}) {
    const body = {
        model,
        max_tokens: options.maxTokens || 4096,
        messages: [{ role: 'user', content: prompt }],
        stream: true,
    };
    if (systemPrompt) body.system = systemPrompt;

    const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json',
        },
        body: JSON.stringify(body),
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`Anthropic API error ${res.status}: ${err}`);
    }

    return streamSSE(res, (event) => {
        if (event.type === 'content_block_delta') {
            return event.delta?.text || '';
        }
        return null;
    });
}

async function runOpenAICompatible(prompt, systemPrompt, model, apiKey, endpoint, options = {}) {
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const body = { model, messages, stream: true, [endpoint === SUPPORTED_API_PROVIDERS.openai.endpoint ? 'max_completion_tokens' : 'max_tokens']: options.maxTokens || 4096 };

    const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`API error ${res.status}: ${err}`);
    }

    return streamSSE(res, (event) => {
        return event.choices?.[0]?.delta?.content || null;
    });
}

async function runGeminiApi(prompt, systemPrompt, model, apiKey, options = {}) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${apiKey}&alt=sse`;
    const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: options.maxTokens || 4096 },
    };
    if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] };

    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });

    if (!res.ok) {
        const err = await res.text();
        throw new Error(`Gemini API error ${res.status}: ${err}`);
    }

    return streamSSE(res, (event) => {
        return event.candidates?.[0]?.content?.parts?.[0]?.text || null;
    });
}

/**
 * Generic SSE stream reader — yields text chunks
 */
async function* streamSSE(res, extractText) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const data = line.slice(6).trim();
            if (data === '[DONE]') return;
            try {
                const event = JSON.parse(data);
                const text = extractText(event);
                if (text) yield text;
            } catch { /* skip malformed lines */ }
        }
    }
}

/**
 * Simple non-streaming call — returns full response string
 * Used for routing decisions, quick classifications
 */
export async function callApiProvider(prompt, systemPrompt = '', options = {}) {
    const gen = await runWithApiProvider(prompt, systemPrompt, options);
    let result = '';
    for await (const chunk of gen) {
        result += chunk;
    }
    return result.trim();
}
