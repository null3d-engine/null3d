// Regenerates the draw list and rebuilds the self-contained benchmark bundle.
//   bun bench/native-h2/tools/build-replay.ts
//
// The bundle replaces the generated shader module with a small stub (replay/src/shaders-stub.ts).
// The generated module holds every WGSL source and loads device modules with dynamic import(),
// which a classic script cannot parse. The benchmark never reads shader text.

import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const generator = join(root, 'tools/make-workload.ts');
const entry = join(root, 'replay/src/entry.ts');
const stub = join(root, 'replay/src/shaders-stub.ts');
const outdir = join(root, 'replay');

const generated = Bun.spawnSync(['bun', generator], { stdout: 'inherit', stderr: 'inherit' });
if (generated.exitCode !== 0) throw new Error('the workload generator failed');

const built = await Bun.build({
	entrypoints: [entry],
	target: 'browser',
	format: 'iife',
	outdir,
	naming: 'replay-bench.js',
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
	throw new Error('the bundle build failed');
}

const output = built.outputs.find((item) => item.path.endsWith('replay-bench.js'));
console.log(`replay-bench.js: ${output?.size ?? 0} bytes`);
