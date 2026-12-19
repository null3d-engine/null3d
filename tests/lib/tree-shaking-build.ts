// The helpers that the tree-shaking checks share. Each check builds one small sketch in a process
// of its own, because a build holds the whole engine until the process ends. The build leaves the
// shader modules out, so it holds about 1.5 GB rather than the 12 GB that the shader text took.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import null3d from '@null3d/vite-plugin';
import { build, type Rollup } from 'vite';

const ENGINE = join(import.meta.dirname, '../../packages/engine/src/index.ts');
/**
 * The first line of the bundle's region for a module of the math helpers, which names its source
 * file: a namespace of the main entry, the exact helpers it re-exports, the random generator, or the
 * shared implementations of the helpers that need a sine, a cosine, an arc cosine or an exponential.
 * A namespace's file and its exact helpers' file both count as the namespace.
 */
const MATH_REGION =
	/^\S*\/math\/(?:namespaces\/)?(vec3|quat|mat4|math|color|random|create-math)\.ts\n/;
/**
 * The engine's shader modules, which the engine loads on first use or links by address. The checks
 * read only the math helpers' code, and these modules are most of what a build of the engine holds:
 * gigabytes, which put a single check past its memory ceiling. So the build takes an empty module
 * in their place, in the page's build and in the workers' builds alike.
 */
const SHADER_MODULE = /^(?:\.\.\/generated\/|\.\/)shaders-[\w.-]+$/;

/**
 * Builds a sketch module for production and returns its code, unminified so names stay. A sketch
 * is a module of a page, so the build is the page's: a library build inlines every asset as a
 * data URL instead of copying it, and the shaders alone are about a gigabyte of them, which no
 * machine running this suite should hold at once.
 */
export async function bundle(sketch: string): Promise<string> {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-math-'));
	const entry = join(folder, 'sketch.ts');
	writeFileSync(entry, sketch.replace('@null3d/engine', ENGINE));
	const noShaders = join(folder, 'no-shaders.js');
	writeFileSync(noShaders, 'export const SHADERS = {};\n');
	const built = await build({
		configFile: false,
		logLevel: 'silent',
		mode: 'production',
		plugins: [null3d()],
		resolve: { alias: [{ find: SHADER_MODULE, replacement: noShaders }] },
		build: { write: false, minify: false, rollupOptions: { input: entry } },
	});
	const output = (Array.isArray(built) ? built : [built]) as Rollup.RollupOutput[];
	return output
		.flatMap((o) => o.output)
		.map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
		.join('\n');
}

/**
 * The math modules that a bundle holds code from, and their functions, as `module` and
 * `module.name`. The bundler marks the code of each source module with a region comment, so a
 * module whose values the bundle keeps without any of its functions still shows. Older Rolldown
 * versions write `//#region <file>`, and newer ones write `// <file>`.
 */
export function helpersIn(code: string): string[] {
	const found: string[] = [];
	const headers = [...code.matchAll(/^\/\/ ?(?:#region )?(\S+\.(?:[cm]?[jt]sx?))\n/gm)];
	for (const [index, header] of headers.entries()) {
		const module = MATH_REGION.exec(`${header[1]}\n`)?.[1];
		if (!module) continue;
		found.push(module);
		const end = headers[index + 1]?.index ?? code.length;
		const region = code.slice((header.index ?? 0) + header[0].length, end);
		// A helper is a function, or a constant that a maker of the shared implementations builds.
		for (const [, name, built] of region.matchAll(
			/^(?:function (\w+)\(|(?:const|let|var) (\w+) = (?:\/\* @__PURE__ \*\/ )?make\w+\()/gm,
		))
			found.push(`${module}.${name ?? built}`);
	}
	// A namespace and its exact helpers are two regions of one module name.
	return [...new Set(found)].sort();
}
