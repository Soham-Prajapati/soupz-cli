#!/usr/bin/env node

// ─── Memory Boost ───────────────────────────────────────────────────────────
// If we haven't boosted the heap memory yet, re-spawn with 4GB.
if (process.argv[2] !== 'ask' && process.env.SOUPZ_BOOSTED !== 'true' && (!process.env.NODE_OPTIONS || !process.env.NODE_OPTIONS.includes('--max-old-space-size'))) {
    const { spawnSync } = await import('child_process');
    const env = { 
        ...process.env, 
        SOUPZ_BOOSTED: 'true',
        NODE_OPTIONS: (process.env.NODE_OPTIONS || '') + ' --max-old-space-size=4096' 
    };
    const res = spawnSync(process.argv[0], process.argv.slice(1), { env, stdio: 'inherit' });
    process.exit(res.status ?? 0);
}

import '../src/env.js';

import chalk from 'chalk';
import { ensureDirectories } from '../src/config.js';
import { autoImport } from '../src/auto-import.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const PACKAGE_JSON_PATH = fileURLToPath(new URL('../package.json', import.meta.url));
const VERSION = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')).version;


// Auto-import agents on startup (silent)
ensureDirectories();
if (process.argv[2] !== 'ask') autoImport();

import meow from 'meow';

const cli = meow(`
    Usage
      $ soupz-cli [command] [options]

    Commands
      agents      List all installed kitchens (agents)
      auth        Authenticate with Supabase
      sync        Synchronize database schemas
      ask         Send a single prompt to the default agent

    Options
      --lan                         Allow paired phones on trusted Wi-Fi (unencrypted)
      --cloud, -c                   Start a Pinggy tunnel for internet access
      --port, -p <port>             Override the default local daemon port (7533)
      --yolo                        Skip interactive confirmations (dangerously skip permissions)
      --dangerously-skip-permissions Alias for --yolo
      --no-open                     Prevent the browser from opening automatically
      --no-motion                   Use static status lines instead of animation
      --version, -v                 Print the version
      --help, -h                    Show this help menu
`, {
    importMeta: import.meta,
    argv: process.argv[2] === 'ask' ? ['ask'] : process.argv.slice(2),
    version: `soupz-cli v${VERSION}`,
    flags: {
        lan: { type: 'boolean' },
        cloud: { type: 'boolean', shortFlag: 'c' },
        port: { type: 'string', shortFlag: 'p' },
        yolo: { type: 'boolean' },
        dangerouslySkipPermissions: { type: 'boolean' },
        motion: { type: 'boolean', default: true },
        open: { type: 'boolean', default: true }
    }
});

import fs from 'fs';
import path from 'path';

const commandArgs = [];
for (const arg of cli.input) {
    if (arg.includes('=')) {
        const [key, ...valParts] = arg.split('=');
        const val = valParts.join('=');
        process.env[key] = val;
        
        // Persist to .env
        const envPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../.env');
        let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
        const regex = new RegExp(`^${key}=.*$`, 'm');
        if (regex.test(envContent)) {
            envContent = envContent.replace(regex, `${key}=${val}`);
        } else {
            envContent += `\n${key}=${val}\n`;
        }
        fs.writeFileSync(envPath, envContent.replace(/\n{3,}/g, '\n\n').trim() + '\n');
        console.log(chalk.green(`  ✔ Saved config: ${key}=${val}`));
    } else {
        commandArgs.push(arg);
    }
}

const command = commandArgs[0];
const args = commandArgs.slice(1);
const options = cli.flags;

if (!options.motion) {
    process.env.SOUPZ_REDUCE_MOTION = '1';
}

if (command === 'version' || options.version) {
    console.log(`soupz-cli v${VERSION}`);
    process.exit(0);
}

if (options.yolo || options.dangerouslySkipPermissions) {
    process.env.SOUPZ_YOLO = '1';
}

const DAEMON_PORT = parseInt(options.port || process.env.SOUPZ_REMOTE_PORT || '7533', 10);

if (command === 'agents') {
    await listAgents();
    process.exit(0);
}

if (command === 'auth') {
    await handleAuth(args);
    process.exit(0);
}

if (command === 'supabase' || command === 'sync') {
    await handleSupabase(args);
    process.exit(0);
}

if (command === 'ask') {
    await handleAsk(process.argv.slice(3));
} else {
    await startDaemon(options);
}

// ─── Daemon ───────────────────────────────────────────────────────────────────

