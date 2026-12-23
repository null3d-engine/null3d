// Finishes the island's scanned objects for the sample-assets repository: island-objects.py's cafe
// furniture, pots, plants, lamps, church door, barrel, crate and flowers, optimized and packed into
// one file, `objects.glb`, as `build.ts` says.
//
//   bun tools/samples/blender/island-objects.ts <output folder> --raw <folder of Poly Haven models>
import { buildScene } from './build';

await buildScene({
	script: 'island-objects.py',
	models: ['objects'],
	// The scans carry no bend weight, so none of them sways.
	swaying: [],
	leanNormals: true,
});
