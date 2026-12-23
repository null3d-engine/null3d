// The creek's stones: mossy rocks along the water's edge, in the stream and on the banks, and pebbles
// on the bed. Each kind of rock is an instance batch whose rows cast and receive the sun's shadows.
// The broken rock is noise-shaped spheres with a texture made in code, and moss on the parts that
// face up; the bank row copies the garden's boulder models. The pebbles are small and lie under the
// water, so they cast none.
import {
	type MeshArrays,
	math,
	type QualityPreset,
	quat,
	type SketchContext,
} from '@null3d/engine';
import { type Part, placedTurned } from '../../lib/blender-models';
import { Noise, random, rock, within } from '../../lib/procedural';
import {
	bearingOf,
	fromStream,
	groundHeight,
	LIPS,
	POOL,
	rimRadius,
	streamCurrent,
	streamHalf,
	streamZ,
	UNREFLECTED_LAYER,
	WATER,
} from './land';
import { boulderRock, mossyRock, type Scans } from './surfaces';

/** A stone where it breaks the water: its middle and its radius at the water's height. */
export interface Obstacle {
	x: number;
	z: number;
	r: number;
	/** How thick its foam is, from 0 to 1. */
	strength: number;
}

/** Pebbles at each preset, over all their batches. */
const PEBBLES: Record<QualityPreset, number> = { low: 1200, medium: 3000, high: 4800, ultra: 6000 };
/** Rocks nearer the stream's middle than this many half widths are wet. */
const WET = 1.25;
/** Rocks nearer the stream's middle than this many half widths stand in the current and foam it. */
const IN_STREAM = 1.0;
/** How far under the surface a stone's top may lie and still break the water white, in meters. */
const SHALLOW = 0.32;
/**
 * The foam's trail behind a stone in the current: its links, the meters between them, its width, and
 * how thick the foam is near the stone and at the trail's end, where it breaks up into clear water.
 */
const TRAIL = { links: 18, step: 0.4, width: 2.6, near: 0.82, far: 0.3 } as const;
/**
 * The share of a mark's radius that each arm's foam takes, by the stone's x against the pool's: the
 * creek breaks white along most of its length, a little thinner on the east arm, which the opening
 * view looks down on.
 */
export const FOAM_ARM = { east: 0.95, west: 1.25 } as const;
/** The share that a foam mark takes on its arm: west before the pool, east past it. */
export const foamArmFactor = (x: number) => (x < POOL.x ? FOAM_ARM.west : FOAM_ARM.east);
/**
 * How each wake strays from the current: its slant from it at the stone and its bend at each link,
 * in radians at the most; its least length as a share of the longest; the current under which a
 * stone leaves none, and the current at which its wake reaches full length, in meters a second; the
 * share of a full wake that a riffle's stone leaves, since riffle stones stand close together and
 * their full wakes would join into one white sheet; and the share that a lone stone in the current
 * leaves, so each arm's foam lies in streaks with clear water between, as the concept's.
 */
const WAKE = {
	slant: 0.35,
	bend: 0.06,
	shortest: 0.45,
	still: 0.015,
	full: 0.25,
	riffle: 0.75,
	current: 0.85,
} as const;
/** The shapes of rock, each one batch. */
const ROCK_SHAPES = 4;

const { smoothstep } = math;

/** The linear colors of a mossy stone: its bare stone, and the moss that caps it. */
export interface MossTones {
	readonly stone: readonly [number, number, number];
	readonly moss: readonly [number, number, number];
}

/** Linear colors of the stones: dark, wet volcanic rock, and the yellow-olive moss that caps them. */
const STONE_TONES: MossTones = { stone: [0.09, 0.084, 0.074], moss: [0.09, 0.1, 0.022] };
/**
 * The linear color of moss on a mesh that wears the rock texture, which darkens and warms it: it
 * stands lighter and greener than it draws, so it draws as light as the ground's moss.
 */
export const TEXTURED_MOSS = [0.135, 0.125, 0.04] as const;

/**
 * Gives a rock's vertices colors: flecked stone, and moss where the rock faces up, in the creek's
 * stone tones unless others are given.
 */
