// The options of @null3d/water that change how foam and the view from under the water look, on a small
// lake among dark hills. Bright balls stand in the water over a checked bed, so a lost, torn or
// smeared image of one shows at once. `view` picks the case:
//
// - `lace` looks down at thin foam round one ball, and `thin` sees the same foam from further off.
// - `strength` gives three balls foam of three strengths.
// - `white` looks at the white water round one ball from close by.
// - `mirror` looks along the underside of the surface, which mirrors the bed and the balls.
// - `clear` does so in very clear water through a wide lens.
// - `waterline` holds the camera half in the water, and `crest` just above the still level under a wave.
// - `absorption` swallows red first and leaves the bed without caustics.
// - `ball` sees far balls from just above the water, whose images lie close under the horizon.
// - `row` sees a row of balls from low to tall and two thin posts, with the water going on behind them
//   to the far shore, and `rough` sees them in rough water.
// - `bank` looks over a near bank, wider than the view, whose edge hides the nearer water.
// - `swell` holds the camera low over a tall open sea, whose waves stand above the eye.
//
// `plain` leaves the mirror out, `dim` the bed's caustics, and `gray` the colors of the balls and the
// post, so a test can tell what each one adds. `bare` leaves out the row's balls and posts and the
// bank, `eye` sets the camera's height in meters, `solid` the share of white water in the foam, and
// `reflection` sets the reflection's share of the render size.
//
// `boat` puts the camera on a turned boat that rises at `RISE`. At `BOAT_HOLD` seconds the boat brings
// the camera to the view's own place, so the picture must match the one without a boat.
import { defineSketch } from '@null3d/engine';
import {
	createOcean,
	createUnderwater,
	createWater,
	foamMap,
	OCEAN_BANDS,
	type UnderwaterOptions,
	type WaterOptions,
} from '@null3d/water';

type Point = [number, number, number];

interface View {
	readonly eye: Point;
	readonly target: Point;
	readonly fov?: number;
	readonly water?: Partial<WaterOptions>;
	/** The foam's strength round each of the near balls. */
	readonly foam?: readonly [number, number, number];
	readonly under?: UnderwaterOptions;
	readonly sea?: boolean;
	/** The share of white water in that foam, from 0 to 1. */
	readonly solid?: number;
	/** Whether a row of balls and thin posts stands in the water, in place of the usual things. */
	readonly row?: boolean;
	/** The height in meters of a bank that runs across the view, close to the camera. */
	readonly bank?: number;
}

/** A ball that stands in the water: x, z, radius and color. */
type Ball = readonly [number, number, number, string];

const ROW: readonly Ball[] = [0.2, 0.3, 0.4, 0.5, 0.8, 1.1, 1.5].map((radius, k) => [
	k * 2.8 - 8.6,
	6,
	radius,
	'#ff0000',
]);

/** The posts that stand in the water: x, z, width, height and color. */
type Post = readonly [number, number, number, number, string];

const THIN: readonly Post[] = [
	[-7.2, 6, 0.05, 1.2, '#ff0000'],
	[1.2, 6, 0.1, 1.6, '#ff0000'],
];
const POSTS: readonly Post[] = [[8, -12, 0.4, 8, '#ff00c8']];

const VIEWS: Record<string, View> = {
	lace: {
		eye: [-4, 2, 4],
		target: [-4, 0, 1],
		foam: [1, 1, 1],
		water: { foamOpacity: 0.4 },
	},
	thin: { eye: [0, 2.2, 15], target: [0, 0, 0], foam: [1, 1, 1], water: { foamOpacity: 0.4 } },
	strength: { eye: [1.5, 3.4, 11], target: [1.2, 0, 0], foam: [0.25, 0.6, 1] },
	white: { eye: [-3.4, 1.5, 3.4], target: [-3.6, 0, 1.2], foam: [1, 1, 1], solid: 0.9 },
	mirror: { eye: [0, -1, 14], target: [0, -0.6, 0], under: { mirror: 1 } },
	clear: {
		eye: [0, -1, 14],
		target: [0, -0.6, 0],
		fov: 100,
		under: { mirror: 1, density: 0.01 },
	},
	waterline: {
		eye: [0, -0.02, 14],
		target: [0, -0.02, 0],
		water: { waveAmplitude: 1 },
		under: { mirror: 1 },
	},
	crest: {
		eye: [0, 0.02, 14],
		target: [0, 0.5, 8],
		water: { waveAmplitude: 3 },
		under: { mirror: 1 },
	},
	absorption: {
		eye: [0, -1, 14],
		target: [0, -0.6, 0],
		under: { absorption: [2, 0.8, 0.7], bedCaustics: 0 },
	},
	ball: { eye: [0, 1.1, 46], target: [0, 0.6, 0] },
	row: { eye: [0, 2.4, 20], target: [0, 0.5, 0], row: true },
	rough: { eye: [0, 2.4, 20], target: [0, 0.5, 0], row: true, water: { ripple: 2 } },
	bank: { eye: [0, 2.4, 20], target: [0, 0.5, 0], bank: 1.65 },
	swell: { eye: [0, 0.15, 20], target: [0, 0.15, 0], sea: true },
};

const switches = new URL(import.meta.url).searchParams;
const view = VIEWS[switches.get('view') ?? 'mirror'] as View;
const reflection = Number(switches.get('reflection') ?? Number.NaN);

/** The lake's radius, and the sides of the hills around it. */
const LAKE = 200;
const SIDES = 96;

const around = (index: number, radius: number): [number, number] => {
	const angle = (index / SIDES) * Math.PI * 2;
	return [Math.cos(angle) * radius, Math.sin(angle) * radius];
};