async function startDaemon(options) {
    ensureDirectories();
    process.env.SOUPZ_REMOTE_PORT = String(DAEMON_PORT);

    const header = chalk.hex('#6C63FF').bold('Soupz CLI daemon') + chalk.dim(` v${VERSION}`);
    console.log(`\n  ${header}\n`);

    
    let pinggyTunnelProc;
    async function startPinggy(tunnelPort) {
        console.log(chalk.dim('  🌍 Starting Pinggy tunnel...'));
        const { spawn } = await import('child_process');
        pinggyTunnelProc = spawn('ssh', [
            '-p', '443',
            `-R0:127.0.0.1:${tunnelPort}`,
            '-o', 'StrictHostKeyChecking=no',
            '-o', 'ServerAliveInterval=30',
            'a.pinggy.io'
        ], {
            stdio: ['ignore', 'pipe', 'pipe']
        });
        
        const stopPinggy = () => pinggyTunnelProc.kill();
        process.once('exit', stopPinggy);
        pinggyTunnelProc.once('close', () => {
            process.off('exit', stopPinggy);
            delete process.env.SOUPZ_TUNNEL_URL;
        });
        await new Promise((resolve, reject) => {
            pinggyTunnelProc.once('error', reject);
            pinggyTunnelProc.once('close', () => reject(new Error('Pinggy closed before providing a URL')));
            const onData = (buf) => {
                const text = buf.toString();
                const match = text.match(/https:\/\/[a-z0-9-.]+\.pinggy-free\.link/i);
                if (match) {
                    process.env.SOUPZ_TUNNEL_URL = match[0];
                    pinggyTunnelProc.stdout.off('data', onData);
                    pinggyTunnelProc.stderr.off('data', onData);
                    resolve();
                }
            };
            pinggyTunnelProc.stdout.on('data', onData);
            pinggyTunnelProc.stderr.on('data', onData);
        });
    }

    let startRemoteServer;
    try {
        ({ startRemoteServer } = await import('../packages/remote-server/src/index.js'));
    } catch (err) {
        console.error(chalk.red(`  ✖ Failed to load daemon: ${err.message}`));
        console.error(chalk.dim('  Run: npm install (in the soupz-cli checkout directory)'));
        process.exit(1);
    }

    if (options.lan || process.env.SOUPZ_BIND_HOST === '0.0.0.0') {
        console.log('  Warning: LAN traffic is not encrypted. Use only on a trusted network.');
    }
    const serverInfo = await startRemoteServer(DAEMON_PORT, {
        silent: true, lan: options.lan,
        startTunnel: options.cloud ? startPinggy : undefined,
    });

    if (!serverInfo) {
        if (options.cloud) console.log(chalk.yellow('  Tunnel skipped. Run /tunnel in the session that owns the daemon.'));
        // Port already in use — daemon already running
        console.log(chalk.yellow(`  ⚡ Web daemon is already running in the background (port ${DAEMON_PORT})`));
        console.log(chalk.dim(`  Open http://localhost:${DAEMON_PORT} or use --port to start a separate workspace.\n`));
        // Do NOT exit here! We still want to launch the interactive REPL.
    } else {
        const localUrl = `http://localhost:${serverInfo.port}`;
        const webapp = process.env.SOUPZ_APP_URL?.replace(/\/+$/, '');
        const browserUrl = webapp ? `${webapp}/dashboard?remote=${encodeURIComponent(localUrl)}` : localUrl;
        console.log(`  ${chalk.bold('Dashboard:')} ${chalk.cyan(browserUrl)}`);
        if (!options.lan && !options.cloud) {
            console.log('  Phone access: use --lan on trusted Wi-Fi or --cloud from anywhere.');
        } else if (!serverInfo.getCode().remoteBaseUrl) {
            console.log('  No network address found. Connect to Wi-Fi and restart with --lan.');
        }

        async function printPairingBlock(pairing) {
            if (!pairing.remoteBaseUrl) return null;
            const QRCode = (await import('qrcode')).default;
            const connectUrl = pairing.connectUrl;
            const tunnelUrl = process.env.SOUPZ_TUNNEL_URL || process.env.SOUPZ_TUNNEL_URLS || '';

            // Generate ASCII QR code for terminal
            let qrAscii = '';
            try {
                qrAscii = await QRCode.toString(connectUrl, { type: 'terminal', small: true, errorCorrectionLevel: 'L' });
            } catch { /* QR generation failed, skip */ }

            console.log(`  ${chalk.bold('Status:')}   ${chalk.green('● Online')}  ${chalk.dim(`localhost:${serverInfo.port}`)}`);
            console.log(`  ${chalk.bold('Code:')}     ${chalk.hex('#F59E0B').bold(pairing.code)}  ${chalk.dim(`(expires in ${pairing.expiresIn}s)`)}`);
            console.log(`  ${chalk.bold('Connect:')}  ${chalk.cyan(connectUrl)}\n`);

            if (qrAscii) {
                console.log(chalk.dim('  Scan with your phone camera:\n'));
                // Indent QR code for visual alignment
                const indented = qrAscii.split('\n').map(line => `    ${line}`).join('\n');
                console.log(indented);
                console.log();
            }

            if (tunnelUrl) {
                console.log(`  ${chalk.bold('Tunnel:')}   ${chalk.cyan(tunnelUrl)}`);
                console.log(chalk.dim('  Phone can connect over internet using this tunnel target.\n'));
            }

            const shouldAnimateCountdown =
                process.stdout.isTTY
                && process.env.TERM !== 'dumb'
                && process.env.SOUPZ_SHOW_CODE_TIMER === '1';

            if (!shouldAnimateCountdown) {
                console.log(chalk.dim(`  Code expires in ${pairing.expiresIn}s.`));
                return null;
            }

            // Print the initial code valid state, but do not animate via setInterval 
            // as it overwrites the REPL prompt at the bottom of the terminal.
            const expiresAt = Date.now() + pairing.expiresIn * 1000;
            const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
            const mins = Math.floor(remaining / 60);
            const secs = remaining % 60;
            const timeStr = `${mins}:${String(secs).padStart(2, '0')}`;
            const bar = '█'.repeat(Math.ceil(remaining / 10)) + chalk.dim('░'.repeat(Math.max(0, 30 - Math.ceil(remaining / 10))));
            console.log(`  ${chalk.dim('Code valid:')} ${bar} ${chalk.hex('#F59E0B')(timeStr)}`);
            
            return null;
        }

        let activeCountdown = (options.lan || options.cloud) ? await printPairingBlock(serverInfo.getCode()) : null;

        if (options.open) console.log(chalk.dim('\n  Opening browser...'));
        console.log(chalk.dim('  Press Ctrl+C to stop.\n'));

        // Opening the laptop must not consume the phone's single-use code.
        if (options.open) {
            const { execFile } = await import('child_process');
            if (process.platform === 'darwin') execFile('open', [browserUrl]);
            else if (process.platform === 'linux') execFile('xdg-open', [browserUrl]);
            else if (process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', browserUrl]);
        }

        // Handle refresh — show updated code with new QR
        if (options.lan || options.cloud) serverInfo.onCodeRefresh?.(async (newPairing) => {
            if (activeCountdown) clearInterval(activeCountdown);
            console.log(chalk.dim('\n\n  --- Code refreshed ---\n'));
            activeCountdown = await printPairingBlock(newPairing);
        });

        // Re-bind SIGINT/SIGTERM to kill the spawner along with the daemon
        process.removeAllListeners('SIGINT');
        process.removeAllListeners('SIGTERM');

        process.on('SIGINT', () => {
            if (activeCountdown) clearInterval(activeCountdown);
            console.log(chalk.dim('\n  Stopping daemon...'));
            serverInfo.stop();
            if (typeof spawner !== 'undefined' && spawner.killAll) spawner.killAll();
            if (typeof contextManager !== 'undefined' && contextManager.save) contextManager.save();
            process.exit(0);
        });

        process.on('SIGTERM', () => {
            if (activeCountdown) clearInterval(activeCountdown);
            serverInfo.stop();
            if (typeof spawner !== 'undefined' && spawner.killAll) spawner.killAll();
            if (typeof contextManager !== 'undefined' && contextManager.save) contextManager.save();
            process.exit(0);
        });
    }

    // ── Interactive Session (Restored) ──────────────────────────────────────
    const { AgentRegistry } = await import('../src/agents/registry.js');
    const { AgentSpawner } = await import('../src/agents/spawner.js');
    const { Orchestrator } = await import('../src/orchestrator/router.js');
    const { ContextManager } = await import('../src/context/manager.js');
    const { MemoryStore } = await import('../src/memory/store.js');
    const { GradingSystem } = await import('../src/grading/scorer.js');
    const { AuthManager } = await import('../src/auth/manager.js');
    const { UserAuth } = await import('../src/auth/user-auth.js');
    const { Session } = await import('../src/session.js');
    const { TokenCompressor } = await import('../src/core/token-compressor.js');
    const { StallMonitor } = await import('../src/core/stall-monitor.js');
    const { MCPClient } = await import('../src/mcp/client.js');
    const { MemoryPool } = await import('../src/memory/pool.js');

    const registry = new AgentRegistry();
    await registry.init();
    const spawner = new AgentSpawner(registry);
    const mcpClient = new MCPClient();
    const compressor = new TokenCompressor();
    const kitchenMonitor = new StallMonitor();
    const memory = new MemoryStore();
    const memoryPool = new MemoryPool();
    const auth = new AuthManager(registry);
    const userAuth = new UserAuth();
    const grading = new GradingSystem();
    const contextManager = new ContextManager();
    const orchestrator = new Orchestrator(registry, spawner, contextManager, memory, mcpClient);
    const cwd = process.cwd();

    const session = new Session({ 
        registry, 
        spawner, 
        orchestrator, 
        contextManager, 
        memory, 
        grading, 
        auth, 
        userAuth, 
        cwd, 
        compressor, 
        kitchenMonitor, 
        mcpClient, 
        memoryPool 
    });
    if (options.yolo || options.dangerouslySkipPermissions) session.yolo = true;
    session._cloudKitchen = serverInfo;
    if (pinggyTunnelProc && process.env.SOUPZ_TUNNEL_URL) {
        session._tunnel = { proc: pinggyTunnelProc, url: process.env.SOUPZ_TUNNEL_URL };
        pinggyTunnelProc.once('close', () => { session._tunnel = null; });
    }
    
    // Give a visual separation before the REPL starts
    console.log(chalk.dim('  ──────────────────────────────────────────'));
    await session.init();
}

// ─── Utility Commands ─────────────────────────────────────────────────────────

async function handleAsk([agentId, promptStr, ...restArgs]) {
    const { AgentRegistry } = await import('../src/agents/registry.js');
    const { AgentSpawner } = await import('../src/agents/spawner.js');
    
    const registry = new AgentRegistry();
    await registry.init();

    const spawner = new AgentSpawner(registry);

    let forcedModel = null;
    let raw = false;
    const promptTokens = [];
    for (let i = 0; i < restArgs.length; i++) {
        const token = restArgs[i];
        if (token === '--raw') { raw = true; continue; }
        if (token === '--model' && restArgs[i + 1]) {
            forcedModel = String(restArgs[i + 1] || '').trim() || null;
            i += 1;
            continue;
        }
        promptTokens.push(token);
    }

    const fullPrompt = [promptStr, ...promptTokens].join(' ');

    const { readyTools, noReadyMessage } = await import('../src/agents/runtime.js');
    const { explainAgentSelection } = await import('../src/agents/routing.js');
    const ready = agentId === 'auto' ? readyTools(registry).map(a => a.id) : [];
    const selected = agentId === 'auto' ? explainAgentSelection(fullPrompt, ready).agent : agentId;
    if (raw) spawner.on('raw', (_, line) => process.stderr.write(line));
    spawner.on('output', (_, data) => process.stdout.write(data.text));
    spawner.on('waiting', id => console.error(`Still waiting for ${id}. Press Ctrl+C to cancel.`));
    const cancel = () => spawner.killAll();
    process.once('SIGTERM', cancel);
    process.once('SIGINT', cancel);
    try {
        if (!selected) throw new Error(noReadyMessage());
        if (agentId === 'auto') console.error('Auto → ' + selected);
        let answer;
        try {
            answer = await spawner.run(selected, fullPrompt, process.cwd(), { model: forcedModel });
        } catch (error) {
            const next = ready.find(id => id !== selected);
            if (!next || !error.retryable) throw error;
            console.error(`${selected}: ${error.message}. Retrying with ${next}.`);
            answer = await spawner.run(next, fullPrompt, process.cwd());
        }
        if (!answer.endsWith('\n')) process.stdout.write('\n');
    } catch (e) {
        process.stderr.write(`✖ Agent error: ${e.message}\n`);
        process.exitCode = e.exitCode || 1;
    } finally {
        process.off('SIGTERM', cancel);
        process.off('SIGINT', cancel);
    }
}

async function listAgents() {
    const { AgentRegistry } = await import('../src/agents/registry.js');
    const registry = new AgentRegistry();
    await registry.init();

    const cliBased = registry.list().filter((a) => a.type !== 'persona' && a.type !== 'agent');
    const specialists = registry.list().filter((a) => a.type === 'persona' || a.type === 'agent');

    console.log(chalk.bold('\n  CLI Agents  ') + chalk.dim('(real executables)\n'));
    for (const a of cliBased) {
        const dot = a.available ? chalk.green('●') : chalk.red('○');
        const via = a.binaryPath ? chalk.dim(a.binaryPath) : chalk.dim('not installed');
        console.log(`  ${dot} ${a.icon}  ${chalk.bold(a.id.padEnd(14))} ${via}`);
    }

    console.log(chalk.bold('\n  Specialist Agents  ') + chalk.dim('(expert modes — run through any available CLI)\n'));
    const cols = Math.floor(specialists.length / 3) + 1;
    for (let i = 0; i < specialists.length; i += 3) {
        const row = specialists.slice(i, i + 3);
        console.log('  ' + row.map((a) => `${a.icon} ${chalk.bold(`@${a.id}`).padEnd(22)}`).join(''));
    }
    console.log(chalk.dim(`\n  Total: ${cliBased.length} CLI + ${specialists.length} specialists\n`));
}

async function handleAuth([subCmd, agentId]) {
    const { AgentRegistry } = await import('../src/agents/registry.js');
    const { AuthManager } = await import('../src/auth/manager.js');
    const registry = new AgentRegistry();
    await registry.init();
    const auth = new AuthManager(registry);

    if (!subCmd || subCmd === 'status') {
        console.log(chalk.bold('\n  Auth Status:\n'));
        for (const a of registry.list()) {
            if (!a.auth_command) continue;
            const ok = await auth.checkAuth(a.id);
            const status = ok ? chalk.green('✔ logged in') : chalk.red('✖ not logged in');
            console.log(`  ${a.icon}  ${chalk.bold(a.name.padEnd(16))} ${status}`);
        }
        console.log();
    } else if (subCmd === 'login' && agentId) {
        try {
            await auth.login(agentId);
            console.log(chalk.green(`  ✔ Logged in to ${agentId}`));
        } catch (e) {
            console.error(chalk.red(`  ✖ ${e.message}`));
            process.exit(1);
        }
    } else if (subCmd === 'logout' && agentId) {
        try {
            await auth.logout(agentId);
            console.log(chalk.green(`  ✔ Logged out of ${agentId}`));
        } catch (e) {
            console.error(chalk.red(`  ✖ ${e.message}`));
            process.exit(1);
        }
    } else {
        console.log('  Usage: soupz-cli auth [status|login|logout] [agent-id]');
        console.log('  Example: soupz-cli auth login gemini\n');
    }
}

async function handleSupabase([subCmd]) {
    const { execSync } = await import('child_process');
    const fs = await import('fs');
    const path = await import('path');

    console.log(chalk.bold('\n  Supabase Integration  ') + chalk.dim('(automated setup)\n'));

    // 1. Check if supabase CLI is installed
    try {
        execSync('supabase --version', { stdio: 'ignore' });
    } catch {
        console.error(chalk.red('  ✖ Supabase CLI not found.'));
        console.log(chalk.dim('  Run: brew install supabase/tap/supabase or npm install -g supabase\n'));
        process.exit(1);
    }

    // 2. Initialize project if needed
    if (!fs.existsSync('supabase/config.toml')) {
        console.log(chalk.dim('  Initializing Supabase project...'));
        try {
            execSync('supabase init', { stdio: 'inherit' });
        } catch (err) {
            console.error(chalk.red(`  ✖ Failed to init Supabase: ${err.message}`));
            process.exit(1);
        }
    }

    // 3. Link project if needed
    const url = process.env.SUPABASE_URL || process.env.SOUPZ_SUPABASE_URL;
    if (url) {
        const projectRef = url.split('//')[1]?.split('.')[0];
        if (projectRef && projectRef !== 'localhost') {
            console.log(chalk.dim(`  Project detected: ${chalk.bold(projectRef)}`));
            
            // Try to link (will prompt for password if not linked)
            try {
                console.log(chalk.dim('  Linking to Supabase cloud...'));
                execSync(`supabase link --project-ref ${projectRef}`, { stdio: 'inherit' });
            } catch {
                console.log(chalk.yellow('\n  ⚠️  Link failed or was cancelled.'));
                console.log(chalk.dim('  If you haven\'t linked your project, run: ') + chalk.bold(`supabase link --project-ref ${projectRef}`));
                console.log(chalk.dim('  Then run: ') + chalk.bold('soupz-cli sync\n'));
                process.exit(1);
            }
        }
    }

    // 4. Push migrations
    console.log(chalk.dim('  Pushing migrations to Supabase...'));
    try {
        execSync('supabase db push', { stdio: 'inherit' });
        console.log(chalk.green('\n  ✔ Database schema is in sync with Supabase!\n'));
    } catch (err) {
        console.error(chalk.red(`\n  ✖ Failed to push migrations: ${err.message}`));
        process.exit(1);
    }
}
