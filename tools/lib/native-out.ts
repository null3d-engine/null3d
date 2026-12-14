// Checks the output folder of a native sketch build before the build clears it. The build owns
// that folder, so the folder must be a dedicated build output, not source, the repository itself
// or an unrelated directory.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/** The manifest that marks a folder as a previous native sketch build's output. */
const MARKER = 'null3d-native.json';

/**
 * Refuses an output folder that the native build must not clear. Allowed folders are those under
 * the repository's target folder, empty folders, and outside folders that hold a previous native
 * build output; a folder that holds the repository or source is refused.
 */
export function checkNativeOutDir(root: string, out: string): void {
	const rootPath = resolve(root);
	const outPath = resolve(out);
	const shown = relative(rootPath, outPath).split(sep).join('/') || '.';
	const refuse = (reason: string): never => {
		throw new Error(
			`null3D: refusing to clear ${shown || '.'} as the native build output: ${reason}`,
		);
	};
	if (outPath === rootPath) refuse('it is the repository root.');
	const below = relative(rootPath, outPath);
	const above = relative(outPath, rootPath);
	const inside = below !== '' && !below.startsWith('..') && !isAbsolute(below);
	if (!inside && (above === '' || !above.startsWith('..'))) refuse('it holds the repository.');
	if (inside) {
		const first = below.split(sep)[0];
		if (first !== 'target' || below === 'target')
			refuse('only a folder below target/ is a dedicated native build output.');
	}
	if (!existsSync(outPath)) return;
	if (!statSync(outPath).isDirectory()) refuse('it is not a directory.');
	const entries = readdirSync(outPath);
	if (entries.length === 0 || entries.includes(MARKER)) return;
	refuse(`it holds files that are not a previous native build (no ${MARKER}).`);
}
