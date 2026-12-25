// Leaves of @null3d/particles that settle on a mossy bank, drift down a stream round two stones, and
// go over a small fall into a pool. The wind blows in long gusts, which lift the leaves again.
//
// Switches: `?view=close` looks at the leaves at rest from close by, `?view=lip` at the fall's lip,
// `?view=stone` at the foot of a stone, `?view=pool` at the still water beside the current,
// `?view=side` at that stone from farther away, `?view=drift` at the stream from its bank, and
// `?view=stream` along it. `?view=one` watches one large leaf, and `?sun=low` puts the sun low behind
// that leaf. `?debug=motion` shows how far each pixel moved. `?count=8000` sets the leaves,
// `?leaves=off` leaves them out, `?detail=0.5` makes their shapes simpler, `?shadows=off` takes away
// their shadows, `?rest=10` sets how far the leaves at rest cast them, and `?mirror=off` leaves them
// out of the water's reflection. `?gust=1.5,4` sends gusts at those times.
import { defineSketch } from '@null3d/engine';
import { createLeaves, type Leaves } from '@null3d/particles';
import { createWater, createWaterfall } from '@null3d/water';
import { createWind } from '@null3d/wind';

const params = new URL(import.meta.url).searchParams;

/** Where the water ends at the fall, and how far below it the pool lies. */
const LIP = 7;
const DROP = 2.4;
/** The stream's middle and half its width. */
const middle = (x: number) => 0.6 * Math.sin(x * 0.35);
const HALF = 1.1;
/** The stream widens into a still pool on both sides, where the current does not reach. */
const POOL = -5.5;
const half = (x: number) => HALF + 1.4 * Math.max(0, 1 - ((x - POOL) / 2.2) ** 2);

const smooth = (from: number, to: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
	return t * t * (3 - 2 * t);
};

/** The ground's height: banks with a few hollows, the stream's bed, and the pool under the fall. */
function height(x: number, z: number): number {
	const away = Math.abs(z - middle(x));
	const hollows = 0.045 * Math.sin(x * 2.6 + z) * Math.cos(z * 2.3 - x * 0.7);
	const bank = 0.12 + 0.3 * smooth(1, 6, away) + 0.1 * Math.sin(x * 0.9) * Math.cos(z * 0.8);
	const wide = half(x);
	const edge = smooth(wide - 0.27, wide + 0.27, away);
	const high = -0.3 + (bank + hollows + 0.3) * edge;
	const low = -DROP - 0.35 + 0.6 * smooth(2.4, 4, Math.hypot(x - LIP - 1.6, z - middle(LIP)));
	return x < LIP ? high : x > LIP + 0.3 ? low : high + ((low - high) * (x - LIP)) / 0.3;
}

const STONES = [
	{ at: [-3, 0.35, middle(-3) + 0.35], radius: 0.4 },
	{ at: [2.4, 0.75, 2.6], radius: 0.7 },
	{ at: [-1.2, 0.5, -2.6], radius: 0.45 },
] as const;

const VIEWS: Record<string, [[number, number, number], [number, number, number]]> = {
	wide: [
		[1, 3.6, 8.6],
		[0.5, -0.3, 0],
	],
	close: [
		[-0.6, 0.75, 3.4],
		[-0.6, 0.2, 2.4],
	],
	lip: [
		[LIP + 2.4, 0.5, 2.6],
		[LIP - 0.1, -0.25, 0.3],
	],
	stone: [
		[2.2, 0.95, 4.6],
		[2.4, 0.2, 2.7],
	],
	side: [
		[-3.5, 2.6, 7],
		[2.8, 1.6, 3.8],
	],
	pool: [
		[POOL + 0.5, 1.5, 4.4],
		[POOL + 0.2, 0, 1.4],
	],
	drift: [
		[-0.4, 1.2, 3],
		[-1.4, 0, 0.1],
	],
	one: [
		[-2.2, 1.3, 3.7],
		[0.3, 0.4, 3.7],
	],
	stream: [
		[-6.5, 0.8, 0.2],
		[-2, -0.2, 0],
	],
};