export function mossy(
	arrays: MeshArrays,
	seed: number,
	cover: number,
	{ stone, moss: mossTone }: MossTones = STONE_TONES,
): MeshArrays {
	const positions = arrays.positions as Float32Array;
	const colors = new Float32Array(positions.length);
	const local = new Noise(seed);
	for (let v = 0; v < positions.length / 3; v++) {
		const [x, y, z] = [
			positions[v * 3] as number,
			positions[v * 3 + 1] as number,
			positions[v * 3 + 2] as number,
		];
		const up = y / Math.hypot(x, y, z);
		const moss = smoothstep(
			up + 0.35 * local.value3(x * 4, y * 4, z * 4),
			0.75 - cover,
			1.15 - cover,
		);
		const shade = 0.75 + 0.25 * local.value3(x * 9, y * 9, z * 9);
		// Warm grey-brown stone, with yellow-olive moss where it faces up.
		for (let c = 0; c < 3; c++)
			colors[v * 3 + c] =
				shade * ((stone[c] as number) + ((mossTone[c] as number) - (stone[c] as number)) * moss);
	}
	return { ...arrays, colors };
}

/** A turn about y by an angle, as the four numbers of a quaternion. */
const yaw = (angle: number) => quat.fromEuler(quat.create(), 0, angle, 0);

/** How far from each lip the rocks stop, in meters, so the lips stay clear for the falls. */
const LIP_CLEAR = 1.2;
/** How far a rock's foot reaches about its middle, as a share of its size. */
export const ROCK_REACH = 1.6;
/** The stones in the current. */
const IN_CURRENT = 56;
/** The stretch of the creek where the route's dip glides under the water, along its north half. */
const DIP_REACH = [2.5, 19] as const;
/**
 * The bank stones' smallest and largest size, and how close they stand, as a share of their size,
 * so each overlaps the last; how far each sinks into the bank, as a share of its size, from least
 * to most, so their tops stand uneven; how far each tips, in radians at the most; the half width
 * of each finished rock model at its own size, largest boulder first, which sets its scale; and
 * the shares of the row that the largest and the middle boulder take, the rest being bank stones; and
 * the size of the near bank's row beside the far one's.
 */
const BANK = {
	size: [0.32, 0.95],
	spacing: 1.3,
	sink: [0.12, 0.4],
	tilt: 0.35,
	modelHalf: [2.7, 1.8, 0.9],
	mix: [0.08, 0.2],
	near: 0.65,
} as const;
/**
 * The riffles, where rocks stand across the current and break it into foam: the x of each, how far
 * along the creek its rocks spread, how many stand in it, and the share of the creek's width they
 * span, from one side to the other (-1 to 1). Four lie on the west arm, sparse enough that its
 * wakes break up with clear water between them; and one just past each end of the pool, where its
 * water runs out into an arm shallow enough to break white, so the pool itself lies calm. The three
 * on the east arm keep to its near side, since the camera's dip runs along the far one.
 */
const RIFFLES: readonly (readonly [number, number, number, number, number])[] = [
	[-14, 1.2, 5, -0.8, 0.8],
	[-11.5, 1.8, 7, -0.8, 0.8],
	[-8.8, 1.2, 6, -0.8, 0.8],
	[-6.5, 1.4, 6, -0.8, 0.8],
	[-5.6, 0.7, 6, -0.7, 0.7],
	[1.8, 0.7, 6, -0.7, 0.7],
	[4.4, 1, 4, 0.35, 0.85],
	[7, 1.4, 6, 0.05, 0.85],
	[9.1, 1, 5, 0.05, 0.85],
	[11, 1.2, 6, 0.05, 0.85],
	[12.9, 1, 5, 0.05, 0.85],
	[14.8, 1.2, 6, 0.05, 0.85],
];

/** True for a point that lies inside the rim by at least `margin` meters. */
export const insideRim = (x: number, z: number, margin: number) =>
	Math.hypot(x, z) < rimRadius(bearingOf(x, z)) - margin;

/** What a stone is: one of the rounded row along a bank, or a broken one in or by the current. */
export type StoneKind = 'bank' | 'broken';

/** One stone: its place, its size and its kind. */
export interface StonePlace {
	x: number;
	z: number;
	size: number;
	kind: StoneKind;
	/** The share of a full wake's length and width that the stone leaves in the current. */
	wake: number;
}

/**
 * Where rocks stand: a continuous row of rounded stones along each bank, touching each other; broken
 * stones in the current and across the riffles; and at each lip, rock shoulders either
 * side of the narrowed creek, with stones in it where the water piles up white before it drops.
 * Every rock stands wholly inside the rim.
 */
