// Each process gets its own parser. Some CLIs repeat streamed deltas in a
// completed message and then again in the final result.
export function getParser(id) {
    let streamed = false;
    let answered = false;
    const content = text => {
        if (typeof text !== 'string' || !text) return null;
        answered = true;
        return { type: 'content', text };
    };
    const delta = text => {
        if (text) streamed = true;
        return content(text);
    };
    const complete = text => {
        if (!text) return null;
        const duplicate = streamed;
        streamed = false;
        return duplicate ? null : content(text);
    };

    return line => {
        if (!line.trim()) return null;
        if (!['claude-code', 'claude', 'codex', 'copilot', 'gemini'].includes(id)) return content(line + '\n');
        let obj;
        try { obj = JSON.parse(line); } catch { return null; }
        if (!obj || obj.parent_tool_use_id || obj.data?.parentToolCallId) return null;
        const event = obj.type === 'stream_event' ? obj.event : obj;
        if (!event) return null;
        const { type, data } = event;
        if (type === 'turn.failed' || type === 'session.error' || event.is_error ||
            (type === 'result' && (event.status === 'error' || event.subtype?.startsWith('error'))) ||
            (type === 'error' && event.severity !== 'warning')) {
            const text = event.error?.message || data?.message || event.message || event.errors?.join?.('\n')
                || event.result || event.error || 'Agent failed';
            return { type: 'error', text: String(text) };
        }
        switch (type) {
            case 'item.completed':
                return event.item?.type === 'agent_message' ? content(event.item.text + '\n') : null;
            case 'content_block_delta':
                return event.delta?.type === 'text_delta' ? delta(event.delta.text) : null;
            case 'assistant':
                return complete(event.message?.content?.filter?.(c => c.type === 'text').map(c => c.text).join(''));
            case 'assistant.message_delta':
                return delta(data?.deltaContent);
            case 'assistant.message':
                return complete(data?.content);
            case 'message':
                if (event.role !== 'assistant') return null;
                return event.delta ? delta(event.content) : complete(event.content);
            case 'content':
                return content(event.content);
            case 'result':
                return answered ? null : content(event.result || event.response);
            default:
                return null;
        }
    };
}

export const parseGeminiOutput = getParser('gemini');
export const parseClaudeOutput = getParser('claude-code');
export const parseCopilotOutput = getParser('copilot');
export const parseKiroOutput = getParser('kiro');
