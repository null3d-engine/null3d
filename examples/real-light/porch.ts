// The real light demo's porch: a stone house front with a door, a shuttered window and an iron lamp on
// the wall, a table under the lamp, potted plants on the flags, and olive trees and cypresses on the
// slope beyond the terrace.
import type { Material, SketchContext } from '@null3d/engine';
import { standPart } from '../lib/blender-models';
import { Builder } from '../lib/builder';
import type { Flora } from '../lib/flora';
import { flowerPot, loadObjects, type ObjectPlaces, potGroup, standObjects } from '../lib/objects';
import { Noise, random, terrain } from '../lib/procedural';
import { loadTownScans, type ScanName, type ScanSurface, scanSurface } from '../lib/scans';

/** The middle of the lamp's glass, in meters. */
export const LAMP = [0.95, 2.45, 0.62] as const;
/** Where the lamp's bracket meets the wall, under and behind its glass, in meters. */
const BRACKET = { x: LAMP[0], y: LAMP[1] - 0.73, z: 0, yaw: 0, size: 1 };
/** The glowing area of the lamp's four frosted panes, in square meters. */
export const PANES = 0.5;

const noise = new Noise(31);
/** The slope beyond the terrace falls away, then rises to a ridge. */
const slope = (x: number, z: number): number => {
	const away = Math.max(Math.hypot(Math.max(x - 5, 0), Math.max(-z - 1, 0)) - 0.5, 0);
	const ridge = 15 * (1 - Math.exp(-((away / 62) ** 2)));
	return (
		-0.06 -
		Math.min(away * 0.11, 1.5) +
		ridge +
		noise.fbm2(x * 0.05, z * 0.05, 4) * Math.min(away * 0.2, 3)
	);
};

