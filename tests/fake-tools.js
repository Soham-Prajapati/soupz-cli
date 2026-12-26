import { afterAll, beforeAll, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Never let an integration or stress order reach an installed CLI.
export function useFakeTools() {
    let dir;
    beforeAll(() => {
        dir = mkdtempSync(join(process.cwd(), '.test-tools-'));
        vi.stubEnv('HOME', dir);
        vi.stubEnv('PATH', dir + ':' + process.env.PATH);
        vi.stubEnv('CODEX_HOME', join(dir, '.codex'));
        vi.stubEnv('COPILOT_HOME', join(dir, '.copilot'));
        vi.stubEnv('SOUPZ_ARCHIVE_DIR', join(dir, 'archive'));
        for (const key of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'SOUPZ_ROUTER', 'SUPABASE_SERVICE_ROLE_KEY']) vi.stubEnv(key, '');
        mkdirSync(process.env.CODEX_HOME);
        mkdirSync(process.env.COPILOT_HOME);
        writeFileSync(join(dir, '.copilot/config.json'), '// config\n{"lastLoggedInUser":{"login":"fake"}}');
        for (const name of ['claude', 'codex', 'copilot', 'gemini', 'kiro-cli', 'ollama', 'gh']) {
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
    });
    afterAll(() => {
        vi.unstubAllEnvs();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });
}
