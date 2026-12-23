// Builds the add-ons' per-frame math modules to WebAssembly, in the wind, water, particles
// and cloth packages' folders. The engine's build runs this with its other builds, and an add-on's pack runs
// it before it packs.
//
// The wind module also holds the analytic field that its task runs in the job workers. Each module
// imports nothing, holds its buffers once, and never grows its memory after it starts.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNoMachineFolders, rustMachine } from './lib/rust-remap.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'wasm32-unknown-unknown';

const MODULES = [
	{
		crate: 'null3d-wind-wasm',
		built: 'null3d_wind_wasm.wasm',
		out: 'packages/wind/dist/wind.wasm',
	},
	{
		crate: 'null3d-water-wasm',
		built: 'null3d_water_wasm.wasm',
		out: 'packages/water/dist/water.wasm',
	},
	{
		crate: 'null3d-particles-wasm',
		built: 'null3d_particles_wasm.wasm',
		out: 'packages/particles/dist/particles.wasm',
	},
	{
		crate: 'null3d-cloth-wasm',
		built: 'null3d_cloth_wasm.wasm',
		out: 'packages/cloth/dist/cloth.wasm',
		// The solver spends its time in long sums, so it takes four numbers at once, as the engine's
		// own modules do, and keeps the optimizer's faster code.
		wide: true,
	},
] as const;

// The modules name no folder of the machine that builds them, so no page downloads such a name.
const machine = rustMachine(root);
for (const wide of [false, true])
	execFileSync(
		'cargo',
		[
			'build',
			'--release',
			'--target',
			TARGET,
			...MODULES.filter((module) => 'wide' in module === wide).flatMap(({ crate }) => [
				'--package',
				crate,
			]),
		],
		{
			cwd: root,
			stdio: 'inherit',
			env: {
				...process.env,
				CARGO_ENCODED_RUSTFLAGS: [
					...machine.options,
					...(wide ? ['-Ctarget-feature=+simd128'] : []),
				].join('\x1f'),
			},
		},
	);

for (const module of MODULES) {
	const built = join(root, 'target', TARGET, 'release', module.built);
	// The same optimizer that the engine's own WebAssembly takes, which carries each module well
	// under the budget of a file that an add-on loads after the start.
	const options = 'wide' in module ? ['-O3', '--enable-simd'] : ['-Oz'];
	execFileSync(join(root, 'node_modules/.bin/wasm-opt'), [...options, built, '-o', built], {
		stdio: 'inherit',
	});
	checkNoMachineFolders(readFileSync(built), machine.folders, module.out);
	// The file goes in place whole, so a dev server or a page of the same checkout never reads half
	// of it while a build writes it.
	const out = join(root, module.out);
	mkdirSync(dirname(out), { recursive: true });
	const temporary = `${out}.${process.pid}.tmp`;
	copyFileSync(built, temporary);
	renameSync(temporary, out);
	const bytes = statSync(out).size;
	console.log(`wrote ${module.out}, ${(bytes / 1024).toFixed(1)} KB`);
}