/** Builds the porch and the slope, and stands the plants. */
export async function createPorch(
	ctx: SketchContext,
	flora: Flora<'olive' | 'cypress' | 'oleander'>,
	glow: Material,
): Promise<void> {
	const { scene, geometry } = ctx;
	const [scans, objects] = await Promise.all([loadTownScans(ctx), loadObjects(ctx)]);
	const add = (mesh: Builder, scan: ScanName, look: ScanSurface) =>
		scene.createMesh({
			mesh: geometry.fromArrays(mesh.arrays()),
			material: scanSurface(ctx, scans, scan, look),
			castShadows: true,
			receiveShadows: true,
		});
	const foot = { color: [0.16, 0.11, 0.07], climb: 0.3 } as const;

	// The front leaves an opening for the door and for the window, each set back in the wall.
	const [door, window] = [
		[-0.55, 0.55, 0, 2.2],
		[2.05, 3.05, 1, 2.15],
	] as const;
	const wall = new Builder();
	wall.box([-6, 0, -0.5], [door[0], 5, 0]).box([door[1], 0, -0.5], [window[0], 5, 0]);
	wall.box([window[1], 0, -0.5], [4.2, 5, 0]).box([door[0], door[3], -0.5], [door[1], 5, 0]);
	wall.box([window[0], 0, -0.5], [window[1], window[2], 0]);
	wall.box([window[0], window[3], -0.5], [window[1], 5, 0]);
	wall.box([-6, 0, -7], [4.2, 5, -0.5]);
	add(wall, 'rubble', { color: [0.42, 0.33, 0.235], hue: 0.55, relief: 1.5, foot });

	const stone = new Builder();
	// The stone frame reaches a little into each opening, so its faces never share a plane with the
	// wall's cut faces at the reveals.
	const reach = 0.01;
	for (const [l, r, bottom, top] of [door, window]) {
		stone
			.box([l - 0.2, bottom, -0.3], [l + reach, top, 0.045])
			.box([r - reach, bottom, -0.3], [r + 0.2, top, 0.045]);
		stone.box([l - 0.26, top - reach, -0.3], [r + 0.26, top + 0.24, 0.06]);
	}
	stone.box(
		[window[0] - 0.26, window[2] - 0.12, -0.3],
		[window[1] + 0.26, window[2] + reach, 0.13],
	);
	stone.box([door[0] - 0.3, 0, -0.4], [door[1] + 0.3, 0.13, 0.38]);
	// The low wall at the terrace's end, with a coping.
	stone.box([5.4, 0.62, -1.4], [5.94, 0.74, 7]);
	add(stone, 'plaster', { color: [0.5, 0.42, 0.31], tile: 1.1, drift: 0.4, foot });
	add(new Builder().box([5.46, -0.6, -1.36], [5.88, 0.62, 7]), 'rubble', {
		color: [0.38, 0.3, 0.21],
		hue: 0.55,
		relief: 1.5,
		foot,
	});
	const timber = new Builder();
	timber.box([door[0], 0.13, -0.26], [-0.01, door[3], -0.2]);
	timber.box([0.01, 0.13, -0.26], [door[1], door[3], -0.2]);
	for (const [l, r] of [
		[window[0] - 0.7, window[0] - 0.2],
		[window[1] + 0.2, window[1] + 0.7],
	] as const)
		timber.box([l, window[2], 0.02], [r, window[3], 0.07]);
	add(timber, 'boards', { color: [0.05, 0.13, 0.105], tile: 1.1, hue: 0.25 });
	const glass = ctx.materials.standard({ color: '#0b0f12', roughness: 0.08 });
	scene.createMesh({
		mesh: geometry.plane({ width: 1, height: 1.15 }),
		material: glass,
		position: [2.55, 1.575, -0.28],
	});
	const frame = new Builder();
	for (const x of [2.05, 2.525, 3]) frame.box([x, 1, -0.29], [x + 0.05, 2.15, -0.24]);
	// The crossbars sit between the uprights and a little further back, so no face is coplanar with
	// an upright's.
	for (const y of [1, 1.55, 2.1]) frame.box([2.1, y, -0.295], [3, y + 0.05, -0.245]);
	add(frame, 'boards', { color: [0.3, 0.27, 0.22], tile: 1.1, hue: 0.2 });

	add(new Builder().box([-9, -0.5, -0.5], [5.46, 0, 9]), 'flags', {
		color: [0.36, 0.27, 0.19],
		drift: 0.35,
		relief: 1.4,
	});
	const eaves = new Builder().face(
		[-6.4, 4.7, 0.6],
		[4.6, 4.7, 0.6],
		[4.6, 6.6, -3.6],
		[-6.4, 6.6, -3.6],
	);
	add(eaves.box([-6.4, 4.6, -0.1], [4.6, 4.69, 0.6]), 'tile', { relief: 1.4 });

	const { colors: _, ...hill } = terrain({
		size: 320,
		quads: 128,
		tile: 2,
		middle: 0.3,
		height: slope,
		color: (_x, _z, _y, _s, out) => out.fill(1),
	});
	scene.createMesh({
		mesh: geometry.fromArrays(hill),
		material: scanSurface(ctx, scans, 'soil', {
			color: [0.2, 0.19, 0.075],
			drift: 0.7,
			vertexColors: false,
			hue: 0.5,
		}),
		castShadows: true,
		receiveShadows: true,
	});

	// The table's group stands in the lamp's light, and the pots lead the eye to the door.
	const places: ObjectPlaces = {
		'cafe-table': [{ x: 1.35, y: 0, z: 1.25, yaw: 0.4, size: 1 }],
		'cafe-chair': [
			{ x: 0.7, y: 0, z: 1.65, yaw: 2.2, size: 1 },
			{ x: 2.05, y: 0, z: 1.15, yaw: -1.4, size: 1 },
		],
		bench: [{ x: -2.4, y: 0, z: 0.42, yaw: 0, size: 1 }],
	};
	potGroup(places, { x: 3.75, y: 0, z: 0.7 });
	potGroup(places, { x: -4.6, y: 0, z: 0.8 });
	flowerPot(places, { x: -0.95, y: 0, z: 0.32 }, 1.8);
	flowerPot(places, { x: 5.67, y: 0.74, z: 1.2 }, 1.5);
	standObjects(ctx, objects, places);
	// The lantern's own frame casts no shadow, or it would shut the light in.
	const [body, panes] = objects['wall-lamp'];
	if (body) standPart(ctx, body, [BRACKET], body.material, false);
	if (panes) standPart(ctx, panes, [BRACKET], glow, false);

	const next = random(4);
	const scatter = (count: number, near: number, far: number, size: number) =>
		Array.from({ length: count }, () => {
			const [x, z] = [7.5 + near + next() * far, -34 + next() * 40];
			return { x, y: slope(x, z) - 0.1, z, yaw: next() * 6.28, size: size * (0.8 + next() * 0.4) };
		});
	flora.stand('olive', [
		{ x: 8.6, y: slope(8.6, -2.4) - 0.1, z: -2.4, yaw: 1, size: 0.95 },
		...scatter(26, 4, 50, 0.95),
	]);
	flora.stand('cypress', scatter(12, 8, 44, 0.9));
	flora.stand('oleander', scatter(14, 0, 14, 0.7));
}
