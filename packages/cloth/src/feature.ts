// The feature that the add-on registers with the engine: how many pieces the solver moves, how
// finely and how far out, on each preset. The frame-budget governor lowers the count of pieces. It
// lives apart from the cloth's own code so that a test can check the presets without a GPU.
import { defineFeature, type FeatureDescription } from '@null3d/engine';

/** The pieces that the solver moves at once on each preset, from Low to Ultra. */
export const PRESET_SOLVED = [6, 12, 24, 32] as const;
/** The solver's small steps in each fixed step. */
const PRESET_SUBSTEPS = [6, 8, 8, 10] as const;
/** The distance within which a piece is solved, for each meter of its radius. */
const PRESET_REACH = [10, 14, 20, 28] as const;
/** The distance from the camera past which a piece's shadow keeps still, in meters. */
const PRESET_SWAY = [12, 20, 30, 45] as const;
/** The time in ms that the sketch's thread may spend on the cloth in a frame. */
const PRESET_BUDGET = [0.3, 0.4, 0.6, 0.8] as const;

/** The most pieces that the solver moves at once, which bounds the setting's range. */
export const MOST_SOLVED = 32;

/** The feature that the add-on registers. `memory` reports the GPU bytes of the cloth's meshes. */
export function clothFeature(memory: () => number): FeatureDescription {
	return defineFeature({
		name: 'cloth',
		settings: {
			solved: {
				presets: PRESET_SOLVED,
				values: { min: 0, max: MOST_SOLVED, whole: true },
				governor: 'scale',
			},
			substeps: { presets: PRESET_SUBSTEPS, values: { min: 1, max: 32, whole: true } },
			reach: { presets: PRESET_REACH, values: { min: 0, max: 1000 } },
			swayDistance: { presets: PRESET_SWAY, values: { min: 0, max: 10_000 } },
		},
		budget: { presets: PRESET_BUDGET, min: 0.25 },
		memory,
	});
}
