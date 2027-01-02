// The moor of the sound demo: low rolling land under a ring of far hills, a ring of weathered standing
// stones in the middle, and a brook that winds across the moor past them between reeds and cobbles.
// The brook gives two things: a flat ribbon of water to draw, and the points along it that its sound
// comes from. The land and the stones wear scanned moss and rock, soaked by the storm's rain.

import { type Mesh, math, type PerspectiveCamera, type SketchContext } from '@null3d/engine';
import { createGrass, swayDistanceFor } from '@null3d/grass';
import { createWind } from '@null3d/wind';
import { loadFlora } from '../lib/flora';
import { ringLandArrays } from '../lib/land';
import { rock } from '../lib/procedural';
import { loadGardenScans, scanSurface } from '../lib/scans';
import { createSway } from '../lib/sway';
import { mossyStone, scatter, standReeds, standRocks } from '../lib/wild';

/** How far the land reaches from the stones, in meters: past the farthest strike. */
const LAND_REACH = 3200;
/** How far the brook runs either side of the stones, in meters. */
const BROOK_REACH = 420;
/** The brook's width, in meters. */
const BROOK_WIDTH = 2.6;
/** How far the water lies above the land at the brook's middle line, in meters. */
const WATER_ABOVE = 0.12;

/** The brook's middle line: its z at each x, in meters. It passes the stones on their camera side. */
export const brookZ = (x: number): number => 12 + 7 * Math.sin(x / 31) + 3 * Math.sin(x / 11 + 1);

/** The land's height at a point: low rolls, the brook's shallow bed, and the far ring of hills. */
export function moorHeight(x: number, z: number): number {
	const d = Math.hypot(x, z);
	const roll =
		1.4 * Math.sin(x * 0.021 + 0.7) * Math.cos(z * 0.017) + 0.8 * Math.sin((x + z) * 0.043);
	const bed = 0.5 * Math.exp(-(((z - brookZ(x)) / 4) ** 2)) * (1 - math.smoothstep(d, 300, 500));
	const a = Math.atan2(z, x);
	const hills = 110 + 70 * Math.sin(a * 3 + 1) + 30 * Math.sin(a * 8);
	return roll - bed + math.smoothstep(d, 700, 2600) * hills;
}

/** The land's arrays: dark heather and grass, darker and wetter along the brook. */
function moorArrays() {
	return ringLandArrays({
		far: LAND_REACH,
		rings: 140,
		around: 160,
		spacing: 2.3,
		tile: 4,
		height: moorHeight,
		color: (x, z) => {
			const heather = 0.5 + 0.5 * Math.sin(x * 0.05 + 2) * Math.sin(z * 0.04 - 1);
			const wet = Math.exp(-(((z - brookZ(x)) / 7) ** 2));
			const mix = (grass: number, bloom: number, mud: number) =>
				(grass * (1 - heather) + bloom * heather) * (1 - 0.6 * wet) + mud * 0.6 * wet;
			return [mix(0.12, 0.17, 0.04), mix(0.15, 0.1, 0.05), mix(0.08, 0.11, 0.045)];
		},
	});
}

/** The brook's water: a flat ribbon along its middle line, its triangles facing up. */
function brookArrays() {
	const positions: number[] = [];
	const indices: number[] = [];
	const half = BROOK_WIDTH / 2;
	for (let x = -BROOK_REACH, k = 0; x <= BROOK_REACH; x += 2, k++) {
		const z = brookZ(x);
		const y = moorHeight(x, z) + WATER_ABOVE;
		// The way across the water, square to its course.
		const slope = (brookZ(x + 0.5) - brookZ(x - 0.5)) / 1;
		const across = half / Math.hypot(1, slope);
		positions.push(x + slope * across, y, z - across, x - slope * across, y, z + across);
		if (k > 0) indices.push(2 * k - 2, 2 * k - 1, 2 * k, 2 * k - 1, 2 * k + 1, 2 * k);
	}
	return { positions, indices, computeNormals: true };
}

/** The places that the brook's sound comes from: one every `step` meters along its course. */
export function brookPoints(step: number): Float32Array {
	const count = Math.floor((2 * BROOK_REACH) / step) + 1;
	const points = new Float32Array(count * 3);
	for (let k = 0; k < count; k++) {
		const x = -BROOK_REACH + k * step;
		const z = brookZ(x);
		points.set([x, moorHeight(x, z) + WATER_ABOVE, z], k * 3);
	}
	return points;
}

/** The standing stones: nine in a ring, each with its height, its lean and its turn. */
const STONES = Array.from({ length: 9 }, (_, k) => {
	const angle = (k / 9) * Math.PI * 2 + 0.3;
	const radius = 8 + 0.6 * Math.sin(k * 2.3);
	return {
		x: Math.cos(angle) * radius,
		z: Math.sin(angle) * radius,
		height: 2.1 + 1.2 * ((k * 0.618) % 1),
		lean: 0.12 * Math.sin(k * 1.7),
		turn: -angle,
	};
});

/** How far a place lies from the brook's middle line, in meters. */
const offBrook = (x: number, z: number) => Math.abs(z - brookZ(x)) / Math.hypot(1, 0.35);

