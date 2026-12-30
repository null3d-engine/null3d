// The sea around the island: an FFT ocean from the water add-on, three bands of long swell, wind sea
// and chop that run from the open water into the bay. The island breaks its surface, the shore fades
// against the real bed, and the breakers and lacy foam ride the heights that the ocean reports at
// their own places, so the surf moves with the water rather than lying on a still level. Everything
// the scene knows about the sea stays in this module, so a body of another kind can take its place
// by changing this file alone.
import type { MeshArrays, PerspectiveCamera, QualityPreset, SketchContext } from '@null3d/engine';
import { createOcean, type Ocean, type OceanBand } from '@null3d/water';
import { INTERIOR_LAYER, PLANT_LAYER } from '../../lib/layers';
import { Noise, random } from '../../lib/procedural';
import { BAY, SEA_LEVEL } from './island';
import { groundHeight } from './plan';

/** How far the sea reaches past the camera, in meters: past the horizon's haze. */
export const SEA_REACH = 40000;
/** The light that the deep water scatters back, as a linear color. */
const SEA_BODY = [0.014, 0.06, 0.105] as const;
/** How far out over the water the shore's foam reaches at most, and how far back on the sand it starts, in meters. */
const FOAM_WIDTH = 9;
const FOAM_ON_SAND = 9;
/** The meters of the shore's foam that one copy of its lace covers. */
const FOAM_TILE = 11;
/**
 * How far past the camera the ocean's own surface reaches, and the segments it spends, per preset. At
 * Low the last ring of cells runs on to the horizon, so the few segments go to the water nearby.
 */
const OCEAN_DETAIL: Record<QualityPreset, { reach: number; segments: number }> = {
	low: { reach: 6000, segments: 192 },
	medium: { reach: SEA_REACH, segments: 256 },
	high: { reach: SEA_REACH, segments: 384 },
	ultra: { reach: SEA_REACH, segments: 384 },
};
/**
 * The bay's waves: a gentle swell from the open water, heading in toward the sand, with the wind sea
 * and the chop that break its crests. A band's height is its significant height, so its crests stand
 * about half of that above the level.
 */
const BAY_BANDS: readonly OceanBand[] = [
	{ tile: 180, height: 0.5, wind: 7.5, direction: 3.94, seed: 11 },
	{ tile: 64, height: 0.28, wind: 5.5, direction: 3.7, seed: 12 },
	{ tile: 24, height: 0.12, wind: 4.2, direction: 3.4, seed: 13 },
];
/** The height at which a crest breaks into foam, in meters. */
const CREST_FOAM = 0.3;
/**
 * The seconds between two reads of the ocean's heights in the lowest quality tier, whose devices take
 * a tenth of a frame's time for each read. The surf's places move in every frame.
 */
const LOWEST_HEIGHT_STEP = 0.45;
/** The breakers that take the bay, the lines of vertices across each one, and where its crest's lip sits. */
const BREAKERS = 38;
const BREAKER_ACROSS = 8;
const BREAKER_LIP = 0.78;
/** How far a crest's ends lead its middle, and how far its middle bows, as shares of its length. */
const CREST_SLANT = 0.13;
const CREST_BOW = 0.09;
/** The shore foam's steps along the bay, and its lines of vertices across. */
const FOAM_STEPS = 320;
const FOAM_ACROSS = 20;
/** The meters above the waterline that the swash's foam reaches up the sand at most. */
const SWASH_REACH = 0.18;

/** The wet sand's steps along the bay, and its lines of vertices from the water to its dry edge. */
const WET_STEPS = 720;
const WET_ACROSS = 12;
/** The linear color of the film that darkens the wet sand, and how much of the dry sand it hides. */
const WET_FILM = [0.13, 0.075, 0.035] as const;
const WET_DEPTH = 0.5;
/** How far the film reaches out under the thin water at the shore, in meters, so no dry strip shows there. */
const WET_UNDER = 5;

