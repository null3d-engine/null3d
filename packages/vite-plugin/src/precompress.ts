// Brotli copies of a build's files, made once at the build. A host that compresses on the fly picks
// a level that answers quickly, and the engine's files come out about a quarter larger at such a
// level than at Brotli's best. Each copy sits beside its file with `.br` after the name, where nginx's
// `brotli_static` and other hosts look for it.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import { SMALLEST, WORTH } from './compress.ts';

/** What the end of a compressed copy's name is. */
export const PACKED = '.br';

/** Files worth a copy: scripts, WebAssembly, styles, data and models. A host makes its own pages. */
const COMPRESSIBLE = /\.(?:m?js|css|wasm|json|svg|gltf|glb|txt)$/;

const brotli = promisify(brotliCompress);

/** What a build's compressed copies hold, in bytes. */
export interface PackedCopies {
	files: number;
	bytes: number;
	packed: number;
}

/**
 * Writes a copy of each of `names` in the folder `outDir`, compressed at Brotli's best quality, and
 * returns what the copies hold. A file that compression would not make smaller by a useful share
 * gets none, so a host sends it as it is.
 */
export async function writePackedCopies(
	outDir: string,
	names: Iterable<string>,
): Promise<PackedCopies> {
	const waiting = [...new Set(names)].filter((name) => COMPRESSIBLE.test(name));
	const made: PackedCopies = { files: 0, bytes: 0, packed: 0 };
	const work = async () => {
		for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
			const path = join(outDir, name);
			if ((await stat(path)).size < SMALLEST) continue;
			const raw = await readFile(path);
			const packed = await brotli(raw, {
				params: {
					[constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
					[constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
				},
			});
			if (packed.length > raw.length * (1 - WORTH)) continue;
			await writeFile(path + PACKED, packed);
			made.files++;
			made.bytes += raw.length;
			made.packed += packed.length;
		}
	};
	await Promise.all(Array.from({ length: availableParallelism() }, work));
	return made;
}
