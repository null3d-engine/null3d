// A forest of umbrella pines, holm oaks and cypresses over wooded hills, which the levels of detail
// demo and the impostors demo share. Each tree is a model with levels of detail near the camera, and
// one card from the model's own baked pictures far away. A sandy track runs in a ring through the
// wood, wide enough for a camera to fly along it between the crowns.
import {
	type InstanceBatch,
	type Mesh,
	math,
	type PerspectiveCamera,
	type SketchContext,
	type Vec3Like,
} from '@null3d/engine';
import { createImpostors, handOverToCards, type ImpostorBatch } from '@null3d/impostors';
import { createTerrain } from '@null3d/terrain';
import { createWind } from '@null3d/wind';
import { loadPlantCard } from '../showcase/island/models';
import { placed, type Stand } from './blender-models';
import { loadFlora } from './flora';
import { Noise } from './procedural';
import { loadGardenScans, type Scans } from './scans';
import { createSway } from './sway';
import { GROUND_LAYERS, groundMaps, mossyStone, scatter, standRocks } from './wild';

const { smoothstep } = math;
const noise = new Noise(23);
/** The radius of the ring that the track follows, and of the wood, in meters. */
export const TRACK = 120;
export const WOOD = 700;
/** The side of the land, in meters. */
const SIDE = 2800;

/** The hills: gentle under the track, and rising to wooded ridges around it. */
export function hills(x: number, z: number): number {
	const far = Math.hypot(x, z);
	const rise = smoothstep(far, 170, 900);
	return (
		16 * noise.fbm2(x * 0.0075, z * 0.0075, 4) * smoothstep(Math.abs(far - TRACK), 4, 60) +
		rise * (95 + 190 * noise.fbm2(x * 0.0024 + 7, z * 0.0024, 4)) +
		1.2 * noise.fbm2(x * 0.05, z * 0.05, 3) * smoothstep(Math.abs(far - TRACK), 2, 9)
	);
}

/** The track wanders a little about its ring. */
const offTrack = (x: number, z: number): number =>
	Math.abs(Math.hypot(x, z) - TRACK - 3 * Math.sin(Math.atan2(z, x) * 7));

/** The camera's flight along the track, which dips between the trunks and climbs over the crowns. */
export function flight(
	time: number,
	eye: Float32Array | number[],
	look: Float32Array | number[],
): void {
	const at = (angle: number, height: number, out: Float32Array | number[]) => {
		const reach = TRACK + 3 * Math.sin(angle * 7);
		const [x, z] = [Math.cos(angle) * reach, Math.sin(angle) * reach];
		out[0] = x;
		out[1] = hills(x, z) + height;
		out[2] = z;
	};
	const angle = 4.05 + time * 0.028;
	const climb = 0.5 - 0.5 * Math.cos(time * 0.16);
	at(angle, 2.2 + 21 * climb * climb, eye);
	at(angle + 0.42, 4 + 10 * climb, look);
	// The view swings a little out of the ring, to the ridges.
	look[0] = (look[0] as number) * 1.16;
	look[2] = (look[2] as number) * 1.16;
}

/** How steep the hills are, as rise over run, read from a grid of their heights. */
function steepness(): (x: number, z: number) => number {
	const [cells, step] = [600, SIDE / 600];
	const heights = new Float32Array((cells + 1) ** 2);
	for (let k = 0; k < heights.length; k++)
		heights[k] = hills(
			(k % (cells + 1)) * step - SIDE / 2,
			Math.floor(k / (cells + 1)) * step - SIDE / 2,
		);
	return (x, z) => {
		const [u, v] = [(x + SIDE / 2) / step, (z + SIDE / 2) / step];
		const [i, j] = [
			math.clamp(Math.floor(u), 0, cells - 1),
			math.clamp(Math.floor(v), 0, cells - 1),
		];
		const at = (di: number, dj: number) => heights[(j + dj) * (cells + 1) + i + di] as number;
		const [a, b, c, d] = [at(0, 0), at(1, 0), at(0, 1), at(1, 1)];
		return Math.hypot(math.lerp(b - a, d - c, v - j), math.lerp(c - a, d - b, u - i)) / step;
	};
}

