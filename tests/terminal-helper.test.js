import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadTerminal } from '../packages/remote-server/src/terminal-runtime.js';

function fixture(load) {
    load.resolve = () => join(process.env.HOME, 'node-pty/package.json');
    return load;
}

it.each(['prebuilds/darwin-' + process.arch, 'build/Release'])('repairs a skipped macOS helper install in %s', dir => {
    const folder = join(process.env.HOME, 'node-pty', dir);
    mkdirSync(folder, { recursive: true });
    const helper = join(folder, 'spawn-helper');
    writeFileSync(helper, '');
    const load = fixture(() => ({ spawn() {} }));
    for (const mode of [0o644, 0o700]) {
        chmodSync(helper, mode);
        expect(loadTerminal(load, 'darwin').pty).toBeDefined();
        expect(statSync(helper).mode & 0o777).toBe(mode === 0o644 ? 0o755 : mode);
    }
});

it('explains Linux native build requirements even when the package is installed', () => {
    const load = fixture(() => { throw new Error('Failed to load native module: pty.node'); });
    expect(loadTerminal(load, 'linux')).toMatchObject({
        pty: null, terminalError: expect.stringMatching(/Linux prebuild.*rebuild node-pty.*pty.node/),
    });
});

it('supports installs without the optional package', () => {
    const missing = { resolve() { throw new Error("Cannot find module 'node-pty'"); } };
    expect(loadTerminal(missing).terminalError).toContain("Cannot find module 'node-pty'");
});
