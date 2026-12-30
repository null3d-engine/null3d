// The town's bounce light: what the bake of its probe grid covers, and the color that each surface
// sends back. `bun tools/bake-grid.ts` writes the grid's file from the held page, and the file ships
// beside the demo.
import type { SketchContext } from '@null3d/engine';
import { type BounceGrid, bounceGrid } from '../../lib/bounce-grid';
import { SOLID_LAYERS } from '../../lib/layers';
import { LANTERN_REACH, type TownNight } from './town';

/** The harbor front, the square and the lanes behind them, from under the quay to over the roofs. */
const BOX = { min: [-170, 2, 130], max: [22, 26, 298] } as const;
/** The distance between probes in meters: less than half a lane's width. */
const SPACING = 3;

/** The mean colors that the town's large surfaces send back, linear. */
const PAVING = [0.21, 0.18, 0.13] as const;
const PLASTER = [0.62, 0.58, 0.5] as const;
/** The color of painted wood, pots and other small things, whose rows hold only a fade. */
const SMALL = [0.32, 0.25, 0.18] as const;
/** The least that a row's color holds in every channel when it is only a fade. */
const FADE = 0.75;

/**
 * Lights the town with its baked grid. Call it once the town's models stand. `night` gives the town's
 * lamps and windows, once it is there: their light in the bake, and how much of it burns now.
 */
export function createBounce(
	ctx: SketchContext,
	params: URLSearchParams,
	night: () => TownNight | undefined,
): BounceGrid {
	const tone: [number, number, number] = [0, 0, 0];
	return bounceGrid(ctx, params, {
		file: new URL('./bounce-light.json', import.meta.url),
		box: { min: [...BOX.min], max: [...BOX.max] },
		spacing: SPACING,
		// Leaves let light through and move, so the walls and the ground alone send light back.
		layers: SOLID_LAYERS,
		// A ray that leaves the streets counts as the sky.
		distance: 60,
		albedo: (object, row, normal) => {
			const colors = object && 'colors' in object ? object.colors : undefined;
			if (colors) {
				for (let k = 0; k < 3; k++) tone[k] = colors[row * 4 + k] as number;
				return Math.min(...tone) > FADE ? SMALL : tone;
			}
			return (normal[1] as number) > 0.5 ? PAVING : PLASTER;
		},
		emissive: (_, _row, material) => night()?.glow(material),
		lampClearance: LANTERN_REACH,
		light: () => night()?.lightAll(BOX.min, BOX.max),
		lamps: () => night()?.burn ?? 0,
	});
}