/** Builds the moor, and gives the land, which a click strikes, and the plants' step in the wind. */
export async function buildMoor(
	ctx: SketchContext,
	camera: PerspectiveCamera,
): Promise<{ ground: Mesh; update(): void }> {
	const { scene, geometry, materials, quality } = ctx;
	const wind = createWind(ctx, { camera, box: 100, air: { speed: 5.5, heading: 0.7 } });
	const sway = createSway(ctx, { wind, swayDistance: 70 });
	const [scans, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['juniper', 'fern', 'azalea']),
	]);
	const ground = scene.createMesh({
		mesh: geometry.fromArrays(moorArrays()),
		material: scanSurface(ctx, scans, 'moss', {
			color: [1, 1, 1],
			tile: 1.6,
			drift: 0.6,
			relief: 1.5,
			roughness: 0.8,
			// The storm soaks the moss and darkens it, glossing its high points.
			wetness: { amount: 0.85, porosity: 0.75, roughness: 0.18 },
		}),
	});
	scene.createMesh({
		mesh: geometry.fromArrays(brookArrays()),
		material: materials.standard({ color: '#0b1012', roughness: 0.14 }),
	});
	const stone = mossyStone(ctx, scans, {
		color: [0.21, 0.19, 0.16],
		tile: 1.9,
		relief: 0.9,
		hue: 0.25,
		roughness: 0.75,
		top: { scan: 'moss', color: [0.08, 0.11, 0.03], amount: 0.6 },
		wetness: { amount: 0.8, porosity: 0.65, roughness: 0.16 },
	});
	STONES.forEach(({ x, z, height, lean, turn }, k) => {
		// Each stone is a boulder of its own, drawn out into a slab that stands on end.
		const slab = rock(
			60 + k,
			5,
			[0.84 + 0.12 * Math.sin(k * 2), 1, 0.44 + 0.07 * Math.cos(k * 3)],
			0.11,
		);
		scene
			.createMesh({
				mesh: geometry.fromArrays(slab),
				material: stone,
				position: [x, moorHeight(x, z) + height * 0.42, z],
				scale: [1, height * 0.68, 1],
			})
			.setRotationEuler(lean, turn, 0);
	});

	const near = { from: [-75, -75], to: [75, 75], ground: moorHeight } as const;
	const open = (x: number, z: number) =>
		math.smoothstep(offBrook(x, z), 2.4, 4) * math.smoothstep(Math.hypot(x, z), 3, 5);
	standRocks(
		ctx,
		stone,
		scatter({
			...near,
			seed: 8,
			tries: 900,
			chance: (x, z) => 0.12 * open(x, z),
			size: [0.2, 1.1],
			sink: 0.3,
			room: 0.6,
			lean: 0.4,
		}),
		{ shadows: false, reach: 90 },
	);
	/** The strip of the moor that holds the brook. */
	const strip = { ...near, from: [-75, 0], to: [75, 25] } as const;
	standRocks(
		ctx,
		stone,
		scatter({
			...strip,
			seed: 9,
			tries: 9000,
			chance: (x, z) => {
				const off = offBrook(x, z);
				return off > 0.9 && off < 2.4 ? 0.6 : 0;
			},
			size: [0.1, 0.55],
			sink: 0.25,
			room: 0.4,
			lean: 0.4,
		}),
		{ shadows: false, reach: 80 },
	);
	const bank = scatter({
		...strip,
		seed: 4,
		tries: 11_000,
		chance: (x, z) => {
			const off = offBrook(x, z);
			return off > 1.3 && off < 3.2 ? 0.35 * math.smoothstep(Math.sin(x * 0.21), -0.2, 0.4) : 0;
		},
		size: [0.5, 1],
		sink: 0.05,
		room: 0.5,
	});
	standReeds(ctx, sway, bank, 90);
	const heath = (seed: number, tries: number, size: readonly [number, number], room: number) =>
		scatter({ ...near, seed, tries, chance: (x, z) => 0.5 * open(x, z), size, room, sink: 0.08 });
	flora.stand('azalea', heath(12, 6500, [0.35, 0.85], 1.1), {
		shadows: false,
		reach: 90,
		tint: ({ yaw }) => (yaw > 3 ? [0.62, 0.55, 0.95] : [0.6, 0.75, 0.6]),
	});
	flora.stand('fern', heath(15, 3200, [0.4, 0.9], 1.4), {
		shadows: false,
		reach: 70,
		tint: () => [1.35, 0.9, 0.6],
	});
	flora.stand('juniper', heath(17, 160, [0.5, 1.1], 5), { shadows: false, reach: 90 });
	// Pale moor grass stands in clumps between the heather, and leaves the stones' ring trodden bare.
	const grass = await createGrass(ctx, {
		height: moorHeight,
		area: { x: 0, z: 0, size: 130 },
		count: 130_000,
		blades: 12,
		seed: 21,
		clump: 0.85,
		color: '#7d7a45',
		where: (x, z) => offBrook(x, z) > 2 && Math.hypot(x, z) > 6 + Math.sin(x * 1.3 + z),
		wind: wind.field,
		camera,
		swayDistance: swayDistanceFor(quality.preset),
		drawDistance: 70,
	});
	return {
		ground,
		update() {
			wind.update();
			sway.update();
			grass.setWindLayer(wind.field);
		},
	};
}
