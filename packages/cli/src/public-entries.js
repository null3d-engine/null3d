// The engine's entry points that an add-on and an example may import: the main entry, the stats
// panel, the maths entry with its sub-paths, and the host service modules. The command-line tool's
// add-on check reads this list, and so does the repository's own check of its add-ons and examples
// (tools/lib/addon-imports.ts), so the two never disagree about what is public.

/**
 * The engine's entry points that an add-on may import.
 *
 * @type {ReadonlySet<string>}
 */
export const PUBLIC_ENTRIES = new Set([
	'@null3d/engine',
	'@null3d/engine/stats',
	'@null3d/engine/math',
	'@null3d/engine/math/vec3',
	'@null3d/engine/math/quat',
	'@null3d/engine/math/mat4',
	'@null3d/engine/math/math',
	'@null3d/engine/host/services/*',
]);

/**
 * True when `specifier` names a public engine entry point, wildcard entries included.
 *
 * @param {string} specifier
 * @returns {boolean}
 */
export function isPublicEntry(specifier) {
	if (PUBLIC_ENTRIES.has(specifier)) return true;
	for (const entry of PUBLIC_ENTRIES) {
		const star = entry.indexOf('*');
		if (star < 0) continue;
		const before = entry.slice(0, star);
		const after = entry.slice(star + 1);
		if (
			specifier.startsWith(before) &&
			specifier.endsWith(after) &&
			specifier.length > before.length + after.length
		)
			return true;
	}
	return false;
}
