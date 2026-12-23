// Builds the bougainvillea of the island's houses for the sample-assets repository, by
// island-vines.py: a climber for a wall, one for low eaves, one that spills over a rail and a bush,
// optimized and packed into one file, `vines.glb`, as `build.ts` says.
//
//   bun tools/samples/blender/island-vines.ts <output folder> --raw <folder of the scans>
import { buildScene } from './build';

await buildScene({
	script: 'island-vines.py',
	models: ['vines'],
	swaying: ['vines'],
	leanNormals: true,
});
