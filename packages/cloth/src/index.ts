// The cloth add-on for null3D: flags, bunting, awnings, laundry, sails and ropes that move in the
// wind. The vertex shader bends the far pieces, and a solver on the engine's job workers moves the
// near ones. Built on the engine's public API only.
import { checkAddonVersion } from '@null3d/engine/version';
import { VERSION } from './version';

checkAddonVersion('@null3d/cloth', VERSION);

export type {
	AwningOptions,
	BuntingOptions,
	Cloth,
	ClothAir,
	ClothLook,
	ClothOptions,
	ClothPiece,
	ColliderHandle,
	ColliderShape,
	FlagOptions,
	Hanging,
	Point,
	RopeOptions,
	SheetOptions,
} from './cloth';
export { createCloth } from './cloth';
export { NAMESPACE } from './namespace';
