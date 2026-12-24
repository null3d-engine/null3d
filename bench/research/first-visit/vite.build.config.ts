// The production build of the first-visit page, as a site builds: a list of the permutation words
// that it draws with, so the build copies no other shader. `NULL3D_FIRST_VISIT_OUT` names another
// output folder, so two builds of the engine can be compared. `NULL3D_FIRST_VISIT_PACKED=1` writes
// Brotli copies beside the files.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vite';
import null3d from '../../../packages/vite-plugin/src/index.ts';
import { ensureShaderModules } from '../../../tools/lib/shader-modules.ts';
import { sourceResolve } from '../../../tools/lib/source-condition.ts';

const root = resolve(join(import.meta.dirname, '../../..'));
const list = 'bench/research/first-visit/shader-permutations.txt';
ensureShaderModules(root);

export default defineConfig({
	root: join(import.meta.dirname, 'pages'),
	base: './',
	plugins: [
		null3d({
			urlSwitches: true,
			precompress: process.env.NULL3D_FIRST_VISIT_PACKED === '1',
			shaders: existsSync(join(root, list)) ? { list: join(root, list) } : {},
		}),
	],
	resolve: sourceResolve,
	logLevel: 'warn',
	build: {
		emptyOutDir: true,
		outDir: process.env.NULL3D_FIRST_VISIT_OUT ?? join(root, 'target/first-visit'),
		rollupOptions: { input: join(import.meta.dirname, 'pages/scene.html') },
	},
});
