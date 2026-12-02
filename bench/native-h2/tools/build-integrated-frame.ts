// Builds the self-contained integrated-frame bundle: the scene harness's real sketch runner and
// core stub, the replay benchmark's real WebGPUBackend and packed ABI, and the native bridge, in
// one classic script that a JavaScriptCore host evaluates.
//   bun bench/native-h2/tools/build-integrated-frame.ts

import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const entry = join(root, 'integrated-frame/src/entry.ts');
const stub = join(root, 'replay/src/shaders-stub.ts');
const outdir = join(root, 'integrated-frame');
const workload = join(root, 'replay/src/workload.generated.ts');

// The generated replay workload is gitignored and the bundle imports it. Build it first when it is
// absent, as a fresh checkout needs.
if (!existsSync(workload)) {
	const generated = Bun.spawnSync(['bun', join(root, 'tools/make-workload.ts')], {
		stdout: 'inherit',
		stderr: 'inherit',
	});
	if (generated.exitCode !== 0) throw new Error('the workload generator failed');
}

const built = await Bun.build({
	entrypoints: [entry],
	target: 'browser',
	format: 'iife',
	outdir,
	naming: 'integrated-frame.js',
	splitting: false,
	define: {
		__NULL3D_DEV__: 'false',
		__NULL3D_URL_SWITCHES__: 'false',
		'import.meta.url': '"https://bench.invalid/integrated-frame.js"',
	},
	plugins: [
		{
			name: 'stub-generated-shaders',
			setup(build) {
				build.onResolve({ filter: /generated\/shaders(\.ts|\.js)?$/ }, () => ({ path: stub }));
			},
		},
	],
});
if (!built.success) {
	for (const log of built.logs) console.error(log);
	throw new Error('the integrated-frame bundle build failed');
}

const output = built.outputs.find((item) => item.path.endsWith('integrated-frame.js'));
console.log(`integrated-frame.js: ${output?.size ?? 0} bytes`);
