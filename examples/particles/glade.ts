// The particles demo's scenery: a clearing in a birch wood in autumn, on scanned leaf litter and
// moss. Birches in gold and rust stand round it with dark beeches behind them, ferns have turned
// brown, and a ring of stones holds the fire's logs. Two fallen trunks serve as seats.
import { math, type PerspectiveCamera, type SketchContext, type Vec3Like } from '@null3d/engine';
import { createTerrain } from '@null3d/terrain';
import type { Wind } from '@null3d/wind';
import { type Stand, standPart } from '../lib/blender-models';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import { loadGardenScans } from '../lib/scans';
import { createSway } from '../lib/sway';
import { GROUND_LAYERS, groundMaps, mossyStone, scatter, standRocks, standWood } from '../lib/wild';

const { smoothstep } = math;
const noise = new Noise(17);

/** The colors that turn green leaves to gold, orange and rust, as linear factors. */
const AUTUMN = [
	[3.1, 1.6, 0.4],
	[3.4, 1.2, 0.35],
	[2.7, 0.8, 0.35],
	[2.1, 1.65, 0.5],
] as const;
/** The height of a birch's crown over its foot, for a size of 1, and the crown's reach, in meters. */
const CROWN = 6;
export const CROWN_REACH = 2.6;

/** The ground: level in the clearing, where the leaves settle, and rolling under the wood. */
const ground = (x: number, z: number) =>
	3.2 * noise.fbm2(x * 0.05, z * 0.05, 3) * smoothstep(Math.hypot(x, z), 14, 34);

/** Trodden gravel round the fire, moss in patches, and fallen leaves over the rest. */
function layers(x: number, z: number, out: number[]): void {
	const patch = noise.fbm2(x * 0.3, z * 0.3, 4);
	const fire = 1 - smoothstep(Math.hypot(x, z) + 0.9 * patch, 1, 2);
	const moss = smoothstep(patch, 0.05, 0.2) * (1 - fire);
	out[0] = moss;
	out[1] = Math.max(1 - moss - fire, 0);
	out[2] = 0;
	out[3] = fire;
}

/** The glade in the demo's frame. */
export interface Glade {
	/** The middles of the birches' crowns, from which the leaves fall. */
	readonly crowns: readonly (readonly [x: number, y: number, z: number])[];
	readonly ready: Promise<void>;
	update(eye: Vec3Like): void;
}

