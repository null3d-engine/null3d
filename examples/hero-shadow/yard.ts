// The yard of the hero shadow demo: loose sand that takes the marks of tires, sandstone boulders, a
// ruined rubble wall with sand on its top, dry reeds and two olive trees.
import { math, type PerspectiveCamera, type SketchContext } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import type { GroundMarks } from '../addons/ground-marks/index';
import { Builder } from '../lib/builder';
import { loadFlora } from '../lib/flora';
import { loadGardenScans, loadTownScans, scanSurface } from '../lib/scans';
import { softGround } from '../lib/soft-ground';
import { createSway } from '../lib/sway';
import { mossyStone, scatter, standReeds, standRocks } from '../lib/wild';

/** The color of the sand that lies on the stones. */
const SAND = [0.46, 0.34, 0.215] as const;
/** The ring that the car needs, in meters from the middle. */
const FREE = [2.4, 9.6] as const;

/** Builds the yard round the car's ring, and gives the sand's material and the wind's step. */
export async function createYard(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	marks: GroundMarks,
) {
	const { scene, geometry } = ctx;
	const wind = createWind(ctx, { camera, box: 60, air: { speed: 2.2 } });
	const sway = createSway(ctx, { wind, swayDistance: 60 });
	const [flora, garden, town] = await Promise.all([
		loadFlora(ctx, sway, ['olive', 'juniper']),
		loadGardenScans(ctx),
		loadTownScans(ctx),
	]);
	const sand = softGround(ctx, 'sand', marks);
	scene.createMesh({
		mesh: geometry.plane({ width: 400, height: 400 }),
		material: sand,
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});

	const stone = mossyStone(ctx, garden, {
		color: [0.42, 0.31, 0.2],
		hue: 0.25,
		cover: { color: SAND, amount: 0.62 },
	});
	const outside = (x: number, z: number) => {
		const away = Math.hypot(x, z);
		return away > FREE[1] + 0.8 ? 1 - math.smoothstep(away, 16, 60) * 0.85 : 0;
	};
	const ground = () => 0;
	const lie = { from: [-60, -60], to: [60, 60], ground } as const;
	standRocks(ctx, stone, [
		{ x: -11.4, y: -0.5, z: -5.2, yaw: 0.6, size: 1.7, shape: 0 },
		{ x: 10.9, y: -0.35, z: -6.4, yaw: 2.1, size: 1.25, shape: 1 },
		{ x: -8.4, y: -0.35, z: 9.6, yaw: 4.2, size: 1.1, shape: 2 },
		{ x: 0.1, y: -0.16, z: 0.2, yaw: 1.2, size: 0.5, shape: 1 },
		...scatter({
			...lie,
			seed: 5,
			tries: 420,
			chance: (x, z) => 0.42 * outside(x, z),
			size: [0.1, 1.5],
			sink: 0.32,
			room: 1.6,
			lean: 0.2,
		}),
	]);
	standReeds(
		ctx,
		sway,
		scatter({
			...lie,
			seed: 8,
			tries: 900,
			chance: (x, z) => 0.5 * outside(x, z),
			size: [0.35, 0.85],
			sink: 0.05,
			room: 0.7,
		}),
		60,
	);
	flora.stand('olive', [
		{ x: -15, y: 0, z: -14, yaw: 1, size: 0.95 },
		{ x: 17, y: 0, z: -11, yaw: 3.4, size: 1.1 },
		{ x: 13, y: 0, z: 16, yaw: 5, size: 0.9 },
		{ x: -19, y: 0, z: 12, yaw: 2.2, size: 1.05 },
	]);
	flora.stand(
		'juniper',
		scatter({
			...lie,
			seed: 13,
			tries: 130,
			chance: (x, z) => 0.5 * outside(x, z),
			size: [0.5, 1.1],
			sink: 0.08,
			room: 3,
		}),
	);

	// The wall: rough blocks in a line that has fallen in at one end.
	const next = math.randFloat;
	math.seed(11);
	const wall = new Builder();
	for (let x = -17; x < 17; x += 0.9) {
		const height =
			1.5 * math.smoothstep(x, -16, -6) + 0.35 * next(0, 1) + (x > 5 && x < 9 ? -1.1 : 0);
		if (height < 0.3) continue;
		const z = -13.4 + next(-0.06, 0.06);
		wall.box([x - 0.49, -0.1, z - 0.33], [x + 0.49, height, z + 0.33 + next(0, 0.1)]);
	}
	scene.createMesh({
		mesh: geometry.fromArrays(wall.arrays()),
		material: scanSurface(ctx, town, 'rubble', {
			color: [0.4, 0.29, 0.18],
			cover: { color: SAND, amount: 0.7 },
			foot: { color: [0.3, 0.215, 0.13], climb: 0.4 },
			vertexColors: false,
		}),
		castShadows: true,
		receiveShadows: true,
	});
	return {
		sand,
		/** Moves the wind on. Call once a frame. */
		update() {
			wind.update();
			sway.update();
		},
	};
}