/** The leaf litter and needles, the moss, the stone and the sandy track at a place. */
function layers(x: number, z: number, slope: number, out: number[]): void {
	const patch = noise.fbm2(x * 0.09, z * 0.09, 4);
	const track = 1 - smoothstep(offTrack(x, z) + 1.4 * patch, 1, 2.1);
	const stone = smoothstep(slope + 0.7 * patch, 0.7, 0.95) * (1 - track);
	// Far off, where the trees thin out, the green of the moss stands for their crowns.
	const green = Math.max(smoothstep(patch, 0.06, 0.24), smoothstep(Math.hypot(x, z), 380, 620));
	const moss = green * (1 - track) * (1 - stone);
	out[0] = moss;
	out[1] = Math.max(1 - moss - stone - track, 0);
	out[2] = stone;
	out[3] = track;
}

/** The kinds of tree, and how much of the wood each one is. */
const KINDS = [
	{ name: 'stone-pine', share: 0.55, size: [0.95, 1.35] },
	{ name: 'holm-oak', share: 0.88, size: [0.85, 1.4] },
	{ name: 'cypress', share: 1, size: [0.8, 1.25] },
] as const;

/** A kind of tree in the forest. */
export type TreeKind = (typeof KINDS)[number]['name'];

/** The forest in a demo's frame. */
export interface Pinewood {
	/** Where the trees stand. */
	readonly trees: readonly Readonly<{ x: number; z: number }>[];
	/** The trees in all, and how far the full models draw before the cards take over, in meters. */
	readonly count: number;
	readonly switchDistance: number;
	readonly scans: Scans;
	/** The full models of the trees, and their far cards. */
	readonly meshes: readonly InstanceBatch[];
	readonly cards: readonly ImpostorBatch[];
	/** Resolves once the ground of the first view is in. Call `update` before you wait for it. */
	readonly ready: Promise<void>;
	/** Stands one more tree of a kind as meshes of its own, at a place and a size. */
	standAlone(name: TreeKind, at: readonly [number, number, number], size: number): Mesh[];
	/** Draws the far trees as cards, or as their full models at every distance. */
	setCards(on: boolean): void;
	update(eye: Vec3Like): void;
}

/**
 * Plants the forest. `tries` sets how thick it stands, `switchDistance` where the cards start, and
 * `clearing` a round place that no tree takes, as its x, its z and its radius.
 */