export function rockPlaces(): StonePlace[] {
	const next = random(41);
	const places: StonePlace[] = [];
	const add = (x: number, across: number, size: number, kind: StoneKind, wake = 1) => {
		const z = streamZ(x) + across * streamHalf(x);
		if (insideRim(x, z, size * ROCK_REACH + 0.2)) places.push({ x, z, size, kind, wake });
	};
	const from = LIPS.west + LIP_CLEAR;
	const to = LIPS.east - LIP_CLEAR;
	// The rows along both banks, at the water's edge, each stone beside the last.
	for (const side of [-1, 1]) {
		let x = from + next() * 0.3;
		while (x < to) {
			const size = BANK.size[0] + (BANK.size[1] - BANK.size[0]) * next();
			// The near row is lower, so the opening view sees the water over it.
			const low = side > 0 ? BANK.near : 1;
			add(x, side * (1.06 + 0.12 * (next() - 0.5)), size * low, 'bank');
			x += size * BANK.spacing;
		}
	}
	for (let k = 0; k < IN_CURRENT; k++) {
		const x = from + (to - from) * next();
		// Where the camera's dip glides along the creek's north half, the stones keep to the south.
		const across =
			x > DIP_REACH[0] && x < DIP_REACH[1] ? 0.35 + 0.25 * next() : (next() * 2 - 1) * 0.5;
		add(x, across, 0.5 + 0.3 * next(), 'broken', WAKE.current);
	}
	for (const [middle, spread, count, near, far] of RIFFLES)
		for (let k = 0; k < count; k++) {
			const x = middle + (next() * 2 - 1) * spread;
			const across = near + ((k + 0.5) / count) * (far - near) + (next() - 0.5) * 0.15;
			add(x, across, 0.48 + 0.34 * next(), 'broken', WAKE.riffle);
		}
	// The lips: broken shoulders either side, and stones in the narrowed creek before the edge. Each
	// stands back from the lip by its own foot's reach, so it stays wholly on the cliff.
	for (const lip of [LIPS.west, LIPS.east]) {
		const inward = -Math.sign(lip);
		const atLip = (back: number, across: number, size: number) =>
			add(lip + inward * (size * ROCK_REACH + 0.08 + back), across, size, 'broken');
		for (const side of [-1, 1]) {
			atLip(0.3 * next(), side * (1.0 + 0.1 * next()), 0.6 + 0.2 * next());
			atLip(1.0 + 0.5 * next(), side * (1.0 + 0.1 * next()), 0.45 + 0.15 * next());
		}
		for (const across of [-0.45, 0.1, 0.55])
			atLip(1.0 * next(), across + (next() - 0.5) * 0.15, 0.4 + 0.15 * next());
	}
	return places;
}

/** The pebbles on the bed and the shore: each one's place, size and turn, all inside the rim. */
export function pebblePlaces(
	count: number,
): { x: number; z: number; size: number; turn: number }[] {
	const next = random(47);
	const places: { x: number; z: number; size: number; turn: number }[] = [];
	while (places.length < count) {
		const x = LIPS.west + 1 + (LIPS.east - LIPS.west - 2) * next();
		const z = streamZ(x) + (next() * 2 - 1) * 1.3 * streamHalf(x);
		const size = 0.04 + 0.11 * next() ** 2;
		const turn = next() * Math.PI * 2;
		if (fromStream(x, z) <= 1.25 && insideRim(x, z, size + 0.1)) places.push({ x, z, size, turn });
	}
	return places;
}

/**
 * The rapids: the white streaks that the current draws along the creek between its stones. How far
 * apart they start along the creek and how far from the pool, in meters; the shares of the half width
 * that they keep within; the links of a streak and the meters between them; the radius of its foam,
 * from least to most, in meters; and how thick the foam is at its start and its end.
 */
const RAPIDS = {
	spacing: 0.2,
	pool: 1.6,
	across: 0.86,
	links: [4, 13],
	step: 0.3,
	radius: [0.03, 0.12],
	near: 0.95,
	far: 0.35,
} as const;

/** The marks of the rapids' foam, which gather in bands across the creek with clear water between. */
export function rapids(): Obstacle[] {
	const next = random(67);
	const marks: Obstacle[] = [];
	const bands = new Noise(71);
	for (let x = LIPS.west + 0.6; x < LIPS.east - 0.6; x += RAPIDS.spacing) {
		const away = Math.abs(x - POOL.x);
		const across = (next() * 2 - 1) * RAPIDS.across;
		const links = Math.round(math.lerp(RAPIDS.links[0], RAPIDS.links[1], next()));
		const radius = math.lerp(RAPIDS.radius[0], RAPIDS.radius[1], next() ** 1.5);
		const drift = (next() - 0.5) * 0.03;
		if (away < RAPIDS.pool || bands.value2(x * 0.55, across * 1.1) < -0.25) continue;
		const down = Math.sign(x - POOL.x);
		for (let k = 0; k < links; k++) {
			const t = k / (links - 1);
			const px = x + down * k * RAPIDS.step;
			if (px < LIPS.west || px > LIPS.east) break;
			const share = across + drift * k + 0.05 * bands.value2(px * 1.7, across * 5);
			marks.push({
				x: px,
				z: streamZ(px) + share * streamHalf(px),
				// A streak swells and then thins away.
				r: radius * (0.35 + Math.sin(Math.PI * Math.min(1, t * 1.1 + 0.05))),
				strength: math.lerp(RAPIDS.near, RAPIDS.far, t),
			});
		}
	}
	return marks;
}

