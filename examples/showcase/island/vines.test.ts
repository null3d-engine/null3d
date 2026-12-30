// The climbing and spilling plants take their places from the house plan: a climber roots at a
// front wall beside the door, and a wide yard plant is a group of true-sized ones.
import { describe, expect, it } from 'bun:test';
import type { Material, MeshGeometry, QualityPreset, SketchContext } from '@null3d/engine';
import type { Part } from '../../lib/blender-models';
import type { Sway } from '../../lib/sway';
import { HOUSE_KINDS } from './kit';
import { DOORS } from './objects';
import { createPresetFit } from './preset-fit';
import { treeShare } from './trees';
import { standVines, type VineForm, type Vines, vinePlaces } from './vines';

// Many copies of every kind, since a house's place decides whether it has a climber.
const lots = HOUSE_KINDS.flatMap((_, kind) =>
	Array.from({ length: 40 }, (_, k) => ({ x: k * 60, y: 0, z: kind * 100, yaw: 0, kind })),
);
const flat = () => 0;
const CLIMBERS = ['wall-a', 'wall-b', 'eaves-a', 'eaves-b'] as const;

describe('the climbers of the houses', () => {
	const { forms, petals } = vinePlaces(lots, [], flat);
	const climbers = CLIMBERS.flatMap((form) => forms[form]);

	it('grow on some houses and drop petals at every root', () => {
		expect(climbers.length).toBeGreaterThan(20);
		expect(climbers.length).toBeLessThan(lots.length);
		expect(petals.length).toBe(climbers.length);
	});

	it('stand against a wall of their house and leave its door free', () => {
		for (const { x, z } of climbers) {
			const kind = Math.round(z / 100);
			const [across, forward] = [x - Math.round(x / 60) * 60, z - kind * 100];
			const onWall = (HOUSE_KINDS[kind]?.blocks ?? []).some(
				([x0, , x1, z1]) => across > x0 && across < x1 && Math.abs(forward - z1) < 0.3,
			);
			expect(onWall).toBe(true);
			const [door, front] = DOORS[kind] ?? [0, 4];
			if (Math.abs(forward - front) < 0.5) expect(Math.abs(across - door)).toBeGreaterThan(0.8);
		}
	});

	it('do not grow where the ground lies far below the floor', () => {
		const high = vinePlaces(lots, [], () => -4);
		expect(CLIMBERS.flatMap((form) => high.forms[form])).toEqual([]);
		expect(high.petals).toEqual([]);
	});
});

describe('the plants of the yards', () => {
	it('turn a wide plant into three and keep a small one alone', () => {
		const count = (scale: number) => {
			const { forms } = vinePlaces([], [{ x: 3, y: 0, z: 5, scale }], flat);
			return forms.bush.length + forms.shrub.length;
		};
		expect(count(0.8)).toBe(1);
		expect(count(2)).toBe(3);
	});

	it('keep the share that each yard stands from', () => {
		const { forms } = vinePlaces(
			[],
			[
				{ x: 3, y: 0, z: 5, scale: 0.8, from: 0.55 },
				{ x: 9, y: 0, z: 11, scale: 2, from: 0.2 },
			],
			flat,
		);
		const stands = [...forms.bush, ...forms.shrub];
		expect(stands.filter((stand) => stand.from === 0.55)).toHaveLength(1);
		expect(stands.filter((stand) => stand.from === 0.2)).toHaveLength(3);
	});
});