export async function createPinewood(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	{
		tries = 60_000,
		switchDistance = 190,
		clearing: [cx, cz, bare] = [0, 0, 0],
	}: {
		tries?: number;
		switchDistance?: number;
		clearing?: readonly [number, number, number];
	} = {},
): Promise<Pinewood> {
	const wind = createWind(ctx, { camera, box: 160, air: { speed: 2.2, heading: 0.6 } });
	const sway = createSway(ctx, { wind, swayDistance: 80 });
	const [scans, flora, ...pictures] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['stone-pine', 'holm-oak', 'cypress', 'fern', 'shrub', 'juniper'], {
			closeBark: true,
		}),
		...KINDS.map(({ name }) => loadPlantCard(ctx, 'trees', name)),
	]);
	const steep = steepness();
	const terrain = createTerrain(ctx, {
		size: SIDE,
		height: hills,
		resolution: 1024,
		splat: (x, z, out) => layers(x, z, steep(x, z), out),
		splatResolution: 1024,
		maps: groundMaps(scans),
		layers: [...GROUND_LAYERS],
		variation: { scale: 40, brightness: 0.25 },
		steepFaces: true,
		maxLevel: 7,
		camera,
	});

	const land = { from: [-WOOD, -WOOD], to: [WOOD, WOOD], ground: hills } as const;
	const trees = scatter({
		...land,
		seed: 41,
		tries,
		chance: (x, z) =>
			Math.hypot(x, z) < WOOD && Math.hypot(x - cx, z - cz) >= bare
				? smoothstep(offTrack(x, z), 5.5, 7.5) *
					(0.45 + 0.55 * smoothstep(noise.fbm2(x * 0.012, z * 0.012, 3), -0.2, 0.02))
				: 0,
		size: [0, 1],
		room: 5.4,
	});
	const meshes: InstanceBatch[] = [];
	const cards: ImpostorBatch[] = [];
	KINDS.forEach(({ name, share, size }, k) => {
		const from = KINDS[k - 1]?.share ?? 0;
		const stands: Stand[] = trees
			.filter(({ shape }) => shape / 64 >= from && shape / 64 < share)
			.map((tree) => ({
				...tree,
				y: tree.y - 0.15,
				lean: 0,
				size: math.lerp(size[0], size[1], tree.size),
			}));
		const picture = pictures[k];
		if (!picture) throw new Error(`The sample content has no far cards of the ${name}`);
		const far = createImpostors(ctx, {
			...picture,
			positions: stands.flatMap(({ x, y, z }) => [x, y, z]),
			turn: stands.map(({ yaw }) => yaw),
			roughness: 1,
			receiveShadows: true,
		});
		stands.forEach((stand, row) => {
			far.batch.scales.set(
				[picture.size[0] * stand.size, picture.size[1] * stand.size, 1],
				row * 3,
			);
		});
		far.markDirty();
		for (const mesh of flora.stand(name, stands)) {
			handOverToCards(mesh, far.batch, switchDistance);
			meshes.push(mesh);
		}
		cards.push(far);
	});

	// The forest's floor near the track: ferns in the shade, low juniper and shrubs, and boulders.
	const by = (x: number, z: number, from: number, to: number) =>
		smoothstep(offTrack(x, z), from, from + 1) * (1 - smoothstep(offTrack(x, z), to, to * 1.4));
	const near = { from: [-190, -190], to: [190, 190], ground: hills } as const;
	const thick = (x: number, z: number) =>
		smoothstep(noise.fbm2(x * 0.07, z * 0.07 + 5, 3), -0.08, 0.1);
	flora.stand(
		'fern',
		scatter({
			...near,
			seed: 2,
			tries: 52_000,
			chance: (x, z) => 0.8 * by(x, z, 1.7, 26) * thick(x, z),
			size: [0.6, 1.2],
			room: 0.9,
		}),
		{ reach: 75 },
	);
	flora.stand(
		'shrub',
		scatter({
			...near,
			seed: 3,
			tries: 14_000,
			chance: (x, z) => 0.4 * by(x, z, 2.6, 40) * (1 - 0.6 * thick(x, z)),
			size: [0.7, 1.6],
			sink: 0.16,
			room: 2,
		}),
		{ reach: 140 },
	);
	flora.stand(
		'juniper',
		scatter({
			...near,
			seed: 4,
			tries: 7000,
			chance: (x, z) => 0.35 * by(x, z, 3, 40),
			size: [0.4, 0.8],
			room: 2.6,
		}),
		{ reach: 120 },
	);
	standRocks(
		ctx,
		mossyStone(ctx, scans),
		scatter({
			...near,
			seed: 6,
			tries: 9000,
			chance: (x, z) => 0.16 * by(x, z, 1.2, 40),
			size: [0.15, 1.1],
			sink: 0.3,
			room: 1.6,
			lean: 0.4,
		}),
		{ reach: 160 },
	);
	return {
		trees,
		count: trees.length,
		switchDistance,
		scans,
		meshes,
		cards,
		ready: terrain.ready,
		standAlone(name, at, size) {
			return flora.parts(name).map(({ part, material }) => {
				const place = placed(part, at, 0.4, size);
				return ctx.scene.createMesh({
					mesh: part.mesh,
					material,
					...place,
					castShadows: true,
					receiveShadows: true,
				});
			});
		},
		setCards(on) {
			cards.forEach(({ batch }, k) => {
				batch.setActiveCount(on ? batch.positions.length / 3 : 0);
				for (const mesh of [meshes[2 * k], meshes[2 * k + 1]]) {
					if (!mesh) continue;
					if (on) handOverToCards(mesh, batch, switchDistance);
					else mesh.setDrawRange(0, Number.POSITIVE_INFINITY);
				}
			});
		},
		update(eye) {
			terrain.update(eye);
			wind.update();
			sway.update();
		},
	};
}
