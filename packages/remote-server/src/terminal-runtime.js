import { chmodSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export function loadTerminal(require = createRequire(import.meta.url), platform = process.platform) {
    try {
        const root = dirname(require.resolve('node-pty/package.json'));
        if (platform === 'darwin') {
            // Match node-pty's native module search order. npm may skip its postinstall.
            for (const dir of ['build/Release', 'build/Debug', 'prebuilds/darwin-' + process.arch]) {
                const helper = join(root, dir, 'spawn-helper');
                const file = statSync(helper, { throwIfNoEntry: false });
                if (file?.isFile() && !(file.mode & 0o100)) chmodSync(helper, file.mode | 0o111);
            }
        }
        return { pty: require('node-pty') };
    } catch (err) {
        const hint = platform === 'linux'
            ? 'node-pty 1.1.0 has no Linux prebuild. Install Python 3, make and a C++ compiler, then rebuild node-pty with install scripts enabled.'
            : 'Check the node-pty installation and spawn-helper permissions.';
        return { pty: null, terminalError: 'Terminal unavailable. ' + hint + ' ' + err.message.split('\n')[0] };
    }
}