/** Foam's map: white, with a soft alpha of broken lace. */
function foamMap({ textures }: SketchContext) {
	const size = 1024;
	const noise = new Noise(307);
	const data = new Uint8Array(size * size * 4);
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size; i++) {
			const [u, v] = [i / size, j / size];
			// Thin threads along the zero lines of the noise, which join up as a web of lace.
			const coarse = 1 - Math.abs(noise.fbm2(u * 9, v * 9, 3, 9)) * 7;
			const fine = 1 - Math.abs(noise.fbm2(u * 27, v * 27, 2, 27)) * 7;
			const lace = Math.max(coarse, fine * 0.85) * 0.5 + 0.05 * noise.fbm2(u * 60, v * 60, 2, 60);
			const at = (j * size + i) * 4;
			const tone = 235 + Math.min(20, Math.max(0, lace * 30));
			data[at] = tone;
			data[at + 1] = tone;
			data[at + 2] = tone;
			data[at + 3] = Math.max(0, Math.min(255, 50 + lace * 370));
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/** A smooth step from 0 at one value to 1 at another. */
function smoothstep01(v: number, from: number, to: number): number {
	const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
	return t * t * (3 - 2 * t);
}

/** One breaker: a short crest that runs in toward the sand at its own speed and place. */
interface Breaker {
	/** The crest's place among the heights that the update keeps, and its first vertex and steps. */
	readonly heights: number;
	readonly first: number;
	readonly steps: number;
	/** The bearing where the crest starts, and the radians that it sweeps along the bay. */
	readonly angle: number;
	readonly sweep: number;
	/** The meters from the sand where the crest comes in, and the seconds of one run. */
	readonly offshore: number;
	readonly period: number;
	/** The place of the crest's own run in its cycle, the share of that cycle it lives for, and where in the cycle that share starts. */
	readonly phase: number;
	readonly duty: number;
	readonly start: number;
	/** The meters that one end of the crest leads the other, so it comes in askew, and its middle's bow. */
	readonly lead: number;
	readonly bow: number;
	/** The crest's width, its height above the water, and how white it reads. */
	readonly width: number;
	readonly lift: number;
	readonly strength: number;
	/** The seed that tears the crest into patches of white. */
	readonly seed: number;
}

/** A ribbon of crests that moves with the water, and the arrays that the breakers write each update. */
interface Breakers {
	readonly mesh: MeshArrays;
	readonly positions: Float32Array;
	readonly colors: Float32Array;
	/**
	 * Places the crests and writes their vertices. The water's heights are read in every frame, or
	 * kept from the last read while `resample` is false.
	 */
	update(t: number, resample?: boolean): void;
}

/**
 * The breakers across the bay: short crest lines that come in toward the sand. Each takes a slot on
 * the shore with enough jitter that neighbours clump and leave gaps, and its own length, lean, run
 * and timing, so no two read as one row of arcs. The crest is a narrow raised lip with white water
 * spread behind it and a thin surge ahead, torn into patches that the foam map breaks up further.
 * Each crest rides the water's own height along its length, so it neither floats above the surface
 * nor sinks below it as the swell passes.
 */
function breakers(ocean: Ocean): Breakers {
	const next = random(211);
	const noise = new Noise(211);
	const crests: Breaker[] = [];
	const indices: number[] = [];
	const uvs: number[] = [];
	const arc = Math.abs(BAY.sweep) * BAY.radius;
	let vertices = 0;
	let steps = 0;
	for (let c = 0; c < BREAKERS; c++) {
		// A slot on the shore, jittered by almost its whole width, then the crest's own numbers.
		const place = Math.min(0.94, Math.max(0.06, (c + 0.5 + (next() - 0.5) * 0.9) / BREAKERS));
		const reach = 8 + next() * 47;
		const offshore = 18 + next() * 26;
		const period = 10 + next() * 14;
		const duty = 0.65 + next() * 0.25;
		const phase = next();
		const start = next() * (1 - duty);
		const [askew, bowed] = [next() * 2 - 1, next() * 2 - 1];
		const width = 2.5 + next() * 3.5;
		const lift = 0.1 + next() * 0.18;
		const strength = 0.45 + next() * 0.4;
		const seed = next() * 40;
		// A crest keeps inside the sand's bearings, and alternate crests lean opposite ways, so
		// neighbouring lines cross rather than run parallel.
		const room = Math.min(place, 1 - place) * 2 * arc + 12;
		const length = Math.min(reach, room);
		const lean = c % 2 === 0 ? 1 : -1;
		// The waves turn toward the shore as the water gets shallow, so a crest never stands across it.
		const [lead, bow] = [askew * CREST_SLANT * length, bowed * CREST_BOW * length];
		const sweep = (lean * length) / (BAY.radius - 40);
		const count = Math.max(4, Math.round(length / 2.5));
		const angle = BAY.from + BAY.sweep * place - sweep * 0.5;
		const first = vertices;
		const heights = steps;
		for (let k = 0; k <= count; k++)
			for (let w = 0; w <= BREAKER_ACROSS; w++)
				// The lace is carried with the crest, so its pattern moves with the breaker rather than
				// sliding over it, and each crest carries its own part of the map.
				uvs.push((k * 2.4 + seed) / FOAM_TILE, (w * 1.6) / FOAM_TILE);
		for (let k = 0; k < count; k++)
			for (let w = 0; w < BREAKER_ACROSS; w++) {
				const at = first + k * (BREAKER_ACROSS + 1) + w;
				indices.push(at, at + 1, at + BREAKER_ACROSS + 1);
				indices.push(at + 1, at + BREAKER_ACROSS + 2, at + BREAKER_ACROSS + 1);
			}
		vertices += (count + 1) * (BREAKER_ACROSS + 1);
		steps += count + 1;
		crests.push({
			heights,
			first,
			steps: count,
			angle,
			sweep,
			offshore,
			period,
			phase,
			duty,
			start,
			lead,
			bow,
			width,
			lift,
			strength,
			seed,
		});
	}
	const positions = new Float32Array(vertices * 3);
	const colors = new Float32Array(vertices * 4);
	const heights = new Float32Array(steps);
	const update = (t: number, resample = true): void => {
		for (const crest of crests) {
			// A crest comes in from its own distance offshore, white as it gathers, and dies away as it
			// reaches the sand. Each keeps its own run and time, so the lines never arrive together.
			const cycle = (crest.phase + t / crest.period) % 1;
			const q = Math.min(1, Math.max(0, (cycle - crest.start) / crest.duty));
			const fade = smoothstep01(q, 0, 0.22) * (1 - smoothstep01(q, 0.78, 1));
			const r0 = BAY.radius - 3 - crest.offshore * (1 - q);
			for (let k = 0; k <= crest.steps; k++) {
				const u = k / crest.steps;
				const a = crest.angle + crest.sweep * u;
				const [cx, cz] = [Math.cos(a), Math.sin(a)];
				// The crest fades at both ends, and its body swells and thins along its own length.
				const ends = Math.min(1, Math.sin(u * Math.PI) * 2.4);
				const lump = 0.6 + 0.4 * noise.fbm2(a * 9 + crest.seed, 4.5, 2);
				// One end leads the other and the middle bows, so no two crests lie on one ring. The
				// wander and the noise tear the line into white patches.
				const skew = crest.lead * (2 * u - 1) + crest.bow * Math.sin(u * Math.PI);
				const wander = 3.5 * noise.fbm2(a * 7 + crest.seed, q * 5 + t * 0.04, 2);
				const patches = smoothstep01(noise.fbm2(a * 22 + crest.seed * 3, t * 0.09, 2), -0.12, 0.3);
				const centre = r0 - skew - wander;
				const at = crest.first + k * (BREAKER_ACROSS + 1);
				if (resample)
					heights[crest.heights + k] = ocean.heightAt(BAY.x + cx * centre, BAY.z + cz * centre);
				const water = heights[crest.heights + k] as number;
				// The crest is thickest near its middle and runs out to a thread at both ends.
				const across = crest.width * lump * (0.3 + 0.7 * ends);
				for (let w = 0; w <= BREAKER_ACROSS; w++) {
					const f = w / BREAKER_ACROSS;
					// White water runs from the raised lip back over the seaward face, and a thin surge
					// reaches ahead of it. The lip itself is a narrow, bright ridge.
					const body = smoothstep01(f, 0, BREAKER_LIP) * (1 - smoothstep01(f, BREAKER_LIP, 1));
					const ridge = Math.exp(-(((f - BREAKER_LIP) / 0.18) ** 2));
					const profile = Math.min(1, 0.8 * body + 0.45 * ridge);
					const rr = centre + (f - BREAKER_LIP) * across;
					const vertex = (at + w) * 3;
					positions[vertex] = BAY.x + cx * rr;
					positions[vertex + 1] = water + 0.06 + profile * crest.lift * fade;
					positions[vertex + 2] = BAY.z + cz * rr;
					const alpha = ends * fade * crest.strength * profile * (0.12 + 0.88 * patches);
					colors[(at + w) * 4] = 1;
					colors[(at + w) * 4 + 1] = 1;
					colors[(at + w) * 4 + 2] = 1;
					colors[(at + w) * 4 + 3] = Math.min(1, alpha);
				}
			}
		}
	};
	update(0);
	return {
		// The vertices move in every frame, so the mesh plans no levels.
		mesh: { positions, colors, uvs, indices, computeNormals: true, levels: false },
		positions,
		colors,
		update,
	};
}

/** The shore's foam, its arrays, and the call that moves it with the water. */
interface ShoreFoam {
	readonly mesh: MeshArrays;
	readonly positions: Float32Array;
	readonly colors: Float32Array;
	update(t: number): void;
}

/**
 * The sand that the last waves left wet: a thin shining film on the beach, from the waterline up to a
 * dry edge of shallow arcs, one for each tongue of water that ran up and sank in. The ground below
 * is dark of its own.
 */
function wetSand(): MeshArrays {
	const noise = new Noise(433);
	const positions: number[] = [];
	const colors: number[] = [];
	const indices: number[] = [];
	for (let k = 0; k <= WET_STEPS; k++) {
		const a = BAY.from + (BAY.sweep * k) / WET_STEPS;
		const [cx, cz] = [Math.cos(a), Math.sin(a)];
		const ends = Math.min(1, Math.sin((k / WET_STEPS) * Math.PI) * 8);
		const arc = Math.abs(Math.sin(a * 19 + 2.5 * noise.fbm2(a * 7, 3.5, 2)));
		const width = WET_UNDER + 8.5 + 4 * arc + 3 * noise.fbm2(a * 60, 8.5, 3);
		for (let w = 0; w <= WET_ACROSS; w++) {
			const f = w / WET_ACROSS;
			const r = BAY.radius - WET_UNDER + width * f;
			const [x, z] = [BAY.x + cx * r, BAY.z + cz * r];
			positions.push(x, groundHeight(x, z) + 0.035, z);
			// The film fades out toward the dry edge, and starts softly under the water.
			colors.push(
				...WET_FILM,
				WET_DEPTH * ends * smoothstep01(f, 0, 0.3) * (1 - smoothstep01(f, 0.7, 1)),
			);
			if (k === WET_STEPS || w === WET_ACROSS) continue;
			const at = k * (WET_ACROSS + 1) + w;
			indices.push(at, at + 1, at + WET_ACROSS + 1);
			indices.push(at + 1, at + WET_ACROSS + 2, at + WET_ACROSS + 1);
		}
	}
	return { positions, colors, indices, computeNormals: true, levels: false };
}

/**
 * The shore's foam: a lace line that stands where the swash's front reaches the sand. The front runs
 * up the beach and drains back with the water's height, and its crest travels along the shore, so no
 * two parts of the beach stand at the same stage of the wave. The lace covers the wet sand up to the
 * swash's reach, breaks into threads and gaps, and thins over the deeper water offshore.
 */
function shoreFoam(ocean: Ocean): ShoreFoam {
	const noise = new Noise(431);
	const count = (FOAM_STEPS + 1) * (FOAM_ACROSS + 1);
	const positions = new Float32Array(count * 3);
	const colors = new Float32Array(count * 4);
	const uvs: number[] = [];
	const indices: number[] = [];
	const ground = new Float32Array(count);
	const reach = new Float32Array(FOAM_STEPS + 1);
	for (let k = 0; k <= FOAM_STEPS; k++) {
		const a = BAY.from + (BAY.sweep * k) / FOAM_STEPS;
		const [cx, cz] = [Math.cos(a), Math.sin(a)];
		reach[k] = FOAM_WIDTH * (0.65 + 0.5 * noise.fbm2(a * 14, 2.5, 3));
		for (let w = 0; w <= FOAM_ACROSS; w++) {
			const f = w / FOAM_ACROSS;
			const r = BAY.radius + FOAM_ON_SAND - f * ((reach[k] as number) + FOAM_ON_SAND);
			const [x, z] = [BAY.x + cx * r, BAY.z + cz * r];
			const at = k * (FOAM_ACROSS + 1) + w;
			positions[at * 3] = x;
			positions[at * 3 + 1] = SEA_LEVEL;
			positions[at * 3 + 2] = z;
			ground[at] = groundHeight(x, z) - SEA_LEVEL;
			uvs.push((a * BAY.radius) / FOAM_TILE, r / FOAM_TILE);
		}
		if (k < FOAM_STEPS)
			for (let w = 0; w < FOAM_ACROSS; w++) {
				const at = k * (FOAM_ACROSS + 1) + w;
				indices.push(at, at + 1, at + FOAM_ACROSS + 1);
				indices.push(at + 1, at + FOAM_ACROSS + 2, at + FOAM_ACROSS + 1);
			}
	}
	const update = (t: number): void => {
		for (let k = 0; k <= FOAM_STEPS; k++) {
			const a = BAY.from + (BAY.sweep * k) / FOAM_STEPS;
			const [cx, cz] = [Math.cos(a), Math.sin(a)];
			const ends = Math.min(1, Math.sin((k / FOAM_STEPS) * Math.PI) * 8);
			// The swash runs up the sand and drains back, and its crest travels along the shore.
			const pulse = 0.5 + 0.5 * Math.sin(a * 2.3 - t * 0.5 + noise.fbm2(a * 4, 1.5, 2) * 5);
			const front = 0.03 + (SWASH_REACH - 0.03) * pulse * (0.6 + 0.4 * noise.fbm2(a * 7, 7.5, 2));
			// The water's height at the band's two edges tilts the sheet with the swell.
			const inner = BAY.radius + FOAM_ON_SAND;
			const outer = BAY.radius - 0.5 * ((reach[k] as number) + FOAM_ON_SAND);
			const waterIn = ocean.heightAt(BAY.x + cx * inner, BAY.z + cz * inner) - SEA_LEVEL;
			const waterOut = ocean.heightAt(BAY.x + cx * outer, BAY.z + cz * outer) - SEA_LEVEL;
			// The lace breaks into threads and gaps along the shore.
			const lace = 0.45 + 0.55 * smoothstep01(noise.fbm2(a * 34 + t * 0.05, 5.5, 2), -0.4, 0.4);
			for (let w = 0; w <= FOAM_ACROSS; w++) {
				const f = w / FOAM_ACROSS;
				const at = k * (FOAM_ACROSS + 1) + w;
				const water = waterIn + (waterOut - waterIn) * f;
				const above = (ground[at] as number) - water;
				// A narrow bright line at the swash's front, a thin lace sheet behind it, and a thinner
				// wash that fades over the depth offshore. The sand past the front stays bare and wet.
				const line = 1 - smoothstep01(Math.abs(above - front), 0.015, 0.07);
				const sheet = 1 - smoothstep01(above, front - 0.06, front);
				const wash = smoothstep01(-above, 0.1, 0.5) * (1 - smoothstep01(-above, 2, 5.5));
				positions[at * 3 + 1] = SEA_LEVEL + Math.max(water, ground[at] as number) + 0.06;
				colors[at * 4] = 1;
				colors[at * 4 + 1] = 1;
				colors[at * 4 + 2] = 1;
				colors[at * 4 + 3] = Math.min(1, ends * lace * (0.95 * line + 0.12 * sheet + 0.3 * wash));
			}
		}
	};
	update(0);
	return {
		// The vertices move in every frame, so the mesh plans no levels.
		mesh: { positions, colors, uvs, indices, computeNormals: true, levels: false },
		positions,
		colors,
		update,
	};
}

/**
 * Makes the test of a sphere against the camera's view. It widens the view to the cone round its
 * corners, so it may keep a sphere that the view just misses, and never drops one that it shows.
 */
function sphereInView(
	{ engine }: Pick<SketchContext, 'engine'>,
	camera: PerspectiveCamera,
	centre: readonly [number, number, number],
	radius: number,
): () => boolean {
	const eye: [number, number, number] = [0, 0, 0];
	const turn: [number, number, number, number] = [0, 0, 0, 1];
	return () => {
		camera.getPosition(eye);
		camera.getRotation(turn);
		const [x, y, z, w] = turn;
		const [dx, dy, dz] = [centre[0] - eye[0], centre[1] - eye[1], centre[2] - eye[2]];
		const away = Math.hypot(dx, dy, dz);
		if (away <= radius) return true;
		// The view looks down its own minus z axis.
		const ahead =
			-(dx * 2 * (x * z + w * y) + dy * 2 * (y * z - w * x) + dz * (1 - 2 * (x * x + y * y))) /
			away;
		const { width, height } = engine.viewport;
		const up = Math.tan((camera.fov * Math.PI) / 360);
		const corner = Math.atan(up * Math.hypot(1, width / Math.max(1, height)));
		return Math.acos(Math.min(1, Math.max(-1, ahead))) <= corner + Math.asin(radius / away);
	};
}

/**
 * Makes the sea, and returns the call that keeps its surface and its surf up to date.
 */
export function createSea(ctx: SketchContext, camera: PerspectiveCamera): { update(): void } {
	const detail = OCEAN_DETAIL[ctx.quality.preset];
	const ocean = createOcean(ctx, {
		camera,
		level: SEA_LEVEL,
		bands: BAY_BANDS,
		reach: detail.reach,
		horizon: SEA_REACH,
		segments: detail.segments,
		foam: CREST_FOAM,
		// The water fades over the last couple of meters of depth, so its edge lies against the bed.
		softness: 2.5,
		reflectionScale: 0.5,
		// The mirror leaves out the surf, which lies on the water and would show only its underside.
		layers: 1 | PLANT_LAYER,
		// The route's camera always moves, and an old reflection lags behind the boats that it mirrors.
		reflectionEvery: { high: 1, ultra: 1 },
		// Keep that cadence fixed: the governor would trade it for time and the mirror would lag.
		reflectionFollowsBudget: false,
		// Clear Mediterranean water: pale sand shows through the shallows as turquoise, and the deep
		// takes the water's own blue.
		body: { color: SEA_BODY, distance: 8 },
		material: {
			color: '#ffffff',
			attenuationColor: '#38b9e4',
			attenuationDistance: 12,
		},
	});
	const foam = shoreFoam(ocean);
	const lace = foamMap(ctx);
	const foamGeometry = ctx.geometry.fromArrays(foam.mesh);
	const foamMaterial = ctx.materials.standard({
		map: lace,
		vertexColors: true,
		roughness: 0.9,
		alphaMode: 'blend',
		// The foam and the surf cross each other, so neither hides the other.
		depthWrite: false,
		doubleSided: true,
	});
	const foamMesh = ctx.scene.createMesh({
		mesh: foamGeometry,
		material: foamMaterial,
		castShadows: false,
		receiveShadows: true,
		// The mirror holds no foam: it lies on the water and shows only its dark underside there.
		layers: INTERIOR_LAYER,
	});
	const wetMesh = ctx.scene.createMesh({
		mesh: ctx.geometry.fromArrays(wetSand()),
		material: ctx.materials.standard({
			vertexColors: true,
			roughness: 0.5,
			alphaMode: 'blend',
			depthWrite: false,
			doubleSided: true,
			// The ground's far blocks lie a little higher than its near ones, so the film draws in front.
			depthBias: { constant: -4, slopeScale: -4 },
		}),
		castShadows: false,
		receiveShadows: true,
		layers: INTERIOR_LAYER,
	});
	// The water and the foam lie over the wet sand.
	wetMesh.setRenderOrder(-1);
	const surf = breakers(ocean);
	const surfGeometry = ctx.geometry.fromArrays(surf.mesh);
	const surfMaterial = ctx.materials.standard({
		map: lace,
		vertexColors: true,
		roughness: 0.85,
		alphaMode: 'blend',
		depthWrite: false,
		doubleSided: true,
	});
	const surfMesh = ctx.scene.createMesh({
		mesh: surfGeometry,
		material: surfMaterial,
		castShadows: false,
		receiveShadows: true,
		// The mirror holds no foam: it lies on the water and shows only its dark underside there.
		layers: INTERIOR_LAYER,
	});
	// The surf's vertices move over the whole bay, so the bounds that the mesh was made with do not
	// hold them. The bounds cover the bay that the crests run across.
	const centre: [number, number, number] = [BAY.x, SEA_LEVEL, BAY.z];
	const radius = BAY.radius + 40;
	foamMesh.setBounds(centre, radius);
	surfMesh.setBounds(centre, radius);
	const inView = sphereInView(ctx, camera, centre, radius);
	let read = 0;
	return {
		update() {
			ocean.update();
			// The surf and the foam lie in the bay alone, and no mirror holds them, so they rest while the
			// view misses it.
			if (!inView()) return;
			const t = ctx.time.now;
			// The crests cross the bay at a few meters a second, so their places and the heights under
			// them follow every frame. In the lowest quality tier the ocean's heights cost a transform of
			// its spectra, so they are read at a slower rate, and the crests keep the height of the place
			// they stood at until the next read.
			const step = ctx.quality.governor.lowest ? LOWEST_HEIGHT_STEP : 0;
			const resample = t - read >= step;
			if (resample) read = t;
			surf.update(t, resample);
			surfGeometry.updateVertices('positions', surf.positions);
			surfGeometry.updateVertices('colors', surf.colors);
			foam.update(t);
			foamGeometry.updateVertices('positions', foam.positions);
			foamGeometry.updateVertices('colors', foam.colors);
		},
	};
}