/** The usual balls. The first three wear the foam. */
const BALLS: readonly Ball[] = [
	[-4, 0, 1.2, '#ff00c8'],
	[3, -8, 1.5, '#ff7a00'],
	[6, 6, 0.8, '#ff0000'],
	[0, -40, 4, '#e8e000'],
	[-30, -90, 8, '#ffffff'],
];

/** How fast the boat rises, in meters a second, and when it brings the camera to the view's place. */
const RISE = 0.5;
const BOAT_HOLD = 1;
/** The boat's turn about +y, in radians, and the camera's place on it. */
const BOAT_TURN = 0.6;
const ON_BOAT: Point = [0, 0.3, 2];

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground({ sky: { sunPosition: [-0.3, 0.35, -0.9], cloudCoverage: 0 } });
	scene.createDirectionalLight({ direction: [0.3, -0.5, 0.8], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.8 });
	const [x, height, z] = view.eye;
	const camera = scene.createPerspectiveCamera({
		fov: view.fov ?? 50,
		near: 0.05,
		far: 1000,
		position: [x, Number(switches.get('eye') ?? height), z],
		target: view.target,
	});
	scene.setActiveCamera(camera);
	const boat = switches.has('boat') ? scene.createGroup() : undefined;
	/** Puts the boat where its place at the hold puts the level view's camera at the view's eye. */
	const sail = () =>
		boat?.setPosition(
			x - ON_BOAT[2] * Math.sin(BOAT_TURN),
			height - ON_BOAT[1] + RISE * (ctx.time.now - BOAT_HOLD),
			z - ON_BOAT[2] * Math.cos(BOAT_TURN),
		);
	if (boat) {
		boat.setRotationEuler(0, BOAT_TURN, 0);
		camera.setParent(boat);
		camera.setPosition(...ON_BOAT);
		camera.setRotationEuler(0, -BOAT_TURN, 0);
	}

	const positions: number[] = [];
	const indices: number[] = [];
	for (let k = 0; k <= SIDES; k++) {
		const [ax, az] = around(k, LAKE - 12);
		const [bx, bz] = around(k, LAKE * 2.1);
		positions.push(ax, -6, az, bx, 120, bz);
		if (k < SIDES) indices.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 2, k * 2 + 1, k * 2 + 3);
	}
	scene.createMesh({
		mesh: geometry.fromArrays({
			positions: new Float32Array(positions),
			indices: new Uint32Array(indices),
			computeNormals: true,
		}),
		material: materials.standard({ color: '#1f3a1c', roughness: 1, doubleSided: true }),
	});
	const checks = new Uint8Array(64 * 64 * 4);
	for (let i = 0; i < 64 * 64; i++)
		checks.set((i + (i >> 6)) % 2 ? [190, 170, 130, 255] : [110, 90, 70, 255], i * 4);
	if (!view.sea)
		scene.createMesh({
			mesh: geometry.box({ width: 120, height: 0.2, depth: 120 }),
			material: materials.standard({
				map: ctx.textures.fromData({ data: checks, width: 64, height: 64, colorSpace: 'srgb' }),
				roughness: 1,
			}),
			position: [0, -2, 0],
		});
	const paint = (color: string) => (switches.has('gray') ? '#808080' : color);
	const bare = switches.has('bare');
	for (const [x, z, radius, color] of view.row ? (bare ? [] : ROW) : BALLS)
		scene.createMesh({
			mesh: geometry.sphere({ radius, widthSegments: 24, heightSegments: 16 }),
			material: materials.standard({
				color: paint(color),
				roughness: 1,
			}),
			position: [x, 0, z],
		});
	for (const [x, z, width, height, color] of view.row ? (bare ? [] : THIN) : POSTS)
		scene.createMesh({
			mesh: geometry.box({ width, height, depth: width }),
			material: materials.standard({ color: paint(color) }),
			position: [x, 0, z],
		});

	if (view.bank && !bare)
		scene.createMesh({
			mesh: geometry.box({ width: 60, height: 2 * view.bank, depth: 1 }),
			material: materials.standard({ color: '#4a6b30' }),
			position: [0, 0, 14],
		});

	if (view.sea) {
		const ocean = createOcean(ctx, {
			camera,
			bands: OCEAN_BANDS.map((band) => ({ ...band, height: band.height * 3 })),
		});
		return { onUpdate: () => ocean.update() };
	}
	const foam = view.foam;
	const water = createWater(ctx, {
		shapes: {
			kind: 'lake',
			shore: Array.from({ length: SIDES }, (_, k) => around(k, LAKE)),
			depth: 9,
			shoreWidth: 20,
		},
		waveAmplitude: 0.4,
		...(foam && {
			foam: foamMap(
				ctx,
				foam.map((strength, k) => {
					const [x, z, r] = BALLS[k] as Ball;
					return { x, z, r, strength, solid: Number(switches.get('solid') ?? view.solid ?? 0) };
				}),
				{ origin: [-20, -20], size: [40, 40], width: 512, height: 512, reach: 1.2 },
			),
		}),
		...(Number.isFinite(reflection) && {
			reflectionScale: reflection as 1 | 0.5 | 0.25,
		}),
		...view.water,
	});
	water.setCaustics([0.55, 0.5, 0.38]);
	const under =
		view.under &&
		createUnderwater(ctx, camera, water, {
			...view.under,
			...(switches.has('plain') && { mirror: 0 }),
			...(switches.has('dim') && { bedCaustics: 0 }),
		});
	const update = () => {
		under?.update([0.72, 0.84, 1], [0.55, 0.5, 0.38]);
		water.update();
	};
	// The boat moves first, and the water reads the camera's place after the engine moved it.
	return boat ? { onUpdate: sail, onLateUpdate: update } : { onUpdate: update };
});