export default defineSketch(async (ctx) => {
	const { scene, assets, geometry, materials, debug, time } = ctx;
	if (params.get('debug') === 'motion') debug.view('motion');
	const low = params.get('sun') === 'low';
	const sun: [number, number, number] = low ? [1, 0.35, -0.3] : [0.5, 0.7, 0.6];
	scene.setBackground({ sky: { sunPosition: sun, cloudCoverage: 0.2 } });
	scene.setEnvironment(await assets.skyEnvironment(), { intensity: 0.6 });
	const direction: [number, number, number] = [-sun[0], -sun[1], -sun[2]];
	// Without the mirror, the leaves have a layer of their own, which the water does not reflect.
	const own = params.get('mirror') === 'off' ? 2 : 1;
	const layers = 1 | own;
	scene.createDirectionalLight({ direction, intensity: 4, castShadows: true, layers });
	const [eye, target] = VIEWS[params.get('view') ?? 'wide'] ?? (VIEWS.wide as never);
	const camera = scene.createPerspectiveCamera({
		fov: 42,
		near: 0.05,
		far: 200,
		position: eye,
		target,
		layers,
	});
	scene.setActiveCamera(camera);

	const side = 121;
	const size = 24;
	const positions = new Float32Array(side * side * 3);
	const indices: number[] = [];
	for (let j = 0; j < side; j++)
		for (let i = 0; i < side; i++) {
			const [x, z] = [(i / (side - 1) - 0.5) * size, (j / (side - 1) - 0.5) * size];
			positions.set([x, height(x, z), z], (j * side + i) * 3);
			if (i === 0 || j === 0) continue;
			const at = j * side + i;
			indices.push(at - side - 1, at - 1, at, at - side - 1, at, at - side);
		}
	scene.createMesh({
		mesh: geometry.fromArrays({ positions, indices, computeNormals: true }),
		material: materials.standard({ color: '#46552a', roughness: 0.95 }),
		receiveShadows: true,
	});
	const rock = materials.standard({ color: '#77736a', roughness: 0.9 });
	for (const { at, radius } of STONES)
		scene.createMesh({
			mesh: geometry.sphere({ radius, widthSegments: 32, heightSegments: 20 }),
			material: rock,
			position: [at[0], at[1] - radius, at[2]],
			castShadows: true,
			receiveShadows: true,
		});

	const one = params.get('view') === 'one';
	const wind = createWind(ctx, { camera, air: { speed: one ? 0.3 : 1.6 } });
	wind.setSurges({ strength: one ? 0 : 3 });
	const xs = Array.from({ length: 40 }, (_, k) => -12 + ((LIP + 12) * k) / 39);
	const current = (x: number, z: number) =>
		[0.7 * (1 - smooth(HALF * 0.8, HALF * 1.2, Math.abs(z - middle(x)))), 0] as const;
	const water = createWater(ctx, {
		shapes: [
			{
				kind: 'river',
				middle: xs.map((x) => [x, middle(x)] as const),
				halfWidth: xs.map(half),
				current,
			},
		] as never,
		waveAmplitude: 0.15,
		layers: 1,
		ripple: 0.4,
		wind: wind.field,
	});
	const fall = await createWaterfall(ctx, {
		lip: [LIP, middle(LIP)],
		direction: [1, 0],
		halfWidth: HALF,
		drop: DROP,
		speed: 0.9,
		narrow: 0.1,
	} as never);

	const times = (params.get('gust') ?? '').split(',').filter(Boolean).map(Number);
	// A gust turns about its middle, where the air is still. So it starts to the side of the close
	// view, and its strongest ring crosses that.
	const [gustX, gustZ, strength] = one ? [-1.5, 3.2, 18] : [-6, -4.3, 24];
	// A held page works out all its time in one frame, so the leaves know their first gust from the
	// start. A gust moves nothing before its own time.
	const sent = times.length > 0 ? [gustX, gustZ, strength, times[0] as number] : [0, 0, 0, 0];
	const air = Object.create(wind.field.air, { sent: { value: sent } }) as typeof wind.field.air;

	const leaves =
		params.get('leaves') === 'off'
			? undefined
			: await createLeaves(ctx, {
					from: one
						? [{ at: [0, 1.5, 3.2], radius: 0.1 }]
						: [
								{ at: [-4.5, 5, 2.2], radius: 2.8 },
								{ at: [1, 5.5, -4], radius: 3 },
								{ at: [4, 5, 4.4], radius: 2.4 },
							],
					ground: { size, height },
					water,
					wind: { air },
					stones: STONES.map(({ at, radius }) => ({
						at,
						radius,
						height: (x, z) =>
							at[1] - radius + Math.sqrt(radius ** 2 - (x - at[0]) ** 2 - (z - at[2]) ** 2),
					})),
					count: one ? 1 : Number(params.get('count') ?? 2500),
					colors: [
						[0.44, 0.053, 0.031],
						[0.57, 0.144, 0.032],
						[0.6, 0.29, 0.038],
						[0.2, 0.105, 0.05],
					],
					seed: one ? 9 : 5,
					...(one && { size: [0.12, 0.12], dry: 0 }),
					castShadows: params.get('shadows') !== 'off',
					layers: own,
					detail: Number(params.get('detail') ?? 1),
				});
	const reach = params.get('rest');
	if (reach) leaves?.batches[1]?.setDrawRange(0, Number(reach));

	/** Keeps the camera beside the one leaf, wherever the wind takes it. */
	const follow = ({ batches }: Leaves) => {
		for (const { positions, scales } of batches)
			for (let row = 0; row * 3 < scales.length; row++) {
				if (!scales[row * 3]) continue;
				const x = positions[row * 3] as number;
				const z = positions[row * 3 + 2] as number;
				const y = height(x, z);
				const above = positions[row * 3 + 1] as number;
				if (low) camera.setPosition(x - 0.55, above - 0.05, z + 0.16);
				else camera.setPosition(x - 1.3, y + 0.75, z + 0.5);
				camera.lookAt(x, low ? above : y + 0.2, z);
				return;
			}
	};
	return {
		onUpdate() {
			while (times.length > 0 && time.now >= (times[0] as number)) {
				sent[3] = times.shift() as number;
				wind.gust([gustX, gustZ], strength);
			}
		},
		onLateUpdate() {
			wind.update();
			water.update();
			fall.update();
			leaves?.update();
			if (one && leaves) follow(leaves);
		},
	};
});
