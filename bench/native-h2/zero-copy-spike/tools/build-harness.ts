// Builds the zero-copy proof as one classic script. It bundles the engine's real `CoreMemory`
// and `MemoryViews` with the harness, so the result runs in a plain JavaScriptCore context with
// no module loader and no WebAssembly.
//   bun bench/native-h2/zero-copy-spike/tools/build-harness.ts

import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const entry = join(root, 'js/src/harness.ts');
const outdir = join(root, 'js');

const built = await Bun.build({
	entrypoints: [entry],
	target: 'browser',
	format: 'iife',
	outdir,
	naming: 'harness.js',
	splitting: false,
	define: {
		__NULL3D_DEV__: 'false',
		__NULL3D_URL_SWITCHES__: 'false',
		'import.meta.url': '"https://spike.invalid/harness.js"',
	},
});

if (!built.success) {
	for (const log of built.logs) console.error(log);
	throw new Error('the harness build failed');
}

const output = built.outputs.find((item) => item.path.endsWith('harness.js'));
console.log(`harness.js: ${output?.size ?? 0} bytes`);
