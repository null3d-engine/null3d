// Octahedral impostors and merged far geometry for null3D: an object baked from many directions
// into two atlases, shown far away as cards that face the camera, blend the three stored views
// nearest the camera and relight from the stored normals, and the copies of a far level of detail
// merged into one mesh per grid cell. The cards draw with the package's material, which the engine
// compiles from the WGSL that ships here; the merged meshes are `geometry.fromArrays`. Both draw on
// WebGPU and WebGL2.
import { checkAddonVersion } from '@null3d/engine/version';
import { VERSION } from './version';

checkAddonVersion('@null3d/impostors', VERSION);

export type { ImpostorAtlasFile } from './atlas-file';
export { checkImpostorVersion, IMPOSTOR_FILE_FORMAT } from './atlas-file';
export type {
	ImpostorBake,
	ImpostorBakeMap,
	ImpostorBakeOptions,
	ImpostorBakePart,
	NormalTrim,
} from './bake';
export { bakeImpostorAtlas } from './bake';
export type { ImpostorContext, ImpostorOptions } from './batch';
export { createImpostors, ImpostorBatch } from './batch';
export type { HandOverSize } from './hand-over';
export {
	EDGE_BAND,
	HAND_OVER_GROUPS,
	HAND_OVER_SPREAD,
	handOverCards,
	handOverDistance,
	handOverMeshes,
	handOverSwitches,
	handOverToCards,
} from './hand-over';
export type { LoadedImpostorAtlas } from './load';
export { loadImpostorAtlas } from './load';
export type { FarPart } from './merge';
export { farCellGroups, mergeFarGeometry } from './merge';
export type { Direction, OctahedralAtlas, OctahedralUv } from './octahedral';
export {
	decodeOctahedral,
	encodeOctahedral,
	frameDirection,
	impostorFrame,
	nearestFrame,
	octahedralAtlas,
	octahedralCells,
} from './octahedral';
export { encodeImpostorSurface } from './surface';
