// Loads a WebAssembly build of the core outside a browser, for the recorder.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoreGlue } from '../../packages/engine/src/shared/core';
import { memoryImportLimits } from '../../packages/engine/src/shared/wasm-limits';

const BUILDS = join(import.meta.dir, '../../packages/engine/dist/wasm');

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
}

/**
 * Starts a core, a new one for each `copy`, since one module holds one core. It is the
 * single-threaded build, or with `maximumMiB` the threaded one, whose memory has that maximum.
 */
export async function webCore(copy: string, maximumMiB = 0): Promise<WebCore> {
	const build = join(BUILDS, maximumMiB > 0 ? 'threaded' : 'single');
	const glue = (await import(`${join(build, 'null3d.js')}?${copy}`)) as CoreGlue;
	const bytes = readFileSync(join(build, 'null3d_bg.wasm'));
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
	return { glue, memory: used, names };
}
