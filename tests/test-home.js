import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

export default function setup({ provide }) {
    // Archive writes can outlive afterAll. Clean up only after all workers stop.
    const root = mkdtempSync(resolve('node_modules/.soupz-tests-'));
    provide('testRoot', root);
    provide('npmEnv', { HOME: process.env.HOME, PATH: process.env.PATH });
    return () => rmSync(root, { recursive: true, force: true });
}
