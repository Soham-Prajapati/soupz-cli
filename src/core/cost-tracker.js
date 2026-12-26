import chalk from 'chalk';

export class CostTracker {
    constructor() {
        this.costs = {
            gemini: { calls: 0, tokens: 0, cost: 0 },
            copilot: { calls: 0, tokens: 0, cost: 0, byModel: {} },
            total: 0
        };
        
        // Subscription rates and credits are not inferable from CLI model names.
        this.pricing = {};
    }

    track(agent, model, inputTokens, outputTokens) {
        const pricing = this.pricing[model] || { input: 0, output: 0 };
        const cost = (inputTokens * pricing.input + outputTokens * pricing.output) / 1000000;
        
        this.costs[agent] ||= { calls: 0, tokens: 0, cost: 0 };
        this.costs[agent].calls++;
        this.costs[agent].tokens += inputTokens + outputTokens;
        this.costs[agent].cost += cost;
        this.costs.total += cost;
        
        if (agent === 'copilot') {
            if (!this.costs.copilot.byModel[model]) {
                this.costs.copilot.byModel[model] = { calls: 0, tokens: 0, cost: 0 };
            }
            this.costs.copilot.byModel[model].calls++;
            this.costs.copilot.byModel[model].tokens += inputTokens + outputTokens;
            this.costs.copilot.byModel[model].cost += cost;
        }
    }

    display() {
        console.log(chalk.bold.cyan('\n💰 Cost Tracking\n'));
        console.log(chalk.gray('─'.repeat(60)));
        
        // Gemini
        const g = this.costs.gemini;
        console.log(chalk.blue('🔮 Gemini'));
        console.log(`   Calls: ${g.calls} | Tokens: ${g.tokens.toLocaleString()}`);
        
        // Copilot
        const c = this.costs.copilot;
        console.log(chalk.magenta('\n🐙 Copilot'));
        console.log(`   Calls: ${c.calls} | Tokens: ${c.tokens.toLocaleString()}`);
        
        // By model
        if (Object.keys(c.byModel).length > 0) {
            console.log(chalk.gray('   Models:'));
            for (const [model, stats] of Object.entries(c.byModel)) {
                console.log(`     ${model}: ${stats.calls} calls`);
            }
        }
        
        console.log(chalk.dim('   CLI pricing unavailable.'));
        console.log(chalk.gray('─'.repeat(60)) + '\n');
    }

    getSummary() {
        return {
            total: this.costs.total,
            gemini: this.costs.gemini,
            copilot: this.costs.copilot
        };
    }
}
