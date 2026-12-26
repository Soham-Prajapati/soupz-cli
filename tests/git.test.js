import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'child_process';

describe('Git Operations', () => {
  it('can read current branch', () => {
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim();
    expect(branch).toBeTruthy();
    expect(typeof branch).toBe('string');
  });

  it('can list branches', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'branches-'));
    execSync('git init -q -b main', { cwd });
    execSync('git -c user.name=Test -c user.email=test@example.org commit -q --allow-empty -m initial', { cwd });
    const raw = execSync('git branch --list', { cwd, encoding: 'utf8' }).trim();
    const branches = raw.split('\n').map(b => b.replace(/^\*?\s*/, '').trim()).filter(Boolean);
    expect(branches.length).toBeGreaterThan(0);
    expect(branches).toContain('main');
  });

  it('can get git status', () => {
    const status = execSync('git status --porcelain', { encoding: 'utf8' });
    expect(typeof status).toBe('string');
  });
});
