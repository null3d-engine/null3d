// The hot air of a summer day over the town: a low band over the paving and one over the roofs, seen
// from afar. The near streets stay still, so nothing wobbles beside a visitor.
import type { PerspectiveCamera, QualityPreset, SketchContext } from '@null3d/engine';
import { createHeatShimmer, type HotAir } from '@null3d/particles';
import { HOURS } from '../../lib/stage';
import { valueAt } from './hours';

/** The hot air, in meters: over the squares and the quay, and over the roofs of the hill. */
const HOT_AIR: readonly HotAir[] = [
	{ position: [-85, 8, 200], size: [260, 5, 200] },
	{ position: [-85, 15, 190], size: [200, 8, 160] },
];
/** The distance from the camera under which the air stays still, in meters. */
const START = 60;
/**
 * How strongly the air bends the view through the day, by hour. The ground warms through the
 * morning, keeps its heat into the afternoon and has lost it by dusk.
 */
const HEAT = [
	[7.5, 0],
	[10, 1],
	[15, 1],
	[HOURS.Golden, 0.3],
	[HOURS.Dusk, 0],
] as const;
/**
 * The share of the shimmer on each preset. It costs one full-screen pass that reads the scene's
 * color and depth, whose price follows the pixels and not the strength. So Low, which phones draw
 * at, leaves the pass out, and every other preset draws the same picture.
 */
const SHARE: Record<QualityPreset, number> = { low: 0, medium: 1, high: 1, ultra: 1 };

/** How strongly the air bends the view at an hour of the day on a preset, from 0 to 1. */
export function shimmerAt(hours: number, preset: QualityPreset): number {
	return valueAt(HEAT, hours) * SHARE[preset];
}

/** Makes the town's hot air. Call `update` in each frame with the hour, or with none for no sun. */
export function createIslandShimmer(ctx: SketchContext, camera: PerspectiveCamera) {
	const shimmer = createHeatShimmer(ctx, camera, { air: HOT_AIR, start: START });
	return {
		update(hours: number | undefined): void {
			shimmer.update(hours === undefined ? 0 : shimmerAt(hours, ctx.quality.preset));
		},
	};
}
