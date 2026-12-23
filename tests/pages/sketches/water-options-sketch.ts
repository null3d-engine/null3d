// The options of @null3d/water that change how foam and the view from under the water look, on a small
// lake among dark hills. Bright balls stand in the water over a checked bed, so a lost, torn or
// smeared image of one shows at once. `view` picks the case:
//
// - `lace` looks down at thin foam round one ball, and `thin` sees the same foam from further off.
// - `strength` gives three balls foam of three strengths.
// - `mirror` looks along the underside of the surface, which mirrors the bed and the balls.
// - `clear` does so in very clear water through a wide lens.
// - `waterline` holds the camera half in the water, and `crest` just above the still level under a wave.
// - `absorption` swallows red first and leaves the bed without caustics.
// - `ball` sees far balls from just above the water, whose images lie close under the horizon.
// - `behind` sees one ball from above the water, which goes on behind it to the far shore, and
//   `rough` sees a nearer one in rough water.
// - `swell` holds the camera low over a tall open sea, whose waves stand above the eye.
//
// `plain` leaves the mirror out, `dim` the bed's caustics, and `gray` the colors of the balls and the
// post, so a test can tell what each one adds.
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
	/** The one ball that stands in the water, with no post. All of them stand there by default. */
	readonly only?: number;
}

const VIEWS: Record<string, View> = {
	lace: {
		eye: [-4, 2, 4],
		target: [-4, 0, 1],
		foam: [1, 1, 1],
		water: { foamOpacity: 0.4 },
	},
	thin: { eye: [0, 2.2, 15], target: [0, 0, 0], foam: [1, 1, 1], water: { foamOpacity: 0.4 } },
	strength: { eye: [1.5, 3.4, 11], target: [1.2, 0, 0], foam: [0.25, 0.6, 1] },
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
	behind: { eye: [0, 2.4, 20], target: [0, 0.5, 0], only: 1 },
	rough: { eye: [0, 2.4, 20], target: [0, 0.5, 0], only: 2, water: { ripple: 2 } },
	swell: { eye: [0, 0.15, 20], target: [0, 0.15, 0], sea: true },
};

const switches = new URL(import.meta.url).searchParams;
const view = VIEWS[switches.get('view') ?? 'mirror'] as View;

/** The lake's radius, and the sides of the hills around it. */
const LAKE = 200;
const SIDES = 96;

const around = (index: number, radius: number): [number, number] => {
	const angle = (index / SIDES) * Math.PI * 2;
	return [Math.cos(angle) * radius, Math.sin(angle) * radius];
};

/** The balls that stand in the water: x, z, radius and color. The first three wear the foam. */
const BALLS = [
	[-4, 0, 1.2, '#ff00c8'],
	[3, -8, 1.5, '#ff7a00'],
	[6, 6, 0.8, '#ff0000'],
	[0, -40, 4, '#e8e000'],
	[-30, -90, 8, '#ffffff'],
] as const;
type Ball = (typeof BALLS)[number];

export default defineSketch(async (ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground({ sky: { sunPosition: [-0.3, 0.35, -0.9], cloudCoverage: 0 } });
	scene.createDirectionalLight({ direction: [0.3, -0.5, 0.8], intensity: 3 });
	scene.createAmbientLight({ intensity: 0.8 });
	const camera = scene.createPerspectiveCamera({
		fov: view.fov ?? 50,
		near: 0.05,
		far: 1000,
		position: view.eye,
		target: view.target,
	});
	scene.setActiveCamera(camera);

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
	for (const [x, z, radius, color] of view.only === undefined ? BALLS : [BALLS[view.only] as Ball])
		scene.createMesh({
			mesh: geometry.sphere({ radius, widthSegments: 24, heightSegments: 16 }),
			material: materials.standard({
				color: paint(color),
				roughness: 1,
			}),
			position: [x, 0, z],
		});
	if (view.only === undefined)
		scene.createMesh({
			mesh: geometry.box({ width: 0.4, height: 8, depth: 0.4 }),
			material: materials.standard({ color: paint('#ff00c8') }),
			position: [8, 0, -12],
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
					return { x, z, r, strength };
				}),
				{ origin: [-20, -20], size: [40, 40], width: 512, height: 512, reach: 1.2 },
			),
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
	return {
		onUpdate() {
			under?.update([0.72, 0.84, 1], [0.55, 0.5, 0.38]);
			water.update();
		},
	};
});
