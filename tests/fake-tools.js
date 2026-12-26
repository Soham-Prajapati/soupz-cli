import { inject } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

// Run before imports so module-level home paths and subprocesses are isolated too.
const dir = mkdtempSync(join(inject('testRoot'), 'home-'));
Object.assign(process.env, {
    HOME: dir, USERPROFILE: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir,
    PATH: dir + delimiter + process.env.PATH,
    CODEX_HOME: join(dir, '.codex'), COPILOT_HOME: join(dir, '.copilot'),
    SOUPZ_ARCHIVE_DIR: join(dir, 'archive'),
    npm_config_cache: join(dir, '.npm'),
    npm_config_ignore_scripts: 'true', npm_config_offline: 'true',
});
for (const name of ['npm', 'pnpm', 'yarn', 'npx', 'brew']) {
    writeFileSync(join(dir, name), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
}
for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY', 'SOUPZ_API_PROVIDER', 'SOUPZ_API_MODEL', 'GOOGLE_GENAI_USE_VERTEXAI', 'SOUPZ_ROUTER', 'SUPABASE_SERVICE_ROLE_KEY']) process.env[key] = '';
mkdirSync(process.env.CODEX_HOME);
mkdirSync(process.env.COPILOT_HOME);
writeFileSync(join(dir, '.copilot/config.json'), '// config\n{"lastLoggedInUser":{"login":"fake"}}');
for (const name of ['claude', 'codex', 'copilot', 'gemini', 'kiro-cli', 'ollama', 'gh', 'vercel', 'supabase']) {
    writeFileSync(join(dir, name), `#!/bin/sh
echo "${name} $*" >> "$HOME/calls"
case "${name} $*" in
  'claude auth status --json') echo '{"loggedIn":true,"token":"never-show-this"}'; exit 0;;
  'codex login status') echo 'Logged in' >&2; exit 0;;
  'kiro-cli whoami') exit 1;;
  'ollama list') echo 'NAME ID'; echo 'model:tag 123'; exit 0;;
  *--version) echo fake; exit 0;;
  *wait-forever*) exec sleep 60;;
  *real-error*) echo 'build failed' >&2; exit 2;;
  'claude '*expired*|'codex '*expired-twice*) echo 'Please log in' >&2; exit 1;;
  'claude '*)
    echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"PO"}}}'
    echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"NG"}}}'
    echo '{"type":"assistant","message":{"content":[{"type":"text","text":"PONG"}]}}'
    echo '{"type":"result","result":"PONG"}';;
  'codex exec --json '*)
    echo 'session id: example' >&2
    echo '{"type":"thread.started","thread_id":"123"}'
    printf '%s' '{"type":"item.completed","item":{"type":"agent_message","text":"PONG"}}';;
  'copilot '*)
    echo '{"type":"assistant.message_delta","data":{"deltaContent":"PONG"}}'
    echo '{"type":"assistant.message","data":{"content":"PONG"}}'
    echo '{"type":"result","usage":{"credits":1}}';;
  'gemini '*) echo 'Please set an Auth method' >&2; exit 41;;
  *) exit 99;;
esac
`, { mode: 0o755 });
}