/** A page whose engine changes the preset, and a scene that notes every batch a plant makes. */
function vinesPage() {
	const handlers: (() => void)[] = [];
	const quality = {
		preset: 'high' as QualityPreset,
		choice: 'auto',
		highest: 'ultra' as QualityPreset,
		renderScale: 1,
		settings: { cardPixelRatio: 2 },
		onChange: (handler: () => void) => {
			handlers.push(handler);
		},
	};
	const batches: {
		count: number;
		active: number;
		shadows: boolean;
		layers: number;
		drawRange: [number, number];
	}[] = [];
	const mesh = {} as MeshGeometry;
	const ctx = {
		quality,
		engine: { viewport: { height: 900, pixelRatio: 2 } },
		scene: {
			createInstances: (_mesh: MeshGeometry, count: number, options: { castShadows?: boolean }) => {
				const batch = {
					count,
					active: count,
					shadows: options.castShadows === true,
					layers: 1,
					drawRange: [0, Number.POSITIVE_INFINITY] as [number, number],
					mesh,
					positions: new Float32Array(count * 3),
					rotations: new Float32Array(count * 4),
					scales: new Float32Array(count * 3),
					colors: new Float32Array(count * 4),
					markDirty() {},
					setLayers(mask: number) {
						batch.layers = mask;
						return batch;
					},
					setDrawRange(start: number, end: number) {
						batch.drawRange = [start, end];
						return batch;
					},
					setActiveCount(rows: number) {
						batch.active = rows;
						return batch;
					},
				};
				batches.push(batch);
				return batch;
			},
		},
	} as unknown as SketchContext;
	const move = (preset: QualityPreset) => {
		quality.preset = preset;
		for (const handler of handlers) handler();
	};
	return { ctx, batches, move };
}

const FAKE_FORMS: readonly VineForm[] = [
	'wall-a',
	'wall-b',
	'eaves-a',
	'eaves-b',
	'spill',
	'bush',
	'shrub',
];
const fakePart = {
	mesh: {} as MeshGeometry,
	material: {} as Material,
	position: [0, 0, 0],
	rotation: [0, 0, 0, 1],
	scale: [1, 1, 1],
	maps: {},
} as unknown as Part;
const fakeVines = {
	forms: Object.fromEntries(
		FAKE_FORMS.map((form) => [form, { wood: fakePart, leaves: fakePart }]),
	) as unknown as Vines['forms'],
	petals: fakePart,
};
const fakeSway = { material: () => ({}) } as unknown as Sway;

describe('the yard plants follow the preset', () => {
	const spots = Array.from({ length: 48 }, (_, k) => ({
		x: 12 + (k % 8) * 5.3,
		y: 0,
		z: 20 + Math.floor(k / 8) * 6.1,
		scale: k % 3 === 0 ? 2 : 0.8,
	}));

	it('draw the rows that each preset stands, near and far', () => {
		const { ctx, batches, move } = vinesPage();
		const fit = createPresetFit(ctx);
		const yards = fit.thin(spots, treeShare);
		const places = vinePlaces([], yards, flat);
		expect(places.forms.bush.length).toBeGreaterThan(0);
		expect(places.forms.shrub.length).toBeGreaterThan(0);
		expect(
			[...places.forms.bush, ...places.forms.shrub].every(
				(stand) => typeof stand.from === 'number',
			),
		).toBe(true);
		const totalAt = (preset: QualityPreset) =>
			yards
				.filter((yard) => (yard.from ?? 0) < treeShare(preset))
				.reduce((count, yard) => count + (yard.scale > 1.2 ? 3 : 1), 0);
		expect(totalAt('low')).toBeLessThan(totalAt('high'));
		standVines(ctx, fakeSway, fakeVines, places, fit, treeShare);
		expect(batches).toHaveLength(8);
		const active = () => batches.reduce((count, batch) => count + batch.active, 0);
		const check = (preset: QualityPreset) => {
			expect(active()).toBe(4 * totalAt(preset));
			for (let k = 1; k < 4; k++) expect(batches[k]?.active).toBe(batches[0]?.active);
			for (let k = 5; k < 8; k++) expect(batches[k]?.active).toBe(batches[4]?.active);
			for (const batch of batches) {
				expect(batch.shadows ? batch.drawRange[0] : batch.drawRange[1]).toBe(
					batch.shadows ? 0 : Number.POSITIVE_INFINITY,
				);
			}
		};
		check('high');
		for (const preset of ['low', 'medium', 'high'] as const) {
			move(preset);
			check(preset);
		}
	});
});
