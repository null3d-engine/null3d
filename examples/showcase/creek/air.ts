// What drifts in the creek's air: leaves that fall from the trees and tumble on the wind, and mist that lies over the water at dusk and at night. Each is a
// particle system of the particles add-on, whose particles the GPU moves from their birth and age,
// so a held frame shows what the live scene shows at that time and the sketch runs no loop over
// them. Particles are not lit, so each mood tints them.
import { math, type SketchContext } from '@null3d/engine';
import { createParticles, type ParticleSystem, particleTextures } from '@null3d/particles';
import type { WindField } from '@null3d/wind';
import { EFFECT_LAYER } from '../../lib/layers';
import type { Mood, MoodMix } from '../../lib/stage';
import { LIPS, POOL, streamCurrent, streamZ, WATER } from './land';

/** Leaves that fall from each crown each second, and how long a leaf takes to fall. */
const LEAF_RATE = 0.5;
const LEAF_LIFE: readonly [number, number] = [9, 15];
/**
 * The creek's two arms out of the spring pool, which each carry one bank of mist that drifts with
 * the arm's current: where each starts and ends along x.
 */
const MIST_ARMS = [
	{ from: LIPS.west, to: POOL.x },
	{ from: POOL.x, to: LIPS.east },
] as const;
/** The mist's wisps over each meter of creek, and how long each lives. */
const MIST_PER_METER = 1.2;
const MIST_LIFE: readonly [number, number] = [14, 22];

/** A crown that leaves fall from: its middle on the ground, its height and its reach. */
export interface Crown {
	x: number;
	z: number;
	top: number;
	reach: number;
}

type Rgb = [number, number, number];

/** Each mood's linear tint of the leaves, and the mist's color and opacity. */
const LOOK: Record<Mood, { leaves: Rgb; mist: Rgb; mistOpacity: number }> = {
	Auto: {
		leaves: [1, 1, 0.95],
		mist: [0.85, 0.9, 0.95],
		mistOpacity: 0.06,
	},
	Dawn: {
		leaves: [0.8, 0.82, 0.9],
		mist: [0.42, 0.36, 0.36],
		mistOpacity: 0.12,
	},
	Morning: {
		leaves: [0.95, 1, 0.9],
		mist: [0.85, 0.9, 0.95],
		mistOpacity: 0.025,
	},
	Midday: {
		leaves: [1, 1, 0.95],
		mist: [0.9, 0.94, 0.98],
		mistOpacity: 0.05,
	},
	Afternoon: {
		leaves: [1, 1, 0.95],
		mist: [0.85, 0.9, 0.95],
		mistOpacity: 0.06,
	},
	Golden: {
		leaves: [1, 0.78, 0.55],
		mist: [0.55, 0.45, 0.35],
		mistOpacity: 0.06,
	},
	Dusk: {
		leaves: [0.28, 0.32, 0.45],
		mist: [0.05, 0.06, 0.09],
		mistOpacity: 0.3,
	},
	Night: {
		leaves: [0.07, 0.08, 0.12],
		mist: [0.02, 0.025, 0.04],
		mistOpacity: 0.3,
	},
	Studio: { leaves: [0.8, 0.8, 0.8], mist: [0, 0, 0], mistOpacity: 0 },
};

