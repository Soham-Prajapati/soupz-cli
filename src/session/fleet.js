import chalk from 'chalk';
import { AgentSpawner } from '../agents/spawner.js';
import { readyTools, noReadyMessage } from '../agents/runtime.js';
import { explainAgentSelection } from '../agents/routing.js';
import { randomUUID } from 'crypto';
import { synthesizeResults } from './synthesis.js';
import { indicatesNeedsInput, recordAgentRunState, renderFleetView } from './monitoring.js';
import { RECIPES, RECIPE_CHAINS } from './recipes.js';

export const FleetMixin = {
    async getSmartRouting(prompt) {
        const choice = await this.orchestrator.routeAI(prompt);
        return { strategy: 'direct', agent: choice?.agent || null };
    },

    getTaskComplexity(prompt) {
        const words = prompt.split(/\s+/).length;
        if (words < 8) return 0;
        const multiStepSignals = [
            /\band\b.*\band\b/i, /\bthen\b/i, /\bfirst\b.*\bthen\b/i, /\b(also|additionally|plus)\b/i,
            /\b(both|all|every|each)\b/i, /\b(create|build|implement|design|fix|test|review|plan)\b.*\b(create|build|implement|design|fix|test|review|plan)\b/i,
            /\d+\.\s/, /[-*]\s.*\n[-*]\s/, /\b(full|complete|entire|whole|end-to-end)\b/i,
        ];
        const signalCount = multiStepSignals.filter(r => r.test(prompt)).length;
        const fleetSignals = [
            /\b(simultaneously|parallel|concurrently)\b/i,
            /\b(multiple|several|different)\b.*\b(files|pages|components|features|services)\b/i,
            /\b(frontend|backend|database|api|ui|server|client)\b.*\b(frontend|backend|database|api|ui|server|client)\b/i,
        ];
        const fleetCount = fleetSignals.filter(r => r.test(prompt)).length;
        if ((signalCount >= 4 && words > 30) || fleetCount >= 2 || words > 100) return 2;
        if (signalCount >= 2 || words > 50) return 1;
        return 0;
    },

    isComplexTask(prompt) { return this.getTaskComplexity(prompt) >= 1; },

    async orchestrateMultiAgent(prompt, primaryToolId) {
        const available = readyTools(this.registry);
        const agentNames = available.map(a => `${a.icon} ${a.id}`).join(', ');
        console.log(chalk.hex('#A855F7')(`\n  ⚡ Multi-Agent Orchestration (${available.length} kitchens: ${agentNames})`));

        let tasks;
        try {
            console.log(chalk.dim('  🔍 Analyzing task complexity…'));
            tasks = await this.orchestrator.decompose(prompt);
        } catch { tasks = null; }

        if (!tasks || tasks.length <= 1) {
            console.log(chalk.dim('  → Single-focus task, using smart routing with auto-delegation'));
            this.startSpinner(primaryToolId);
            const result = await this.orchestrator.routeAndRun(prompt, this.cwd);
            if (result) await this.processDelegations(result, primaryToolId);
            return;
        }

        console.log(chalk.hex('#4ECDC4')(`  📋 Decomposed into ${tasks.length} sub-tasks:\n`));
        const assignments = tasks.map((task, i) => {
            const toolId = this.pickAgentForTask(task.prompt || task.title, available)?.id || primaryToolId;
            const toolAgent = this.registry.get(toolId);
            console.log(chalk.hex('#4ECDC4')(`  ${i + 1}. `) + chalk.hex(toolAgent?.color || '#888')(`${toolAgent?.icon || '○'} ${toolId}`) + chalk.dim(` — ${task.title}`));
            return { ...task, toolId };
        });

        console.log(chalk.dim(`\n  ─── Parallel dispatch (${assignments.length} agents) ──────────────────────`));
        const startTime = Date.now();
        const results = await Promise.allSettled(assignments.map(a => {
            this.getAgentTokens(a.toolId).prompts++;
            return this.orchestrator.runOn(a.toolId, a.prompt, this.cwd);
        }));

        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        let successCount = 0;
        const outputs = [];
        for (let i = 0; i < results.length; i++) {
            const r = results[i];
            const a = assignments[i];
            if (r.status === 'fulfilled') {
                successCount++;
                outputs.push(r.value);
                console.log(chalk.green(`  ✔ ${a.title}`) + chalk.dim(` (${a.toolId})`));
            } else {
                console.log(chalk.red(`  ✖ ${a.title}: ${r.reason?.message}`) + chalk.dim(` (${a.toolId})`));
            }
        }
        console.log(chalk.hex('#4ECDC4')(`\n  ⚡ ${successCount}/${assignments.length} completed in ${elapsed}s`));
        for (const output of outputs) {
            if (output) await this.processDelegations(output, 'orchestrator');
        }
    },

    pickAgentForTask(taskText, available) {
        const choice = explainAgentSelection(taskText, available.map(a => a.id));
        return available.find(a => a.id === choice.agent);
    },

    async runSubAgents(prompt) {
        const available = readyTools(this.registry);
        if (available.length === 0) return console.log(chalk.red(noReadyMessage()));
        console.log(chalk.hex('#A855F7')(`\n  🧬 Sub-Agent Workflow — decomposing task into atomic steps…`));
        let tasks;
        try { tasks = await this.orchestrator.decompose(prompt); } catch { tasks = [{ title: 'Execute task', prompt: prompt }]; }
        console.log(chalk.dim(`  Generated ${tasks.length} sub-tasks.`));
        console.log(chalk.hex('#A855F7')(`  📝 Creating implementation plan…`));
        const plan = tasks.map(t => t.title).join('\n');
        const workerCount = Math.min(tasks.length, 4);
        console.log(chalk.hex('#4ECDC4')(`\n  📡 Spawning ${workerCount} isolated sub-agents based on the plan…\n`));
        const results = await Promise.all(tasks.slice(0, workerCount).map((task, i) => {
            return new Promise((resolve) => {
                const agent = this.pickAgentForTask(task.prompt || task.title, available);
                console.log(chalk.hex(agent.color || '#888')(`  ${i + 1}. Sub-agent [${agent.id}]`) + chalk.dim(` — ${task.title}`));
                const taskWithPlan = `Plan Context: ${plan}\n\nYour specific sub-task: ${task.prompt || task.title}`;
                new AgentSpawner(this.registry).run(agent.id, taskWithPlan, this.cwd).then(
                    output => resolve({ task: task.title, output, code: 0 }),
                    err => resolve({ task: task.title, output: err.message, code: err.exitCode || 1 }),
                );
            });
        }));

        console.log(chalk.hex('#A855F7')(`\n  🧠 Synthesis Phase — synthesizing sub-agent reports…\n`));
        await synthesizeResults(this, prompt, plan, results, available);
    },

    async runAgentTeam(prompt) {
        console.log(chalk.hex('#4ECDC4')(`\n  👥 Agent Team Workflow — starting collaborative discussion…\n`));
        const teamMembers = [
            { role: 'Architect', goal: 'Design the technical structure and choose patterns.' },
            { role: 'Developer', goal: 'Detail the implementation logic and write code snippets.' },
            { role: 'QA', goal: 'Identify potential edge cases, security risks, and bugs.' }
        ];
        let discussionHistory = `Problem to solve: "${prompt}"\n\n`;
        const available = readyTools(this.registry);
        if (available.length === 0) return console.log(chalk.red(noReadyMessage()));
        for (const member of teamMembers) {
            console.log(chalk.hex('#A855F7')(`  🗣️  ${member.role} is contributing to the plan…`));
            const turnPrompt = `We are a collaborative agent team.
Context so far:
${discussionHistory}

Your Role: ${member.role}
Your specific goal: ${member.goal}

Provide your expert input. Build upon what others have said. If you disagree, explain why. Keep it surgical.`;
            const agent = this.pickAgentForTask(turnPrompt, available);
            const out = await this.spawner.run(agent.id, turnPrompt, this.cwd);
            discussionHistory += `\n[${member.role} Input]:\n${out.trim()}\n`;
        }
        console.log(chalk.hex('#4ECDC4')(`\n  🧠 Final Synthesis — merging team intelligence…\n`));
        const finalSynthesisPrompt = `Review the following team discussion and produce the absolute best final implementation plan and result.
Team Discussion:
${discussionHistory}
Original Request: "${prompt}"`;
        await this.handleInput(finalSynthesisPrompt, false);
    },

    async spawnFleet(prompt) {
        const available = readyTools(this.registry);
        if (available.length === 0) return console.log(chalk.red('  No kitchens available for fleet deployment.'));
        let tasks;
        try {
            console.log(chalk.hex('#A855F7')(`\n  🚀 Fleet Deployment — analyzing task…`));
            tasks = await this.orchestrator.decompose(prompt);
        } catch { tasks = null; }
        if (!tasks || tasks.length <= 1) tasks = [{ title: 'Execute task', description: prompt }];

        const workerCount = Math.min(tasks.length, available.length, 4);
        if (!this._fleet) this._fleet = [];
        if (!this._fleetRuns) this._fleetRuns = [];
        const selectedTasks = tasks.slice(0, workerCount);
        const plan = selectedTasks
            .map((task, idx) => `${idx + 1}. ${task.title}: ${task.description || task.prompt || ''}`)
            .join('\n');
        const runId = randomUUID().slice(0, 8);
        console.log(chalk.hex('#4ECDC4')(`  📡 Deploying ${workerCount} hidden workers…\n`));

        const runWorkers = [];
        for (let i = 0; i < workerCount; i++) {
            const task = selectedTasks[i];
            const taskPrompt = task.description || task.title || prompt;
            const agent = this.pickAgentForTask(taskPrompt, available);
            console.log(chalk.hex(agent.color || '#888')(`  ${i + 1}. ${agent.icon} ${agent.id}`) + chalk.dim(` — ${task.title}`));
            const workerId = randomUUID().slice(0, 8);
            const runner = new AgentSpawner(this.registry);
            const worker = {
                id: workerId,
                task: task.title,
                agent: agent.id,
                startTime: Date.now(),
                status: 'running',
                output: '',
                error: null,
                proc: null,
            };
            const meterId = `fleet:${workerId}`;
            recordAgentRunState(this.meter, meterId, 'running', worker.startTime);
            this._fleet.push(worker);
            runWorkers.push(worker);
            const captureOutput = (chunk) => {
                worker.output += chunk.toString();
                worker.updatedAt = Date.now();
                if (worker.status === 'running' && indicatesNeedsInput(worker.output)) {
                    worker.status = 'needs-input';
                }
            };
            runner.on('spawn', (_, proc) => { worker.proc = proc; });
            runner.on('output', (_, chunk) => captureOutput(chunk.text));
            worker.done = new Promise((resolve) => {
                let settled = false;
                const finish = (code, error = null) => {
                    if (settled) return;
                    settled = true;
                    worker.exitCode = code;
                    worker.error = error;
                    worker.status = code === 0 && !error ? 'done' : 'failed';
                    worker.duration = Date.now() - worker.startTime;
                    recordAgentRunState(this.meter, meterId, worker.status === 'done' ? 'done' : 'error');
                    resolve({
                        task: worker.task,
                        output: worker.output,
                        code,
                        error,
                        agent: worker.agent,
                        workerId: worker.id,
                    });
                };
                runner.run(agent.id, taskPrompt, this.cwd).then(
                    () => finish(0),
                    err => finish(err.exitCode || 1, err.message),
                );
            });
        }

        const fleetRun = {
            id: runId,
            prompt,
            plan,
            status: 'running',
            startedAt: Date.now(),
            workerIds: runWorkers.map((w) => w.id),
            synthesis: null,
        };
        this._fleetRuns.push(fleetRun);

        // Background synthesis: complete hidden workers first, then produce one coordinated result.
        void (async () => {
            const results = await Promise.all(runWorkers.map((worker) => worker.done));
            fleetRun.finishedAt = Date.now();
            fleetRun.results = results;

            console.log(chalk.hex('#A855F7')(`\n  🧠 Fleet Synthesis (${runId}) — merging ${results.length} worker reports…\n`));
            try {
                const synthesis = await synthesizeResults(this, prompt, plan || 'Execute tasks in parallel.', results, available);
                fleetRun.synthesis = synthesis || null;
                fleetRun.status = 'synthesized';
                if (synthesis) {
                    this.pushToLog({ role: 'assistant', text: synthesis, ts: Date.now(), source: 'fleet', runId });
                }
            } catch (err) {
                fleetRun.status = 'failed';
                fleetRun.error = err?.message || 'Synthesis failed';
                console.log(chalk.red(`  ✖ Fleet synthesis failed: ${fleetRun.error}`));
            }
        })();
    },

    listFleetRuns() {
        if (!this._fleetRuns || this._fleetRuns.length === 0) {
            console.log(chalk.dim('  No fleet runs yet. Use /fleet "prompt" to start one.'));
            return;
        }
        console.log(chalk.bold('\n  🚀 Fleet Runs\n'));
        this._fleetRuns.slice(-10).reverse().forEach((run, idx) => {
            const status = run.status === 'running'
                ? chalk.yellow('● running')
                : run.status === 'synthesized'
                    ? chalk.green('✔ synthesized')
                    : chalk.red('✖ failed');
            const workerCount = Array.isArray(run.workerIds) ? run.workerIds.length : 0;
            const ageMs = (run.finishedAt || Date.now()) - (run.startedAt || Date.now());
            const seconds = Math.max(0, Math.round(ageMs / 1000));
            console.log(`  ${idx + 1}. ${chalk.bold(run.id)}  ${status}  ${chalk.dim(`${workerCount} workers · ${seconds}s`)}`);
            console.log(`     ${chalk.dim((run.prompt || '').slice(0, 110))}`);
        });
        console.log(chalk.dim('\n  /fleet result <run-id> to inspect synthesized output\n'));
    },

    showFleetRunResult(runId) {
        const runs = this._fleetRuns || [];
        if (!runs.length) {
            console.log(chalk.dim('  No fleet runs yet.'));
            return;
        }
        const target = runId
            ? runs.find((run) => run.id === runId)
            : runs[runs.length - 1];
        if (!target) {
            console.log(chalk.red(`  Fleet run ${runId} not found.`));
            return;
        }

        console.log(chalk.bold(`\n  🧾 Fleet Result ${target.id}\n`));
        console.log(chalk.dim(`  Status: ${target.status}`));
        if (target.error) console.log(chalk.red(`  Error: ${target.error}`));
        if (target.status === 'running') {
            console.log(chalk.dim('  Still running. Check again with /fleet result ' + target.id));
            return;
        }

        const synthesis = (target.synthesis || '').trim();
        if (!synthesis) {
            console.log(chalk.dim('  No synthesized output captured for this run.'));
            return;
        }

        console.log(chalk.dim('\n  ─────────────────────────────────────────────────────────────\n'));
        console.log(synthesis);
        console.log(chalk.dim('\n  ─────────────────────────────────────────────────────────────\n'));
    },

    showFleetStatus() {
        this.showFleetView();
    },

    showFleetView() {
        console.log(`\n${renderFleetView(this._fleet, this._fleetRuns)}\n`);
    },

    peekFleetWorker(id) {
        const worker = this._fleet?.find(w => w.id === id);
        if (!worker) return console.log(chalk.red(`  Worker ${id} not found.`));
        console.log(chalk.bold(`\n  📄 Output from worker ${id} (${worker.task})\n`));
        console.log(chalk.dim('─'.repeat(50)));
        console.log(worker.output || chalk.italic('  (no output yet)'));
        console.log(chalk.dim('─'.repeat(50)) + '\n');
    },

    async refreshAllModels() {
        console.log(chalk.dim('  Probing all kitchens for available utensils…'));
        try {
            const res = await fetch(`http://localhost:${process.env.SOUPZ_REMOTE_PORT || 7533}/api/models/refresh`, { method: 'POST' });
            if (res.ok) console.log(chalk.green('  ✔ All utensils refreshed!'));
            else console.log(chalk.red('  ✖ Refresh failed. Is the daemon running?'));
        } catch { console.log(chalk.red('  ✖ Connectivity error. Ensure daemon is on.')); }
    },

    showRecipes() {
        console.log(chalk.bold('\n  📖 Recipes — Pre-built Chef Workflows\n'));
        for (const r of RECIPES) {
            console.log(chalk.cyan(`  ${r.id}`));
            console.log(chalk.white(`    ${r.name} — ${r.desc}`));
            console.log(chalk.dim(`    /recipe ${r.id} "your project description"`));
            console.log(chalk.dim(`    Chefs: ${r.chefs}\n`));
        }
        console.log(chalk.dim('  Run: /recipe <id> "prompt"  — or — /chain to build your own\n'));
    },

    async runRecipe(input) {
        const match = input.match(/^([\w-]+)\s+"(.+)"$/s) || input.match(/^([\w-]+)\s+(.+)$/s);
        if (!match) {
            console.log(chalk.dim('  Usage: /recipe <recipe-id> "your prompt"'));
            console.log(chalk.dim('  Run /recipe list to see available recipes'));
            return;
        }
        const [, recipeId, prompt] = match;
        const chain = RECIPE_CHAINS[recipeId];
        if (!chain) return console.log(chalk.red(`  Recipe "${recipeId}" not found.`));
        await this.handleInput(`/chain ${chain} "${prompt}"`);
    }
};
