// The entry point of the ground blend: a picture of the ground's height, layers and tint, and a
// material whose objects wear the ground's maps near their foot. It sits apart from the engine's
// main entry, so a page that does not import it downloads none of its code or its shader.
export type { GroundedMaterialOptions } from './grounded';
export { groundedMaterial } from './grounded';
export type {
	GroundLayer,
	GroundMaps,
	GroundPicture,
	GroundPictureOptions,
	GroundSource,
} from './picture';
export { groundPicture } from './picture';
