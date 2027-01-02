// The light grid demo's courtyard: a floor of worn clay flags between a white wall, a red wall and a
// house whose lower floor stands open behind four arches. The hall behind the arches never sees the
// sun, so all of its light comes in from the floor and the walls outside.
import type { QueryTarget, SketchContext } from '@null3d/engine';
import { Builder, type V3 } from '../lib/builder';
import { loadObjects, type ObjectPlaces, potGroup, standObjects } from '../lib/objects';
import { loadTownScans, type ScanName, type ScanSurface, scanSurface } from '../lib/scans';

/** The layer of the plants and the furniture, whose small shapes shade no probe. */
export const PROPS = 2;
/** The face of the arches, the back of the hall behind them, and half the court's width, in meters. */
const FRONT = -6;
const BACK = -9.4;
const HALF = 6;
/** The box that the probes cover: the court and the hall, from the floor to the eaves. */
export const BOX = { min: [-5.6, 0.3, BACK + 0.4], max: [5.6, 6.3, 5.4] } as const;

const BAY = 3;
const [SPRING, RADIUS, CEILING] = [1.95, 1.12, 3.5];

/** The front of the hall: five piers, and between them the wall over each arch and its underside. */
function arches(b: Builder): void {
	const [front, back, over] = [FRONT, FRONT - 0.55, CEILING + 0.4];
	const half = BAY / 2 - RADIUS;
	for (let k = 0; k <= 4; k++) {
		const x = -HALF + BAY * k;
		// The piers at the ends run on into the side walls, so no light passes between the two.
		b.box([k === 0 ? x - 0.2 : x - half, 0, back], [k === 4 ? x + 0.2 : x + half, over, front]);
		if (k === 4) break;
		const middle = x + BAY / 2;
		const steps = 18;
		const at = (i: number): readonly [number, number] => {
			const a = Math.PI * (1 - i / steps);
			return [middle + Math.cos(a) * RADIUS, SPRING + Math.sin(a) * RADIUS];
		};
		for (let i = 0; i < steps; i++) {
			const [[l, y], [r, Y]] = [at(i), at(i + 1)];
			b.face([l, y, front], [r, Y, front], [r, over, front], [l, over, front]);
			b.face([r, Y, back], [l, y, back], [l, over, back], [r, over, back]);
			b.face([l, y, back], [r, Y, back], [r, Y, front], [l, y, front]);
		}
	}
}

