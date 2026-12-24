// The scanned objects whose maps lie as layers in shared texture arrays, in the order of the layers:
// each entry is a part of `objects.glb` and its material's name there. The model's build packs the
// arrays by this list, and the scene finds a part's layer by its place in it.

/** The parts, by layer. */
export const OBJECT_LAYERS = [
	'barrel-wood',
	'bench-wood',
	'box-wood',
	'broadleaf-leaves',
	'broadleaf-pot',
	'cafe-chair-wood',
	'cafe-table-wood',
	'crate-wood',
	'door-chair-wood',
	'fig-leaves',
	'fig-pot',
	'flowers-a-leaves',
	'flowers-b-leaves',
	'pot-clay',
] as const;
