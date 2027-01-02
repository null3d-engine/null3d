// What grows on the relief demo's hill: grass in clumps, ferns and juniper between the boulders, and
// birches and oaks along the far ridge. None of them hides a relief that the demo shows.
import { math, type PerspectiveCamera, type SketchContext } from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import { createWind } from '@null3d/wind';
import { loadFlora } from '../lib/flora';
import { createSway } from '../lib/sway';
import { scatter } from '../lib/wild';
import { offWall } from './wall';

/** Plants the hill, whose height at a place `ground` gives. Gives the plants' step in the wind. */
export async function plantHill(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	ground: (x: number, z: number) => number,
	boulders: readonly (readonly [x: number, z: number, size: number, turn: number, cut: number])[],
) {
	const wind = createWind(ctx, { camera, box: 60, air: { speed: 1.8 } });
	const sway = createSway(ctx, { wind, swayDistance: 50 });
	const flora = await loadFlora(ctx, sway, ['oak', 'birch', 'fern', 'juniper']);
	const free = (x: number, z: number) =>
		offWall(x, z) > 0.7 &&
		boulders.every(([bx, bz, size]) => Math.hypot(bx - x, bz - z) > size * 1.25);
	/** The patches of bare earth between the clumps. */
	const patch = (x: number, z: number) =>
		Math.sin(x * 0.9 + 1.3 * Math.sin(z * 0.5)) * Math.sin(z * 0.8 + Math.sin(x * 0.6));
	const lie = { ground, from: [-22, -24], to: [22, 10] } as const;
	flora.stand(
		'fern',
		scatter({
			...lie,
			seed: 5,
			tries: 420,
			chance: (x, z) => (free(x, z) ? 0.3 : 0),
			size: [0.25, 0.55],
			room: 1,
		}),
	);
	flora.stand(
		'juniper',
		scatter({
			...lie,
			seed: 8,
			tries: 260,
			chance: (x, z) => (free(x, z) && Math.hypot(x, z - 4) > 6.5 ? 0.3 : 0),
			size: [0.35, 0.8],
			sink: 0.08,
			room: 2.4,
		}),
	);
	const ridge = (seed: number) =>
		scatter({
			ground,
			from: [-29, -29],
			to: [29, -14],
			seed,
			tries: 60,
			chance: (x) => 0.5 * math.smoothstep(Math.abs(x - 3.6), 4, 8),
			size: [0.6, 1],
			sink: 0.1,
			room: 5,
		});
	flora.stand('oak', ridge(3));
	flora.stand('birch', ridge(11));
	const grass = await createGrass(ctx, {
		height: ground,
		area: { x: 0, z: -4, size: 34 },
		count: 34_000,
		blades: 12,
		seed: 4,
		clump: 0.5,
		where: (x, z) => free(x, z) && patch(x, z) > -0.25,
		wind: wind.field,
		camera,
	});
	return {
		/** Moves the wind on. Call once a frame. */
		update() {
			wind.update();
			sway.update();
			grass.setWindLayer(wind.field);
		},
	};
}
