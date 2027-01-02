// What the island's plants do when the frame has less time than the scene was built for: a phone that
// falls to a lower preset, or that draws fewer pixels. A lower preset stands fewer plants and draws
// them less far, and a coarser picture swaps a tree for its card sooner.
import type { InstanceBatch, QualityPreset, SketchContext } from '@null3d/engine';
import { viewRows } from '@null3d/impostors';
import type { Stand } from '../../lib/blender-models';
import { standing, standsFrom } from './plan';

/** A number that each preset sets. */
export type PerPreset = (preset: QualityPreset) => number;
/** What every preset stands: the whole of a list. */
export const every: PerPreset = () => 1;

/** A spot that a low share of the plan leaves out. */
export interface Thinned {
	/** The share of the plan above which the spot stands. A spot without one always stands. */
	readonly from?: number | undefined;
}

/** A plant's place, and the share of the plan above which it stands. */
export type PlantStand = Stand & Thinned;

/** The rows that a share of the plan leaves standing, of a list in standing order. */
export function rowsAt(stands: readonly Thinned[], share: number): number {
	let rows = 0;
	while (rows < stands.length && (stands[rows]?.from ?? 0) < share) rows++;
	return rows;
}

/**
 * The stands in the order that a falling share takes them away, last first, so a batch thins by
 * drawing fewer of its first rows.
 */
export function inOrder<T extends Thinned>(stands: readonly T[]): T[] {
	return [...stands].sort((a, b) => (a.from ?? 0) - (b.from ?? 0));
}

/** How far the view's rows move before the trees' switch distances follow them. */
const REFIT_STEP = 1.25;

/** Keeps the plants' rows and distances at what the frame's preset and its picture's rows ask for. */
export interface PresetFit {
	/** The preset whose plants the batches hold: the heaviest that the engine may move to in play. */
	readonly holds: QualityPreset;
	/** The spots that stand at the held preset's share, each with the share that it stands from. */
	thin<T extends { readonly x: number; readonly z: number }>(
		spots: readonly T[],
		share: PerPreset,
	): (T & Thinned)[];
	/** Calls `apply` with the preset's number now, and again when a new preset has another. */
	each(value: PerPreset, apply: (value: number) => void): void;
	/** Draws the rows that each preset stands. The batch's stands are in standing order. */
	rows(batch: InstanceBatch, stands: readonly Thinned[], share: PerPreset): void;
	/** Draws the batch as far as each preset does. */
	reach(batch: InstanceBatch, reach: PerPreset): void;
	/**
	 * Calls `apply` now, and again when the view's rows move by a step, with the rows as a multiple of
	 * those at the build. The rows are the impostors' `viewRows`, in which a plant hands over.
	 */
	drawn(apply: (zoom: number) => void): void;
	/** Follows the preset and the view's rows. Call it in every frame. */
	update(): void;
}

/** The presets, from the lightest up. */
const PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
/** The heaviest preset that the engine's own measurement tries. */
const TRIED = PRESETS.indexOf('high');

/** The heaviest preset that a scene may run at without a new load, where the engine picks presets. */
export function heaviestPreset(quality: {
	readonly preset: QualityPreset;
	readonly choice: string;
	readonly highest: QualityPreset;
}): QualityPreset {
	if (quality.choice !== 'auto') return quality.preset;
	const tried = Math.min(TRIED, PRESETS.indexOf(quality.highest));
	return PRESETS[Math.max(tried, PRESETS.indexOf(quality.preset))] as QualityPreset;
}

/**
 * The share at which the stands are built: the heaviest preset tried above the tier, and at a
 * start in the tier the preset's own share, at least the tier share of the heaviest preset tried.
 * The tier's end then gives the preset's own share back.
 */
export function buildShare(
	share: PerPreset,
	start: QualityPreset,
	holds: QualityPreset,
	tierShare: number | undefined,
	lowest: boolean,
): number {
	const held = share(holds);
	return lowest && tierShare !== undefined ? Math.max(share(start), held * tierShare) : held;
}

/**
 * Makes the fit of one island's plants. With `tierShare`, the lowest quality tier stands that share
 * of the plants its preset stands: the tier draws a coarser planting level (D-590). The share
 * moves with the tier: a tier that enters during play lowers the rows, and its end gives them back.
 */
export function createPresetFit(
	ctx: SketchContext,
	options: { readonly tierShare?: number } = {},
): PresetFit {
	const { quality } = ctx;
	const holds = heaviestPreset(quality);
	const start = quality.preset;
	const presets: (() => void)[] = [];
	const heights: ((zoom: number) => void)[] = [];
	const built = viewRows(ctx);
	let preset = quality.preset;
	let lowest = quality.governor?.lowest === true;
	let zoom = 1;
	/** The share at a preset, as the tier's coarser planting level asks for it. */
	const atShare = (share: PerPreset): PerPreset => {
		const tierShare = options.tierShare;
		if (tierShare === undefined) return share;
		return (at) => share(at) * (quality.governor?.lowest === true ? tierShare : 1);
	};
	const each = (value: PerPreset, apply: (value: number) => void) => {
		let held = value(quality.preset);
		apply(held);
		presets.push(() => {
			const next = value(quality.preset);
			if (next === held) return;
			held = next;
			apply(next);
		});
	};
	const update = () => {
		const now = viewRows(ctx) / built;
		const moved = now >= zoom * REFIT_STEP || now <= zoom / REFIT_STEP;
		const changed = quality.preset !== preset;
		const tiered = quality.governor?.lowest === true;
		if (changed || tiered !== lowest) {
			preset = quality.preset;
			lowest = tiered;
			for (const apply of presets) apply();
		}
		// A page out of sight may report no height.
		if (now > 0 && now !== zoom && (moved || changed)) {
			zoom = now;
			for (const apply of heights) apply(zoom);
		}
	};
	// The engine may measure a new preset's frames before the sketch's next update.
	quality.onChange(update);
	return {
		holds,
		thin: (spots, share) =>
			standing(
				spots,
				buildShare(share, start, holds, options.tierShare, quality.governor?.lowest === true),
			).map((spot) => ({ ...spot, from: standsFrom(spot) })),
		each,
		rows: (batch, stands, share) =>
			each(
				(at) => rowsAt(stands, atShare(share)(at)),
				(rows) => batch.setActiveCount(rows),
			),
		reach: (batch, reach) => each(reach, (far) => batch.setDrawRange(0, far)),
		drawn(apply) {
			apply(zoom);
			heights.push(apply);
		},
		update,
	};
}
