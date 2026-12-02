// Builds the self-contained scene benchmark bundle. It bundles the real sketch runner, scene,
// quality, textures and input modules with the JavaScript core stub, so the result runs in a plain
// JavaScript engine with no WebAssembly and no module loader. The generated shader module is
// replaced with the replay benchmark's stub, as a classic script cannot carry its dynamic imports.
//   bun bench/native-h2/tools/build-scene.ts

import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const entry = join(root, 'scene/src/entry.ts');
const stub = join(root, 'replay/src/shaders-stub.ts');
const outdir = join(root, 'scene');
const workload = join(root, 'replay/src/workload.generated.ts');

// The generated replay workload is gitignored and the scene bundle imports it. Make it first when
// it is absent, as a fresh checkout needs.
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
	naming: 'scene-bench.js',
	splitting: false,
	// The engine treats an undefined development flag as a development build. This bundle runs the
	// release path, so the development-only checks and debug drawing stay out of the measurement.
	define: {
		__NULL3D_DEV__: 'false',
		__NULL3D_URL_SWITCHES__: 'false',
		// A classic script cannot parse the module-only expression. Asset loaders that never run in
		// the benchmark still name their files through it, so it must resolve to a plain address.
		'import.meta.url': '"https://bench.invalid/scene-bench.js"',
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
	throw new Error('the scene bundle build failed');
}

const output = built.outputs.find((item) => item.path.endsWith('scene-bench.js'));
console.log(`scene-bench.js: ${output?.size ?? 0} bytes`);
