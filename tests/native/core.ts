// Loads a WebAssembly build of the core outside a browser, for the recorder.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CoreGlue, LoadedGlue } from '../../packages/engine/src/shared/core';
import type { GpuPath } from '../../packages/engine/src/shared/tier';
import { memoryImportLimits } from '../../packages/engine/src/shared/wasm-limits';
import { acceptedSourcesStamps } from '../../tools/lib/core-sources';

const ROOT = join(import.meta.dir, '../..');
const BUILDS = join(ROOT, 'packages/engine/dist/wasm');

const PAGES_PER_MIB = 16;

/** Functions of the generated module that belong to the binding, not to the core. */
const GLUE_ONLY: ReadonlySet<string> = new Set([
	'default',
	'initSync',
	'coreSources',
	'releaseInstance',
	'dropMemoryViews',
]);

export interface WebCore {
	glue: CoreGlue;
	memory: WebAssembly.Memory;
	/** Every function of the core, by its name in JavaScript. */
	names: string[];
	/** Which of the two WebAssembly builds this is. */
	build: 'single' | 'threaded';
	/** The WebAssembly file, relative to the repository. */
	wasmPath: string;
	/** The SHA-256 of the WebAssembly file. */
	sha256: string;
	/** The sources stamp that the build wrote into the glue. */
	stamp: string;
	/** What the core's own call says about its build. */
	threaded: boolean;
}

/**
 * Starts a `path` core, a new one for each `copy`, since one module holds one core. It is the
 * single-threaded build, or with `maximumMiB` the threaded one, whose memory has that maximum.
 */
export async function webCore(copy: string, path: GpuPath, maximumMiB = 0): Promise<WebCore> {
	const kind = maximumMiB > 0 ? 'threaded' : 'single';
	const build = join(BUILDS, kind);
	const glue = (await import(`${join(build, 'null3d.js')}?${copy}`)) as CoreGlue;
	const wasm = join(build, `null3d_bg-${path}.wasm`);
	const bytes = readFileSync(wasm);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const stamp = (glue as LoadedGlue).coreSources ?? '';
	const accepted = acceptedSourcesStamps(ROOT);
	if (!accepted.includes(stamp))
		throw new Error(
			`the ${kind} engine core ${wasm} carries sources stamp "${stamp}", and this checkout accepts ${accepted.join(', ')}: run bun run build`,
		);
	const module = new WebAssembly.Module(bytes);
	const shared =
		maximumMiB > 0
			? new WebAssembly.Memory({
					initial: memoryImportLimits(bytes)?.initial ?? 0,
					maximum: maximumMiB * PAGES_PER_MIB,
					shared: true,
				})
			: undefined;
	const { memory } = glue.initSync({ module, memory: shared });
	const threaded = Boolean(glue.isThreadedBuild());
	if (threaded !== (kind === 'threaded'))
		throw new Error(`the ${kind} engine core reports isThreadedBuild ${threaded}`);
	const names = Object.keys(glue)
		.filter((name) => !GLUE_ONLY.has(name))
		.sort();
	// The module's own exports, so a function that the generated file hides still counts.
	const exported = WebAssembly.Module.exports(module).filter(
		({ kind, name }) => kind === 'function' && !name.startsWith('__'),
	);
	if (exported.length !== names.length)
		throw new Error(
			`the module exports ${exported.length} functions and its generated file ${names.length}`,
		);
	const used = shared ?? memory;
	if (!used) throw new Error('the module gives no memory');
	return {
		glue,
		memory: used,
		names,
		build: kind,
		wasmPath: relative(ROOT, wasm),
		sha256,
		stamp,
		threaded,
	};
}
