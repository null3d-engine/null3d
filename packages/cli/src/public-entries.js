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
	'@null3d/engine/version',
	'@null3d/engine/stats',
	'@null3d/engine/math',
	'@null3d/engine/math/vec3',
	'@null3d/engine/math/quat',
	'@null3d/engine/math/mat4',
	'@null3d/engine/math/math',
	'@null3d/engine/host/services/audio',
	'@null3d/engine/host/services/blob',
	'@null3d/engine/host/services/clone',
	'@null3d/engine/host/services/canvas2d',
	'@null3d/engine/host/services/images',
	'@null3d/engine/host/services/device',
	'@null3d/engine/host/services/log',
	'@null3d/engine/host/services/network',
	'@null3d/engine/host/services/streams',
	'@null3d/engine/host/services/wasm',
	'@null3d/engine/host/services/text',
	'@null3d/engine/host/services/timers',
	'@null3d/engine/host/services/url',
]);
