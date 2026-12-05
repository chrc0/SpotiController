import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.includes('/entry/src/main/js/') && url.endsWith('.js')) {
        const source = await fs.readFile(fileURLToPath(url), 'utf8');
        return {
            format: 'module',
            shortCircuit: true,
            source
        };
    }
    return nextLoad(url, context);
}