/**
 * A test of whether a stone covers a point of the ground, where nothing grows.
 *
 * @param places The rocks' places, which `rockPlaces` gives.
 */
export function stoneFootprints(places = rockPlaces()): (x: number, z: number) => boolean {
	return within(places.map(({ x, z, size }) => ({ x, z, r: size * 1.1 })));
}

/** The three boulder models that the bank row copies, largest first; the third is the bank stone. */
export type BankModels = readonly [Part, Part, Part];

/**
 * The stones and the pebbles, and a test of whether anything may stand at a point. The broken rock
 * and the pebbles are made in code; the bank row copies the finished boulder models. A live page may
 * hand the models over still loading: the row then stands once they land, in the same places, and
 * the foam, which only the broken rock in the current leaves, is complete at once.
 */
export function createStones(
	ctx: SketchContext,
	detail: number,
	scans: Scans,
	bankModels: BankModels | Promise<BankModels>,
): {
	clear(x: number, z: number): boolean;
	fit(preset: QualityPreset): void;
	obstacles: Obstacle[];
} {
	const { scene, geometry, materials } = ctx;
	const dry = mossyRock(materials, scans, { rockTile: 1.1 });
	// Stones in the stream and at its edge are wet: darker, and with a sheen.
	const wet = mossyRock(materials, scans, { rockTile: 1.1, wet: 0.7 });
	const next = random(43);
	const places = rockPlaces();
	const obstacles: Obstacle[] = rapids();
	// The broken rock takes the second half of the shapes' seeds; the bank row's places take the
	// boulder models below.
	for (let shape = ROCK_SHAPES / 2; shape < ROCK_SHAPES; shape++) {
		const squash = [1, 0.55 + 0.25 * next(), 0.8 + 0.3 * next()] as const;
		const arrays = rock(300 + shape, detail, squash, 0.12);
		const mesh = geometry.fromArrays(mossy(arrays, 50 + shape, 0.3));
		const mine = places
			.filter(
				(place, k) =>
					place.kind === 'broken' && k % (ROCK_SHAPES / 2) === shape % (ROCK_SHAPES / 2),
			)
			.map((place) => ({ ...place, yaw: next() * Math.PI * 2 }));
		for (const wetness of [true, false]) {
			const group = mine.filter(({ x, z }) => fromStream(x, z) < WET === wetness);
			if (group.length === 0) continue;
			const batch = scene.createInstances(mesh, group.length, {
				material: wetness ? wet : dry,
				castShadows: true,
				receiveShadows: true,
			});
			group.forEach(({ x, z, size, wake, yaw: turn }, row) => {
				// A stone in the current sits up on the bed; one on the bank sinks into the ground.
				const inStream = fromStream(x, z) < IN_STREAM;
				const y = groundHeight(x, z) - size * (inStream ? 0.05 : 0.2);
				batch.positions.set([x, y, z], row * 3);
				batch.rotations.set(yaw(turn), row * 4);
				batch.scales.set([size, size, size], row * 3);
				// Where a stone in the stream meets the water's plane, or lies just under it, the water
				// breaks white around it and in a trail behind it. The stones that line the banks leave the
				// calm edges clear.
				const top = y + size * squash[1];
				const below = (WATER - y) / (size * squash[1]);
				if (inStream && top > WATER - SHALLOW) {
					const r =
						Math.abs(below) < 0.9
							? size * Math.sqrt(1 - below * below)
							: size * 0.75 * (1 - Math.max(0, WATER - top) / SHALLOW);
					// The foam trails behind the stone, whichever way the current runs: a wake that starts
					// narrow at its downstream side, widens away from it and then fades, so none rings it.
					// Each wake leaves at its own slant and bends as it goes, so wakes cross and break
					// rather than run side by side; a stone in still water leaves none.
					const [vx, vz] = streamCurrent(x, z);
					const speed = Math.hypot(vx, vz);
					if (speed > WAKE.still) {
						const slant = (next() * 2 - 1) * WAKE.slant;
						const bend = (next() * 2 - 1) * WAKE.bend;
						// A slow current carries a short wake, a quick one a long wake.
						const reach = Math.min(1, speed / WAKE.full);
						const links = Math.max(
							2,
							Math.round(
								TRAIL.links * reach * wake * (WAKE.shortest + (1 - WAKE.shortest) * next()),
							),
						);
						let [px, pz] = [x, z];
						let angle = Math.atan2(vz, vx) + slant;
						for (let k = 0; k <= links; k++) {
							const step = k === 0 ? r + 0.2 : TRAIL.step;
							px += Math.cos(angle) * step;
							pz += Math.sin(angle) * step;
							angle += bend;
							const spread = Math.min(1, 0.4 + 0.15 * k) * (1 - k / (links + 1));
							obstacles.push({
								x: px,
								z: pz,
								r: r * TRAIL.width * wake * spread * foamArmFactor(x),
								strength: TRAIL.near + (TRAIL.far - TRAIL.near) * (k / links),
							});
						}
					}
				}
			});
			batch.markDirty();
		}
	}

	// The bank row from the finished rock models: mostly the bank stone, with now and then a small copy
	// of a larger boulder, so the row is no string of like beads. Each copy is as wide as the stone it
	// stands for, tipped a little and sunk unevenly into the bank. It wears the scanned
	// rock and moss of the stream's stones, so both read as one stone. The row takes its draws after the
	// rock's from the one seeded sequence, so it stands in the same places whenever the models land.
	const standBank = (models: BankModels): void => {
		const bank = places
			.filter((place) => place.kind === 'bank')
			.map((place) => {
				const pick = next();
				return { ...place, model: pick < BANK.mix[0] ? 0 : pick < BANK.mix[1] ? 1 : 2 };
			});
		const coarse = boulderRock(materials, scans);
		for (const model of [0, 1, 2] as const) {
			const part = models[model];
			const mine = bank.filter((place) => place.model === model);
			if (mine.length === 0) continue;
			const batch = scene.createInstances(part.mesh, mine.length, {
				material: coarse,
				castShadows: true,
				receiveShadows: true,
			});
			mine.forEach(({ x, z, size }, row) => {
				const turn = quat.fromEuler(
					quat.create(),
					(next() * 2 - 1) * BANK.tilt,
					next() * Math.PI * 2,
					(next() * 2 - 1) * BANK.tilt,
					'YXZ',
				);
				const sink = BANK.sink[0] + (BANK.sink[1] - BANK.sink[0]) * next();
				const at = [x, groundHeight(x, z) - size * sink, z] as const;
				const { position, rotation, scale } = placedTurned(
					part,
					at,
					turn,
					size / (BANK.modelHalf[model] as number),
				);
				batch.positions.set(position, row * 3);
				batch.rotations.set(rotation, row * 4);
				batch.scales.set(scale, row * 3);
			});
			batch.markDirty();
		}
	};
	// A failed load is the caller's to report, through the same models it handed over.
	if ('then' in bankModels) void bankModels.then(standBank, () => {});
	else standBank(bankModels);

	// Pebbles on the bed and the shore: two shapes in three colors, each pair one batch.
	const tints = ['#6e6455', '#7a6a52', '#5c564c'];
	const pebbleShapes = [0, 1].map((s) => geometry.fromArrays(rock(500 + s, 1, [1, 0.5, 0.8])));
	const capacity = Math.ceil(PEBBLES.ultra / 6);
	const pebbles = pebblePlaces(capacity * 6);
	const pebbleBatches = pebbleShapes.flatMap((mesh, shape) =>
		tints.map((tone, tint) => {
			const batch = scene.createInstances(mesh, capacity, {
				// The bare scanned rock, in warm tones, a little darkened by the water at the shore.
				material: mossyRock(materials, scans, { rockTile: 0.5, tone, growth: 0, wet: 0.2 }),
				receiveShadows: true,
				layers: UNREFLECTED_LAYER,
			});
			const first = (shape * tints.length + tint) * capacity;
			pebbles.slice(first, first + capacity).forEach(({ x, z, size, turn }, row) => {
				batch.positions.set([x, groundHeight(x, z) - size * 0.15, z], row * 3);
				batch.rotations.set(yaw(turn), row * 4);
				batch.scales.set([size, size, size], row * 3);
			});
			batch.markDirty();
			return batch;
		}),
	);

	return {
		obstacles,
		clear: stoneFootprints(places),
		fit(preset) {
			for (const batch of pebbleBatches) batch.setActiveCount(Math.ceil(PEBBLES[preset] / 6));
		},
	};
}
