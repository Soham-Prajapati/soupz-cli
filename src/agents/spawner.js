import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { getParser } from './parsers.js';
import { canRetryStart, clearReadiness, tools } from './runtime.js';

function redact(line) {
    return line.replace(/(bearer\s+|(?:api[_-]?key|access_token|refresh_token|password|authorization)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1[redacted]')
        .replace(/\b(?:gh[pousr]_|github_pat_|sk-|AIza)[\w-]{10,}/g, '[redacted]');
}

export class AgentSpawner extends EventEmitter {
    constructor(registry, { spawnProcess = spawn } = {}) {
        super();
        this.registry = registry;
        this.spawnProcess = spawnProcess;
        this.processes = new Map();
        this.rawLog = '';
    }

    async run(agentId, prompt, cwd, options = {}) {
        const agent = this.registry.get(agentId);
        if (!agent) throw new Error(`Unknown agent: ${agentId}`);
        if (!agent.available) throw new Error(`Agent "${agent.name}" not installed`);
        if (!agent.headless) throw new Error(`Agent "${agent.name}" is monitor-only`);

        const args = [...agent.build_args];
        const model = String(options.model || agent.selectedModel || '').trim();
        if (model && tools[agentId]) args.splice(args.indexOf('{prompt}') - (['copilot', 'gemini'].includes(agentId) ? 1 : 0), 0, '--model', model);
        args[args.indexOf('{prompt}')] = prompt;
        const parser = getParser(agentId);
        this.rawLog = '';
        this.registry.updateState(agentId, {
            state: 'running', currentTask: prompt.length > 80 ? prompt.slice(0, 77) + '…' : prompt,
            startTime: Date.now(), lastOutput: '', error: null,
        });
        this.emit('status-change', agentId, 'running');

        return new Promise((resolve, reject) => {
            let proc, drainTimer, waitTimer;
            let fullOutput = '', stderr = '', diagnostic = '', failure = '';
            let settled = false;
            const buffers = { stdout: '', stderr: '' };
            const resetWait = () => {
                clearTimeout(waitTimer);
                waitTimer = setTimeout(() => this.emit('waiting', agentId), 15000);
                waitTimer.unref?.();
            };
            const processLine = (stream, line) => {
                line = redact(line);
                this.rawLog = (this.rawLog + line + '\n').slice(-200000);
                this.emit('raw', agentId, line + '\n', stream);
                if (stream === 'stderr') {
                    stderr = (stderr + line + '\n').slice(-12000);
                    return;
                }
                const parsed = parser(line);
                if (!parsed) {
                    if (!line.startsWith('{')) diagnostic = (diagnostic + line + '\n').slice(-4000);
                    return;
                }
                if (parsed.type === 'error') { failure = parsed.text; return; }
                resetWait();
                fullOutput += parsed.text;
                this.registry.updateState(agentId, { state: 'streaming', lastOutput: parsed.text.slice(0, 120) });
                this.emit('output', agentId, parsed);
            };
            const finish = (code, signal, error) => {
                if (settled) return;
                settled = true;
                clearTimeout(drainTimer);
                for (const [stream, line] of Object.entries(buffers)) if (line) processLine(stream, line);
                clearTimeout(waitTimer);
                this.processes.delete(agentId);
                if (!error && code === 0 && !failure && fullOutput.trim()) {
                    this.registry.updateState(agentId, { state: 'done', pid: null });
                    this.emit('status-change', agentId, 'done');
                    this.emit('done', agentId, fullOutput);
                    return resolve(fullOutput);
                }
                const message = failure || error?.message || stderr.trim() || diagnostic.trim()
                    || (signal ? 'Terminated by ' + signal : code ? 'Exited with code ' + code : 'Agent exited without an answer');
                const retryable = !proc?.killed && !fullOutput && (!!error || canRetryStart(message, code));
                if (retryable) clearReadiness(agentId);
                this.registry.updateState(agentId, { state: 'error', error: message, pid: null });
                this.emit('status-change', agentId, 'error');
                this.emit('error-event', agentId, message);
                reject(Object.assign(new Error(message), { exitCode: code || 1, retryable }));
            };
            try {
                proc = this.spawnProcess(agent.binaryPath || agent.binary, args, {
                    cwd: cwd || process.cwd(), env: { ...process.env, ...options.env }, stdio: ['ignore', 'pipe', 'pipe'],
                });
            } catch (error) { return finish(null, null, error); }
            this.processes.set(agentId, proc);
            this.registry.updateState(agentId, { pid: proc.pid });
            resetWait();
            for (const stream of Object.keys(buffers)) {
                proc[stream].setEncoding?.('utf8');
                proc[stream].on('data', chunk => {
                    if (settled) return;
                    const lines = (buffers[stream] + chunk).split(/\r?\n/);
                    buffers[stream] = lines.pop();
                    for (const line of lines) processLine(stream, line);
                });
            }
            // Normally close follows exit after stdio drains. Descendants may inherit pipes.
            proc.once('exit', (code, signal) => {
                if (settled) return;
                drainTimer = setTimeout(() => {
                    proc.stdout.destroy?.();
                    proc.stderr.destroy?.();
                    finish(code, signal);
                }, 250);
            });
            proc.once('close', finish);
            proc.once('error', error => finish(null, null, error));
            this.emit('spawn', agentId, proc);
        });
    }

    kill(agentId) {
        const proc = this.processes.get(agentId);
        if (proc) {
            proc.kill('SIGTERM');
            setTimeout(() => {
                if (this.processes.get(agentId) === proc) proc.kill('SIGKILL');
            }, 1500).unref();
        }
    }

    killAll() {
        for (const [id] of this.processes) this.kill(id);
    }

    isRunning(agentId) {
        return this.processes.has(agentId);
    }
}
