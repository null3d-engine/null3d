// The Knight's yard in winter: fresh snow that takes the marks of its boots, the ruined walls and
// corner towers of a small keep, boulders and bare beeches. Snow lies on every upper face, first in
// the hollows of the stones, and none of it is in the models or the scans.
import { math, type PerspectiveCamera, type SketchContext } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import type { GroundMarks } from '../addons/ground-marks/index';
import { standPart } from '../lib/blender-models';
import { Builder } from '../lib/builder';
import { loadFlora } from '../lib/flora';
import { loadTownScans, scanSurface } from '../lib/scans';
import { softGround } from '../lib/soft-ground';
import { createSway } from '../lib/sway';
import { scatter, standRocks } from '../lib/wild';

/** The snow's color, and half the side of the walls' square, in meters. */
const SNOW = { color: [0.8, 0.85, 0.92], amount: 0.72 } as const;
const HALF = 9;

/** The keep's walls: broken courses with a gate at the front, and a tower at each back corner. */
function walls(): Builder {
	const wall = new Builder();
	math.seed(4);
	const run = (from: number, to: number, place: (at: number, h: number) => void) => {
		for (let at = from; at < to; at += 0.8)
			place(at, Math.max(0.5, 2.3 + 0.55 * Math.sin(at * 0.7) + math.randFloat(-0.35, 0.35)));
	};
	run(-HALF, HALF, (x, h) => wall.box([x, -0.2, -HALF - 0.35], [x + 0.82, h + 0.5, -HALF + 0.35]));
	for (const side of [-HALF, HALF])
		run(-HALF, 7, (z, h) => {
			const low = h * (1 - 0.75 * math.smoothstep(z, -2, 7));
			wall.box([side - 0.33, -0.2, z], [side + 0.33, low, z + 0.82]);
		});
	for (const x of [-HALF, HALF]) {
		wall.box([x - 1.2, -0.2, -HALF - 1.2], [x + 1.2, 4.2, -HALF + 1.2]);
		// The battlements, one tooth to a corner and one between.
		for (const [dx, dz] of [
			[-1.05, -1.05],
			[0, -1.05],
			[1.05, -1.05],
			[-1.05, 0],
			[1.05, 0],
			[-1.05, 1.05],
			[0, 1.05],
			[1.05, 1.05],
		] as const)
			wall.box([x + dx - 0.27, 4.1, -HALF + dz - 0.27], [x + dx + 0.27, 4.85, -HALF + dz + 0.27]);
	}
	// The plinth of a lost statue, off the Knight's round.
	return wall
		.box([-0.7, -0.1, -0.7], [0.7, 0.35, 0.7])
		.box([-0.45, 0.35, -0.45], [0.45, 1.05, 0.45]);
}

/** Builds the yard, and gives the snow's material and the step of the trees in the wind. */
export async function createYard(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	marks: GroundMarks,
) {
	const { scene, geometry } = ctx;
	const wind = createWind(ctx, { camera, box: 60, air: { speed: 1.6 } });
	const sway = createSway(ctx, { wind, swayDistance: 60 });
	const [flora, town] = await Promise.all([loadFlora(ctx, sway, ['beech']), loadTownScans(ctx)]);
	const snow = softGround(ctx, 'snow', marks);
	scene.createMesh({
		mesh: geometry.plane({ width: 500, height: 500 }),
		material: snow,
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.fromArrays(walls().arrays()),
		material: scanSurface(ctx, town, 'rubble', {
			color: [0.2, 0.18, 0.16],
			hue: 0.3,
			cover: SNOW,
			vertexColors: false,
		}),
		castShadows: true,
		receiveShadows: true,
	});

	const boulder = scanSurface(ctx, town, 'cliff', {
		color: [0.15, 0.145, 0.14],
		tile: 2.2,
		relief: 1.5,
		hue: 0.2,
		cover: SNOW,
		vertexColors: false,
	});
	const outside = (x: number, z: number) =>
		Math.max(Math.abs(x), Math.abs(z)) > HALF + 2
			? 1 - 0.7 * math.smoothstep(Math.hypot(x, z), 20, 70)
			: 0;
	const lie = { from: [-70, -70], to: [70, 40], ground: () => 0 } as const;
	standRocks(ctx, boulder, [
		{ x: -6.6, y: -0.2, z: -6.4, yaw: 0.7, size: 0.75, shape: 0 },
		{ x: -5.5, y: -0.1, z: -7.2, yaw: 2.7, size: 0.4, shape: 1 },
		{ x: 6.9, y: -0.25, z: -4.6, yaw: 4.1, size: 0.9, shape: 1 },
		{ x: 6.2, y: -0.1, z: 2.4, yaw: 1.4, size: 0.45, shape: 2 },
		...scatter({
			...lie,
			seed: 6,
			tries: 300,
			chance: (x, z) => 0.4 * outside(x, z),
			size: [0.2, 1.6],
			sink: 0.3,
			room: 2.5,
		}),
	]);
	// Beeches without their leaves.
	const [wood] = flora.parts('beech');
	if (!wood) throw new Error('the beech has no wood');
	const trees = scatter({
		...lie,
		seed: 21,
		tries: 420,
		chance: (x, z) => (z < 6 ? 0.55 * outside(x, z) : 0),
		size: [1.1, 1.9],
		sink: 0.1,
		room: 5,
	});
	standPart(ctx, wood.part, trees, wood.material, true, true);
	return {
		snow,
		/** Moves the wind on. Call once a frame. */
		update() {
			wind.update();
			sway.update();
		},
	};
}
