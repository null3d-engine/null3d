// Builds the island's plants for the sample-assets repository: island.py's cypress, stone pine,
// olive and holm oak, and its oleander, optimized and packed one file each, as `build.ts` says. The
// far cards are the engine's octahedral bakes of the same plants, written beside each model.
//
//   bun tools/samples/blender/island.ts <output folder> [--preview <folder>]
import { buildScene } from './build';
import { bakeCards } from './impostor-cards';

// The share of the leaves' cards that the card shows: the share the mesh keeps where it hands over
// to the card. The default keeps every card, which suits a hand-over before the thinning starts.
const at = process.argv.indexOf('--keep');
const keep = at >= 0 ? Number(process.argv[at + 1]) : 1;

await buildScene({
	script: 'island.py',
	models: ['trees', 'shrubs'],
	swaying: ['trees', 'shrubs'],
	leaves: ['trees', 'shrubs'],
	cards: (raw, model, out) => bakeCards(raw, out, model, keep),
});