/** Builds the court, and gives the color that each of its surfaces sends back to the light grid. */
export async function createCourt(
	ctx: SketchContext,
): Promise<(object: QueryTarget | null) => V3 | undefined> {
	const { scene, geometry } = ctx;
	const [scans, objects] = await Promise.all([loadTownScans(ctx), loadObjects(ctx)]);
	const colors = new Map<unknown, V3>();
	const add = (mesh: Builder, scan: ScanName, color: V3, look: ScanSurface = {}) => {
		const made = scene.createMesh({
			mesh: geometry.fromArrays(mesh.arrays()),
			material: scanSurface(ctx, scans, scan, { color, ...look }),
			castShadows: true,
			receiveShadows: true,
		});
		colors.set(made, color);
	};
	const foot = { color: [0.2, 0.13, 0.08], climb: 0.35 } as const;

	add(new Builder().box([-9, -0.4, BACK], [9, 0, 9]), 'flags', [0.47, 0.215, 0.1], {
		drift: 0.35,
		relief: 1.3,
	});

	const house = new Builder();
	arches(house);
	// The hall's back wall and sides, the ceiling, and the upper floor with its two windows.
	house.box([-HALF - 0.2, 0, BACK - 0.4], [HALF + 0.2, CEILING + 0.1, BACK]);
	house.box([-HALF - 0.4, 0, BACK - 0.4], [-HALF, 7, FRONT - 0.01]);
	house.box([HALF, 0, BACK - 0.4], [HALF + 0.4, 7, FRONT - 0.01]);
	house.box([-HALF - 0.2, CEILING, BACK - 0.4], [HALF + 0.2, 6.6, FRONT - 0.5]);
	house.box([-HALF - 0.2, CEILING + 0.4, FRONT - 0.56], [HALF + 0.2, 6.6, FRONT]);
	add(house, 'plaster', [0.72, 0.66, 0.57], { foot, drift: 0.5, hue: 1, relief: 1.7 });

	const white = new Builder().box([-HALF - 0.4, 0, FRONT - 0.3], [-HALF, 4.6, 9]);
	white.box([-9, 0, 8.6], [9, 3.2, 9]);
	add(white, 'plaster', [0.78, 0.74, 0.67], { foot, drift: 0.5, hue: 1, relief: 1.7 });
	const red = new Builder().box([HALF, 0, FRONT - 0.3], [HALF + 0.4, 4.6, 9]);
	add(red, 'plaster', [0.52, 0.13, 0.055], { foot, drift: 0.45 });

	// Stone bands: the string course over the arches, the imposts, sills and the walls' copings.
	const stone = new Builder();
	stone.box([-HALF, CEILING + 0.4, FRONT], [HALF, CEILING + 0.56, FRONT + 0.09]);
	for (let k = 0; k <= 4; k++) {
		const x = -HALF + BAY * k;
		const [l, r] = [Math.max(x - 0.42, -HALF), Math.min(x + 0.42, HALF)];
		stone.box([l, SPRING - 0.1, FRONT - 0.58], [r, SPRING, FRONT + 0.05]);
		stone.box([l, 0, FRONT - 0.58], [r, 0.22, FRONT + 0.05]);
	}
	stone.box([-HALF - 0.48, 4.6, FRONT], [-HALF + 0.08, 4.72, 9]);
	stone.box([HALF - 0.08, 4.6, FRONT], [HALF + 0.48, 4.72, 9]);

	const timber = new Builder();
	for (let x = -HALF + 0.5; x < HALF; x += 1)
		timber.box([x - 0.08, CEILING - 0.18, BACK], [x + 0.08, CEILING, FRONT - 0.55]);
	// Two doors in the hall, and the shutters of the upper windows.
	const painted = new Builder();
	for (const x of [-3.1, 2.9]) {
		stone.box([x - 0.72, 0, BACK], [x - 0.55, 2.35, BACK + 0.1]);
		stone.box([x + 0.55, 0, BACK], [x + 0.72, 2.35, BACK + 0.1]);
		stone.box([x - 0.72, 2.35, BACK], [x + 0.72, 2.55, BACK + 0.1]);
		painted.box([x - 0.55, 0, BACK], [x - 0.01, 2.35, BACK + 0.05]);
		painted.box([x + 0.01, 0, BACK], [x + 0.55, 2.35, BACK + 0.05]);
		stone.box([x - 0.6, 4.55, FRONT], [x + 0.6, 4.67, FRONT + 0.12]);
		painted.box([x - 0.5, 4.67, FRONT], [x - 0.01, 5.95, FRONT + 0.06]);
		painted.box([x + 0.01, 4.67, FRONT], [x + 0.5, 5.95, FRONT + 0.06]);
	}
	// Two tall jars of white clay in the hall show the floor's light on their round sides.
	for (const x of [-1.5, 4.5])
		stone.turn(
			[x, 0, BACK + 0.75],
			[
				[0.16, 0],
				[0.3, 0.3],
				[0.36, 0.62],
				[0.3, 0.95],
				[0.15, 1.16],
				[0.2, 1.24],
				[0.19, 1.26],
				[0.1, 1.2],
			],
			28,
		);
	add(stone, 'plaster', [0.56, 0.48, 0.37], { tile: 1.1, drift: 0.4 });
	add(timber, 'boards', [0.16, 0.085, 0.045], { tile: 1.2 });
	add(painted, 'boards', [0.035, 0.12, 0.13], { tile: 1.1, hue: 0.2 });
	// The eaves of the roof over the upper floor.
	const roof = new Builder().face(
		[-HALF - 0.6, 6.5, FRONT + 0.55],
		[HALF + 0.6, 6.5, FRONT + 0.55],
		[HALF + 0.6, 8.2, BACK - 0.4],
		[-HALF - 0.6, 8.2, BACK - 0.4],
	);
	roof.box([-HALF - 0.6, 6.4, FRONT - 0.1], [HALF + 0.6, 6.49, FRONT + 0.55]);
	add(roof, 'tile', [0.42, 0.15, 0.07], { relief: 1.4 });

	const places: ObjectPlaces = {
		'cafe-table': [{ x: 1.6, y: 0, z: -7.7, yaw: 0.5, size: 1 }],
		'cafe-chair': [
			{ x: 0.9, y: 0, z: -7.4, yaw: 1.9, size: 1 },
			{ x: 2.35, y: 0, z: -7.9, yaw: -1.5, size: 1 },
		],
		bench: [{ x: -4.4, y: 0, z: BACK + 0.45, yaw: 0, size: 1 }],
	};
	potGroup(places, { x: -5.1, y: 0, z: -4.6 });
	potGroup(places, { x: 5, y: 0, z: -4.9 });
	potGroup(places, { x: 5.1, y: 0, z: 0.4 });
	for (const batch of standObjects(ctx, objects, places)) batch.setLayers(PROPS);
	return (object) => colors.get(object);
}
