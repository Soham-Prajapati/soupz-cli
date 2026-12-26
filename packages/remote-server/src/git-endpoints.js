// git-endpoints.js — git status, diff, stage, commit, push, stash, log, mirror routes

import { execFileSync } from 'child_process';
import { resolve } from 'path';
import {
    app,
    requireAuth,
    REPO_ROOT,
} from './shared.js';

function resolveWorkingDir(candidate) {
    if (!candidate) return REPO_ROOT;
    try {
        return resolve(candidate);
    } catch {
        return REPO_ROOT;
    }
}

// ─── Input sanitization ───────────────────────────────────────────────────────

function sanitizeGitInput(input) {
    if (typeof input !== 'string') return '';
    return input.replace(/[;&|`$(){}[\]<>!#~]/g, '').trim();
}

function normalizePorcelainPath(path = '') {
    const cleaned = String(path || '').trim();
    if (!cleaned) return '';
    if (cleaned.includes('->')) {
        const parts = cleaned.split('->');
        return parts[parts.length - 1].trim();
    }
    return cleaned;
}

// ─── Branch endpoints ─────────────────────────────────────────────────────────

app.get('/api/git/branch', requireAuth, (req, res) => {
    const cwd = resolveWorkingDir(req.query.cwd || req.query.root);
    try {
        const options = { cwd, encoding: 'utf8', timeout: 3000, stdio: 'pipe' };
        const current = execFileSync('git', ['branch', '--show-current'], options).trim();
        const raw = execFileSync('git', ['branch', '--format=%(refname:short)'], options).trim();
        res.json({ current, branches: raw.split('\n').filter(Boolean) });
    } catch (err) {
        if (/not a git repository/i.test(err.stderr)) return res.json({ current: null, branches: [] });
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/git/checkout', requireAuth, (req, res) => {
    const { branch } = req.body || {};
    const cwd = resolveWorkingDir(req.body?.cwd || req.body?.root);
    if (!branch) return res.status(400).json({ error: 'Missing branch name' });
    try {
        const sanitized = sanitizeGitInput(branch);
        execFileSync('git', ['checkout', sanitized], { cwd, encoding: 'utf8', timeout: 5000 });
        res.json({ success: true, branch: sanitized });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ─── GitHub URL parsing ───────────────────────────────────────────────────────

function parseGithubUrl(url) {
    if (!url) return null;
    let u = url.trim();
    if (u.endsWith('.git')) u = u.slice(0, -4);

    // https://github.com/owner/repo
    if (u.includes('github.com/')) {
        const parts = u.split('github.com/')[1].split('/');
        return { owner: parts[0], repo: parts[1] };
    }

    // git@github.com:owner/repo
    if (u.includes('github.com:')) {
        const parts = u.split('github.com:')[1].split('/');
        return { owner: parts[0], repo: parts[1] };
    }

    return null;
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// AUTHENTICATED: Changed files for dashboard drawer
app.get('/api/changes', requireAuth, (req, res) => {
    const cwd = resolveWorkingDir(req.query.root || req.query.cwd);
    try {
        const out = execFileSync('git', ['status', '--porcelain'], { cwd, stdio: 'pipe', timeout: 4000 }).toString();
        const lines = out.split('\n').map((l) => l.trimEnd()).filter(Boolean);
        const staged = new Map();
        const unstaged = new Map();
        const files = new Map();

        const upsert = (map, path, type) => {
            if (!path) return;
            map.set(path, { path, type: type || 'M' });
        };

        lines.forEach((line) => {
            const statusCode = line.slice(0, 2);
            const path = normalizePorcelainPath(line.slice(3).trim());
            const indexStatus = statusCode[0];
            const workTreeStatus = statusCode[1];

            if (indexStatus !== ' ' && indexStatus !== '?') {
                upsert(staged, path, indexStatus);
            }
            if (workTreeStatus !== ' ' && workTreeStatus !== '?') {
                upsert(unstaged, path, workTreeStatus);
            }
            if (statusCode === '??') {
                upsert(unstaged, path, 'U');
            }

            const unifiedType = statusCode === '??'
                ? 'U'
                : (workTreeStatus !== ' ' && workTreeStatus !== '?')
                    ? workTreeStatus
                    : (indexStatus !== ' ' && indexStatus !== '?')
                        ? indexStatus
                        : 'M';
            upsert(files, path, unifiedType);
        });

        let branch = 'main';
        try {
            branch = execFileSync('git', ['branch', '--show-current'], { cwd, timeout: 2000 }).toString().trim() || 'main';
        } catch { /* fallback to main */ }

        const porcelain = lines;
        res.json({
            staged: Array.from(staged.values()),
            unstaged: Array.from(unstaged.values()),
            files: Array.from(files.values()),
            branch,
            porcelain,
        });
    } catch (err) {
        if (/not a git repository/i.test(err.stderr)) {
            return res.json({ staged: [], unstaged: [], files: [], branch: '', porcelain: [] });
        }
        res.status(500).json({ error: err.message });
    }
});

// AUTHENTICATED: Unified diff for one file
app.get('/api/changes/diff', requireAuth, (req, res) => {
    const file = (req.query.file || '').toString().trim();
    if (!file) {
        return res.status(400).json({ error: 'Missing file query parameter' });
    }
    const cwd = resolveWorkingDir(req.query.root || req.query.cwd);
    try {
        const diff = execFileSync('git', ['--no-pager', 'diff', '--', file], { cwd, timeout: 4000 }).toString();
        res.json({ file, diff: diff || 'Working tree clean.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// AUTHENTICATED: Read file content at a git ref (for center diff compare view)
app.get('/api/git/file-version', requireAuth, (req, res) => {
    const file = (req.query.file || '').toString().trim();
    const ref = (req.query.ref || 'HEAD').toString().trim();
    const cwd = resolveWorkingDir(req.query.root || req.query.cwd);

    if (!file) return res.status(400).json({ error: 'Missing file path' });
    if (!/^[\w./@-]+$/.test(ref)) return res.status(400).json({ error: 'Invalid ref' });

    try {
        const safeFile = file.replace(/"/g, '\\"');
        const safeRef = ref.replace(/"/g, '\\"');
        const content = execFileSync('git', ['--no-pager', 'show', `${ref}:${file}`], {
            cwd,
            timeout: 6000,
            encoding: 'utf8',
        });
        res.json({ file, ref, content: content || '', exists: true });
    } catch {
        res.json({ file, ref, content: '', exists: false });
    }
});

// POST /api/git/stage — stage a file (authenticated)
app.post('/api/git/stage', requireAuth, (req, res) => {
    const { path: filePath, root } = req.body;
    const cwd = resolveWorkingDir(root || req.body?.cwd);
    try {
        execFileSync('git', ['add', '--', filePath], { cwd, timeout: 5000 });
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/git/commit (authenticated)
app.post('/api/git/commit', requireAuth, (req, res) => {
    const { message, root } = req.body;
    if (!message?.trim()) return res.status(400).json({ error: 'Commit message required' });
    const cwd = resolveWorkingDir(root || req.body?.cwd);
    try {
        execFileSync('git', ['commit', '-m', message], { cwd, timeout: 10000 });
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/git/push (authenticated)
app.post('/api/git/push', requireAuth, (req, res) => {
    const { root } = req.body || {};
    const cwd = resolveWorkingDir(root || req.body?.cwd);
    try {
        const result = execFileSync('git', ['push'], { cwd, timeout: 30000 }).toString();
        res.json({ ok: true, output: result });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET /api/git/stash — list stashes
app.get('/api/git/stash', requireAuth, (req, res) => {
    const cwd = resolveWorkingDir(req.query.cwd || req.query.root);
    try {
        const raw = execFileSync('git', ['stash', 'list'], { cwd, encoding: 'utf8', timeout: 5000 }).trim();
        const stashes = raw ? raw.split('\n').map((line, i) => ({ index: i, description: line })) : [];
        res.json({ stashes });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/git/stash — create a stash
app.post('/api/git/stash', requireAuth, (req, res) => {
    const cwd = resolveWorkingDir(req.body?.cwd || req.body?.root);
    const message = sanitizeGitInput(req.body.message || '');
    try {
        if (message) { execFileSync('git', ['stash', 'push', '-m', message], { cwd, encoding: 'utf8', timeout: 10000 }); } else { execFileSync('git', ['stash', 'push'], { cwd, encoding: 'utf8', timeout: 10000 }); }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/git/stash/pop — pop top stash
app.post('/api/git/stash/pop', requireAuth, (req, res) => {
    const cwd = resolveWorkingDir(req.body?.cwd || req.body?.root);
    try {
        execFileSync('git', ['stash', 'pop'], { cwd, encoding: 'utf8', timeout: 10000 });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/git/log — recent commit history
app.get('/api/git/log', requireAuth, (req, res) => {
    const cwd = resolveWorkingDir(req.query.cwd || req.query.root);
    const limit = Math.min(parseInt(req.query.limit) || 20, 100);
    try {
        const raw = execFileSync('git', ['log', '--oneline', '--format=%H|||%s|||%an|||%ai', `-${limit}`], { cwd, stdio: 'pipe', encoding: 'utf8', timeout: 10000 }).trim();
        const commits = raw ? raw.split('\n').map(line => {
            const [hash, message, author, date] = line.split('|||');
            return { hash, message, author, date };
        }) : [];
        res.json({ commits });
    } catch (err) {
        if (/not a git repository|does not have any commits/i.test(err.stderr)) return res.json({ commits: [] });
        res.status(500).json({ error: err.message });
    }
});

// GET /api/git/mirror/manifest — Fetch repository tree from GitHub (Fallback Mode)
app.get('/api/git/mirror/manifest', requireAuth, async (req, res) => {
    const root = resolve(req.query.root || REPO_ROOT || process.cwd());
    try {
        const remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, timeout: 3000 }).toString().trim();
        const info = parseGithubUrl(remoteUrl);
        if (!info) return res.status(400).json({ error: 'Not a GitHub repository' });

        let branch = 'main';
        try {
            branch = execFileSync('git', ['branch', '--show-current'], { cwd: root, timeout: 2000 }).toString().trim() || 'main';
        } catch { /* fallback to main */ }

        const tree = JSON.parse(execFileSync('gh', ['api', `repos/${info.owner}/${info.repo}/git/trees/${branch}?recursive=1`], { timeout: 10000 }).toString());
        res.json({ ...tree, owner: info.owner, repo: info.repo, branch });
    } catch (err) {
        res.status(500).json({ error: `GitHub Mirror Manifest failed: ${err.message}` });
    }
});

// GET /api/git/mirror/file — Fetch raw file content from GitHub (Fallback Mode)
app.get('/api/git/mirror/file', requireAuth, async (req, res) => {
    const root = resolve(req.query.root || REPO_ROOT || process.cwd());
    const filePath = (req.query.path || '').toString().trim();
    if (!filePath) return res.status(400).json({ error: 'Missing path' });

    try {
        const remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, timeout: 3000 }).toString().trim();
        const info = parseGithubUrl(remoteUrl);
        if (!info) return res.status(400).json({ error: 'Not a GitHub repository' });

        const data = JSON.parse(execFileSync('gh', ['api', `repos/${info.owner}/${info.repo}/contents/${filePath}`], { timeout: 10000 }).toString());

        if (data.encoding === 'base64') {
            const content = Buffer.from(data.content, 'base64').toString('utf8');
            res.json({ content, path: filePath, sha: data.sha });
        } else {
            res.json(data);
        }
    } catch (err) {
        res.status(500).json({ error: `GitHub Mirror File fetch failed: ${err.message}` });
    }
});
