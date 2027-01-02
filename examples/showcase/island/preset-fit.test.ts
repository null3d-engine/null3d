import { describe, expect, it } from 'bun:test';
import type { InstanceBatch, QualityPreset, SketchContext } from '@null3d/engine';
import { standing } from './plan';
import { createPresetFit, heaviestPreset, inOrder, type PerPreset, rowsAt } from './preset-fit';
import { treeShare } from './trees';

const spots = Array.from({ length: 900 }, (_, k) => ({
	x: (k % 30) * 3.7,
	z: Math.floor(k / 30) * 4.1,
}));

/** A page whose engine moves the preset and the render scale, and a batch that keeps what it is told. */
function page(preset: QualityPreset, choice = 'auto') {
	const handlers: (() => void)[] = [];
	const quality = {
		preset,
		choice,
		highest: 'ultra' as QualityPreset,
		renderScale: 1,
		settings: { cardPixelRatio: 1 },
		governor: { lowest: false },
		onChange: (handler: () => void) => handlers.push(handler),
	};
	const viewport = { height: 900, pixelRatio: 2 };
	const drawn = { rows: 0, far: 0, calls: 0 };
	const batch = {
		setActiveCount(rows: number) {
			drawn.rows = rows;
			drawn.calls++;
		},
		setDrawRange(_: number, far: number) {
			drawn.far = far;
			drawn.calls++;
		},
	} as unknown as InstanceBatch;
	const ctx = { quality, engine: { viewport } } as unknown as SketchContext;
	const move = (to: QualityPreset) => {
		quality.preset = to;
		for (const handler of handlers) handler();
	};
	const tier = (lowest: boolean) => {
		quality.governor.lowest = lowest;
		for (const handler of handlers) handler();
	};
	return { quality, viewport, drawn, batch, ctx, move, tier };
}

const reach: PerPreset = (preset) => ({ low: 10, medium: 20, high: 30, ultra: 40 })[preset];

describe('the plants follow the preset', () => {
	it('draw what a start at each preset stands, on the way down and up again', () => {
		const { ctx, batch, drawn, move } = page('medium');
		const fit = createPresetFit(ctx);
		const stands = inOrder(fit.thin(spots, treeShare));
		fit.rows(batch, stands, treeShare);
		fit.reach(batch, reach);
		for (const preset of ['medium', 'low', 'medium', 'high', 'low'] as const) {
			move(preset);
			const own = new Set(standing(spots, treeShare(preset)).map(({ x, z }) => `${x} ${z}`));
			expect(new Set(stands.slice(0, drawn.rows).map(({ x, z }) => `${x} ${z}`))).toEqual(own);
			expect(drawn.far).toBe(reach(preset));
		}
	});

	it('hold the plants of the heaviest preset that the engine tries', () => {
		const at = (preset: QualityPreset, choice: string, highest: QualityPreset) =>
			heaviestPreset({ preset, choice, highest });
		expect(at('low', 'auto', 'ultra')).toBe('high');
		expect(at('low', 'auto', 'medium')).toBe('medium');
		expect(at('ultra', 'auto', 'ultra')).toBe('ultra');
		expect(at('low', 'low', 'ultra')).toBe('low');
	});

	it('leave nothing to do in a frame that changes nothing', () => {
		const { ctx, batch, drawn } = page('low');
		const fit = createPresetFit(ctx);
		fit.rows(batch, fit.thin(spots, treeShare), treeShare);
		const { calls } = drawn;
		fit.update();
		expect(drawn.calls).toBe(calls);
	});

	it('keep a plant without a share at every preset', () => {
		expect(rowsAt(inOrder([{ from: 0.9 }, {}, { from: 0.2 }]), 0.1)).toBe(1);
	});
});