/** The brightness of a color, as the eye weighs its channels. */
const brightness = (rgb: Rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

/** Makes the air's particle systems, with what each frame steps and what each mood sets. */
export async function createAir(
	ctx: SketchContext,
	crowns: readonly Crown[],
	wind: WindField,
): Promise<{
	/** Steps the systems, which a frame calls in its late update, after the wind's field steps. */
	update(): void;
	/** Shows the look of a mix of moods, each value blended between the two moods' own. */
	setLook(mix: MoodMix): void;
	/** Shows or hides the mist over the water, which the fog switch owns. */
	setMist(on: boolean): void;
}> {
	const { textures } = ctx;
	// What fills the air is on the effect layer, so the clearance guard never treats it as a wall,
	// and the water's reflection leaves it out.
	const air = { layers: EFFECT_LAYER, prewarm: true } as const;
	const leafLook = particleTextures.leaves(textures);
	// Leaves: each crown sheds a few, which fall slowly from inside it and tumble as the wind's field
	// carries them.
	const leaves = await Promise.all(
		crowns.map((crown, k) =>
			createParticles(ctx, {
				...air,
				...leafLook,
				seed: 71 + k,
				position: [crown.x, crown.top - crown.reach * 0.5, crown.z],
				shape: { type: 'sphere', radius: crown.reach * 0.6 },
				rate: LEAF_RATE,
				lifetime: LEAF_LIFE,
				speed: [0, 0.2],
				gravity: [0, -0.9, 0],
				drag: 1.2,
				windField: wind,
				turbulence: 0.35,
				turbulenceScale: 1.5,
				facing: 'tumble',
				spin: [-2.5, 2.5],
				size: [0.07, 0.11],
				colors: ['#6f8a2c', '#b8862e'],
				alphaOverLife: [0, 1, 1, 1, 1, 1, 0],
				groundHeight: WATER,
				groundMode: 'kill',
				blending: 'normal',
			}),
		),
	);
	// Mist: thin, broken wisps that lie flat on each arm of the water, long and turned every way,
	// and drift downstream with its current, in each mood's own color. Flat on the water, they read
	// as a low sheet from far off and fade where they meet the banks, with no round puff standing
	// over the creek. The creek runs nearly straight along x between the pool and each lip, so one
	// bank covers an arm: a box over the arm's course, moving at the arm's mean current.
	const smoke = particleTextures.smoke(textures);
	const mist = await Promise.all(
		MIST_ARMS.map(({ from, to }, k) => {
			const samples = 8;
			let z = 0;
			let low = Infinity;
			let high = -Infinity;
			let vx = 0;
			let vz = 0;
			for (let i = 0; i < samples; i++) {
				const x = from + ((to - from) * (i + 0.5)) / samples;
				const at = streamZ(x);
				const [cx, cz] = streamCurrent(x);
				z += at / samples;
				low = Math.min(low, at);
				high = Math.max(high, at);
				vx += cx / samples;
				vz += cz / samples;
			}
			const length = to - from;
			return createParticles(ctx, {
				...air,
				...smoke,
				seed: 73 + k,
				position: [(from + to) / 2, WATER + 0.3, z],
				shape: { type: 'box', size: [length, 0.25, 4 + high - low] },
				rate: (MIST_PER_METER * length) / MIST_LIFE[1],
				lifetime: MIST_LIFE,
				speed: [0, 0],
				velocity: [vx * 0.4, 0, vz * 0.4],
				facing: 'ground',
				rotation: [0, Math.PI * 2],
				size: [3, 6],
				aspect: 0.4,
				softness: 1,
				alphaOverLife: [0, 1, 1, 0],
				blending: 'normal',
			});
		}),
	);
	const haze: Rgb = [...LOOK.Afternoon.mist];
	/** False while the fog is off, which hides the mist with it. */
	let mistShown = true;
	let mistOpacity = LOOK.Afternoon.mistOpacity;
	// The leaves' brightness, kept and written in place, so a change of hour allocates nothing.
	const leafValues = { intensity: 1 };
	// The mist's color and opacity, kept and written in place like the leaves' brightness.
	const mistValues = { colorOverLife: [haze, haze] as const, opacity: mistOpacity };
	const showMist = () => {
		mistValues.opacity = mistShown ? mistOpacity : 0;
		for (let k = 0; k < mist.length; k++) (mist[k] as ParticleSystem).set(mistValues);
	};
	const systems: readonly ParticleSystem[] = [...leaves, ...mist];
	return {
		setLook({ from, to, share }) {
			const a = LOOK[from];
			const b = LOOK[to];
			for (let c = 0; c < 3; c++)
				haze[c] = math.lerp(a.mist[c] as number, b.mist[c] as number, share);
			mistOpacity = math.lerp(a.mistOpacity, b.mistOpacity, share);
			// The leaves keep their own colors and take the hour's light as their brightness.
			leafValues.intensity = math.lerp(brightness(a.leaves), brightness(b.leaves), share);
			for (let k = 0; k < leaves.length; k++) (leaves[k] as ParticleSystem).set(leafValues);
			showMist();
		},
		setMist(on) {
			mistShown = on;
			showMist();
		},
		update() {
			for (let k = 0; k < systems.length; k++) (systems[k] as ParticleSystem).update();
		},
	};
}