/** Makes the glade. Its plants sway in `wind`. */
export async function createGlade(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	wind: Wind,
): Promise<Glade> {
	const sway = createSway(ctx, { wind, swayDistance: 40 });
	const [scans, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['birch', 'beech', 'fern', 'autumn-clump', 'shrub'], { closeBark: true }),
	]);
	const terrain = createTerrain(ctx, {
		size: 320,
		height: ground,
		resolution: 384,
		splat: layers,
		splatResolution: 1024,
		maps: groundMaps(scans),
		layers: [...GROUND_LAYERS],
		variation: { scale: 9, brightness: 0.25 },
		maxLevel: 5,
		camera,
	});
	// The camera looks in from +x and +z, so that side stays open.
	const open = (x: number, z: number) => smoothstep(x * 0.6 + z * 0.8, 1.5, 4.5);
	const wood = { from: [-60, -60], to: [60, 60], ground } as const;
	const trees = scatter({
		...wood,
		seed: 12,
		tries: 1500,
		chance: (x, z) => 0.6 * smoothstep(Math.hypot(x, z), 6, 7.5) * (1 - open(x, z)),
		size: [0.75, 1.25],
		sink: 0.1,
		room: 3.6,
	});
	const near: Stand[] = [
		{ x: -3.6, y: -0.1, z: -3.6, yaw: 0.4, size: 0.72 },
		{ x: -4.7, y: -0.1, z: -2.6, yaw: 2.6, size: 0.86 },
		{ x: 1.9, y: -0.1, z: -5.6, yaw: 4.4, size: 0.95 },
	];
	const birches = [...near, ...trees.filter(({ shape }) => shape % 5 > 0)];
	const beeches = trees.filter(({ shape }) => shape % 5 === 0);
	const turned = ({ yaw }: Stand) => AUTUMN[Math.floor(yaw * 7) % 4] ?? AUTUMN[0];
	const dark = ({ yaw }: Stand) =>
		yaw > 3 ? ([1.9, 0.6, 0.35] as const) : ([2.4, 0.95, 0.4] as const);
	for (const [name, stands, tint] of [
		['birch', birches, turned],
		['beech', beeches, dark],
	] as const) {
		const [bark, leaves] = flora.parts(name);
		if (!bark || !leaves) throw new Error(`The ${name} needs its wood and its leaves`);
		standPart(ctx, bark.part, stands, bark.material, true, true);
		standPart(ctx, leaves.part, stands, leaves.material, true, tint);
	}

	const floor = { from: [-22, -22], to: [22, 14], ground } as const;
	const away = (x: number, z: number, from: number) =>
		smoothstep(Math.hypot(x, z), from, from + 1.2) * (1 - 0.8 * open(x, z));
	flora.stand(
		'fern',
		scatter({
			...floor,
			seed: 4,
			tries: 1500,
			chance: (x, z) =>
				0.55 * away(x, z, 3.2) * smoothstep(noise.fbm2(x * 0.2, z * 0.2, 3), -0.1, 0.1),
			size: [0.35, 0.8],
			room: 0.7,
		}),
		{ tint: ({ yaw }) => (yaw > 2.4 ? [3.2, 0.95, 0.5] : [1.5, 0.95, 0.6]), reach: 40 },
	);
	flora.stand(
		'autumn-clump',
		scatter({
			...floor,
			seed: 9,
			tries: 170,
			chance: (x, z) => 0.5 * away(x, z, 4),
			size: [0.5, 1.1],
			sink: 0.05,
			room: 2,
		}),
	);
	flora.stand(
		'shrub',
		scatter({
			...floor,
			seed: 14,
			tries: 220,
			chance: (x, z) => 0.45 * away(x, z, 6),
			size: [0.7, 1.4],
			sink: 0.16,
			room: 2,
		}),
		{ tint: () => [2.2, 0.8, 0.5] },
	);

	// The fire's ring of stones, its burning logs, and two trunks to sit on.
	const stone = mossyStone(ctx, scans, { color: [0.13, 0.12, 0.11] });
	const ring = Array.from({ length: 12 }, (_, k) => {
		const a = (k / 12) * Math.PI * 2;
		const size = 0.17 + ((k * 7) % 5) * 0.014;
		return { x: Math.cos(a) * 0.86, y: 0.03, z: Math.sin(a) * 0.86, yaw: k * 2.1, size, shape: k };
	});
	const strewn = scatter({
		...floor,
		seed: 7,
		tries: 160,
		chance: (x, z) => 0.4 * away(x, z, 2.6),
		size: [0.12, 0.55],
		sink: 0.3,
		room: 1.6,
	});
	standRocks(
		ctx,
		mossyStone(ctx, scans, { top: { scan: 'moss', color: [0, 0, 0], amount: 0 } }),
		ring,
	);
	standRocks(ctx, stone, strewn);
	const bark = mossyStone(ctx, scans, {
		color: [0.085, 0.062, 0.045],
		relief: 1.2,
		hue: 0.2,
		tile: 1.1,
		top: { scan: 'moss', color: [0.06, 0.09, 0.018], amount: 0.6 },
	});
	const charred = mossyStone(ctx, scans, {
		color: [0.022, 0.017, 0.014],
		tile: 0.7,
		relief: 1.6,
		top: { scan: 'moss', color: [0, 0, 0], amount: 0 },
	});
	standWood(ctx, 'logs', bark, [
		{ x: -2.1, y: 0.14, z: 0.9, yaw: 1.05, size: 3.1 },
		{ x: 0.7, y: 0.13, z: -2.3, yaw: 0.2, size: 2.8 },
	]);
	standWood(
		ctx,
		'logs',
		charred,
		[0.4, 1.7, 2.9, 4.1, 5.3].map((yaw) => ({
			x: -Math.cos(yaw) * 0.3,
			y: 0.24,
			z: Math.sin(yaw) * 0.3,
			yaw,
			size: 1,
			lean: 0.5,
		})),
	);
	standWood(
		ctx,
		'roots',
		bark,
		near.map((stand) => ({ ...stand, y: 0.02, size: stand.size * 0.6 })),
	);
	return {
		crowns: birches
			.filter(({ x, z }) => Math.hypot(x, z) < 15)
			.map(({ x, y, z, size }) => [x, y + CROWN * size, z]),
		ready: terrain.ready,
		update(eye) {
			terrain.update(eye);
			wind.update();
			sway.update();
		},
	};
}