describe("the plants of the lowest quality tier's coarser planting level", () => {
	it('stands the tier share of the trees, and gives the preset share back on its exit', () => {
		const { ctx, batch, drawn, tier } = page('low');
		const fit = createPresetFit(ctx, { tierShare: 0.5 });
		const stands = inOrder(fit.thin(spots, treeShare));
		// Above the tier the stands hold the heaviest preset tried (High's 0.8).
		expect(stands.length).toBe(standing(spots, 0.8).length);
		fit.rows(batch, stands, treeShare);
		expect(drawn.rows).toBe(standing(spots, 0.3).length);
		tier(true);
		fit.update();
		expect(drawn.rows).toBe(standing(spots, 0.15).length);
		tier(false);
		fit.update();
		expect(drawn.rows).toBe(standing(spots, 0.3).length);
	});

	it('gives each preset’s own share back at a tier start at every preset', () => {
		for (const preset of ['low', 'medium', 'high', 'ultra'] as const) {
			const { ctx, batch, drawn, tier } = page(preset);
			tier(true);
			const fit = createPresetFit(ctx, { tierShare: 0.5 });
			const stands = inOrder(fit.thin(spots, treeShare));
			// The preset's own share, at least the tier share of the heaviest preset tried.
			const built = Math.max(treeShare(preset), treeShare('high') * 0.5);
			expect([preset, stands.length]).toEqual([preset, standing(spots, built).length]);
			fit.rows(batch, stands, treeShare);
			expect([preset, drawn.rows]).toEqual([
				preset,
				standing(spots, treeShare(preset) * 0.5).length,
			]);
			tier(false);
			fit.update();
			// The tier's end gives the preset's own share back, not the capped one.
			expect([preset, drawn.rows]).toEqual([preset, standing(spots, treeShare(preset)).length]);
		}
	});

	it('keeps the tier share of a preset picked during play, and the whole share above the tier', () => {
		const { ctx, batch, drawn, move, tier } = page('medium');
		const fit = createPresetFit(ctx, { tierShare: 0.5 });
		const stands = inOrder(fit.thin(spots, treeShare));
		expect(stands.length).toBe(standing(spots, 0.8).length);
		fit.rows(batch, stands, treeShare);
		expect(drawn.rows).toBe(standing(spots, 0.55).length);
		tier(true);
		fit.update();
		expect(drawn.rows).toBe(standing(spots, 0.275).length);
		move('high');
		fit.update();
		expect(drawn.rows).toBe(standing(spots, 0.4).length);
		tier(false);
		fit.update();
		expect(drawn.rows).toBe(standing(spots, 0.8).length);
	});

	it('leaves the planting as it is when no tier share is given', () => {
		const { ctx, batch, drawn, tier } = page('low');
		const fit = createPresetFit(ctx);
		const stands = inOrder(fit.thin(spots, treeShare));
		fit.rows(batch, stands, treeShare);
		tier(true);
		fit.update();
		expect(drawn.rows).toBe(standing(spots, 0.3).length);
	});
});

describe("the switch to cards follows the picture's rows", () => {
	const zooms = (scales: readonly number[]) => {
		const { ctx, quality } = page('low');
		const fit = createPresetFit(ctx);
		const seen: number[] = [];
		fit.drawn((zoom) => seen.push(zoom));
		for (const scale of scales) {
			quality.renderScale = scale;
			fit.update();
		}
		return seen;
	};

	it('in steps, and stays put while the scale moves by less', () => {
		expect(zooms([0.9, 0.7, 0.6, 0.7, 0.6, 0.5])).toEqual([1, 0.7, 0.5]);
	});

	it('not at all while a dense screen still draws a pixel to each CSS pixel', () => {
		const { ctx, quality } = page('high');
		quality.settings.cardPixelRatio = 2;
		const fit = createPresetFit(ctx);
		const seen: number[] = [];
		fit.drawn((zoom) => seen.push(zoom));
		for (const scale of [0.7, 0.5, 0.25]) {
			quality.renderScale = scale;
			fit.update();
		}
		expect(seen).toEqual([1, 0.5]);
	});

	it('back up as the scale rises', () => {
		expect(zooms([0.4, 0.45, 0.8])).toEqual([1, 0.4, 0.8]);
	});

	it('exactly at a change of the preset, and not for a page with no height', () => {
		const { ctx, quality, viewport, move } = page('medium');
		const fit = createPresetFit(ctx);
		const seen: number[] = [];
		fit.drawn((zoom) => seen.push(zoom));
		quality.renderScale = 0.9;
		move('low');
		viewport.height = 0;
		fit.update();
		expect(seen).toEqual([1, 0.9]);
	});
});
