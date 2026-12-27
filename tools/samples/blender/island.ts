// Builds the island's plants for the sample-assets repository: island.py's cypress, stone pine,
// olive and holm oak, and its oleander, optimized and packed one file each, as `build.ts` says. The
// far cards are the engine's octahedral bakes of the same plants, written beside each model.
//
//   bun tools/samples/blender/island.ts <output folder> --raw <folder of the scans> [--preview <folder>]
import { buildScene } from './build';
import { bakeCards } from './impostor-cards';

// One card for each plant, baked at the share of the leaf cards and the texture level that the
// mesh shows where the plant stands the hand-over size on the screen.
await buildScene({
	script: 'island.py',
	models: ['trees', 'shrubs'],
	swaying: ['trees', 'shrubs'],
	leaves: ['trees', 'shrubs'],
	evenTypes: [],
	cards: (raw, model, out) => bakeCards(raw, out, model),
});
