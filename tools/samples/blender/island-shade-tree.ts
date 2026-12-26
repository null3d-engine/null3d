// Builds the old shade tree of the island's square for the sample-assets repository, from Poly
// Haven's scan, by island-shade-tree.py: its trunk, its limbs and its leaf cards, optimized and
// packed into one file, `shade-tree.glb`, as `build.ts` says.
//
//   bun tools/samples/blender/island-shade-tree.ts <output folder> --raw <folder of Poly Haven models>
import { buildScene } from './build';

await buildScene({
	script: 'island-shade-tree.py',
	models: ['shade-tree'],
	swaying: ['shade-tree'],
	leanNormals: true,
	// The wood sways with the same shader as the other trees' wood, whose bark repeats.
	evenTypes: ['shade-tree-trunk', 'shade-tree-limbs'],
});
