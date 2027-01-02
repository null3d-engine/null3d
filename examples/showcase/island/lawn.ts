// The parks' mown lawns: the turf's ground, which wears the land's own map of grass closer up and
// greener, and the short blades that stand on it. The blades grow in small round pads, each one mesh
// with plainer levels for the distance. A pad takes the color of the ground under it, so the blades
// leave the ground with no line at their roots.
import type { Material, MeshArrays, SketchContext } from '@null3d/engine';
import type { GroundMaps } from '@null3d/engine/ground';
import { hash01 } from '../../lib/compare-scene';
import { type Build, build, type Color, quad, triangle } from './kit';

/** The layer of the land's maps that holds grass, and the mean of its linear colors. */
const GRASS_LAYER = 1;
const GRASS_MEAN = [0.227, 0.205, 0.092] as const;

const LAWN_SURFACE = /* wgsl */ `
#import null3d::noise::{value2}

struct Uniforms {
    // The maps' mean color, and the layer that holds the grass.
    mean: vec3f,
    layer: f32,
}

var groundColors: texture_2d_array<f32>;
var groundSurfaces: texture_2d_array<f32>;

/// The meters that a repeat of the close map and of the second one cover, and the second one's turn.
const CLOSE_TILE: f32 = 1.15;
const WIDE_TILE: f32 = 2.7;
const WIDE_TURN: mat2x2f = mat2x2f(0.8, 0.6, -0.6, 0.8);

/// How high the turf stands at a place, in meters: the soft swells that a mower leaves.
fn swell(p: vec2f) -> f32 {
    return 0.035 * value2(p * 1.3) + 0.016 * value2(p * 3.7 + 11.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let across = dpdx(p);
    let down = dpdy(p);
    let layer = i32(material.layer);
    let wide = WIDE_TURN * p / WIDE_TILE;
    let wide_across = WIDE_TURN * across / WIDE_TILE;
    let wide_down = WIDE_TURN * down / WIDE_TILE;
    let one = textureSampleGrad(groundColors, groundColorsSampler, p / CLOSE_TILE, layer, across / CLOSE_TILE, down / CLOSE_TILE);
    let two = textureSampleGrad(groundColors, groundColorsSampler, wide, layer, wide_across, wide_down);
    let shine = textureSampleGrad(groundSurfaces, groundSurfacesSampler, p / CLOSE_TILE, layer, across / CLOSE_TILE, down / CLOSE_TILE);

    // Two scales of the one map hide its repeats, and patches a stride wide lie lighter and darker.
    let share = (0.72 * one.rgb + 0.28 * two.rgb) / material.mean;
    let patchy = 0.78 + 0.44 * value2(p * 0.55 + 3.0);
    // The gaps between the strands are damp soil.
    let deep = smoothstep(0.1, 0.42, one.a);
    s.baseColor *= share * patchy * mix(vec3f(0.62, 0.6, 0.5), vec3f(1.0), deep);
    s.roughness *= shine.b;
    s.occlusion = shine.a;

    let tilt = shine.rg * 2.0 - 1.0;
    let step = 0.06;
    let here = swell(p);
    let rise = vec2f(swell(p + vec2f(step, 0.0)) - here, swell(p + vec2f(0.0, step)) - here) / step;
    let slope = tilt - rise;
    let lit = normalize(input.normal + vec3f(slope.x, 0.0, slope.y));
    s.normal = lit;
    s.diffuseNormal = lit;
    s.ambientNormal = lit;
    return s;
}
`;

/** The turf's ground, over the land's maps. The mesh's vertex colors say how green each place is. */
export function lawnSurface(
	{ materials, quality }: Pick<SketchContext, 'materials' | 'quality'>,
	maps: GroundMaps,
): Material | undefined {
	// The tier's weak GPUs draw the turf over its own vertex colors, without the ground's maps.
	if (quality.governor.lowest) return materials.standard({ vertexColors: true, roughness: 1 });
	if (!maps.surface) return undefined;
	return materials.shader({
		wgsl: LAWN_SURFACE,
		vertexColors: true,
		roughness: 1,
		uniforms: { mean: GRASS_MEAN, layer: GRASS_LAYER },
		textures: { groundColors: maps.color, groundSurfaces: maps.surface },
	});
}

/** The distance between two pads of turf and the radius of one, in meters, so that pads overlap. */
export const TURF_STEP = 0.6;
const TURF_RADIUS = 0.47;
/** The height of the tallest blades, in meters. */
export const TURF_HEIGHT = 0.065;

/** A pad's levels: its blades, how much wider they stand, and the error it draws with, in meters. */
const TURF_LEVELS = [
	{ blades: 640, wider: 1, error: 0 },
	{ blades: 260, wider: 1.7, error: 0.006 },
	{ blades: 100, wider: 3, error: 0.016 },
] as const;
export const TURF_ERRORS = TURF_LEVELS.map(({ error }) => error);

/** Blades as shares of the ground's color: fresh, deep, pale and dry. */
const BLADES: readonly Color[] = [
	[1.2, 1.34, 1.15],
	[0.95, 1.12, 0.95],
	[1.45, 1.48, 1.3],
	[1.08, 1.22, 0.95],
	[2, 1.6, 1.6],
];
/** The share of the blades that the summer dried. */
const DRY_BLADES = 0.07;

const tone = ([r, g, b]: Color, by: number): Color => [r * by, g * by, b * by];

/** One pad of short blades at a level, with its middle at the origin. */
export function turf(level: number): Build {
	const { blades, wider } = TURF_LEVELS[level] as (typeof TURF_LEVELS)[number];
	const b = build();
	for (let k = 0; k < blades; k++) {
		const own = (channel: number) => hash01(k, channel, 977);
		// Even steps of the golden angle spread the blades, and a small shift breaks the spiral.
		const out = TURF_RADIUS * Math.sqrt((k + 0.5) / blades);
		const round = k * 2.399963;
		const x = Math.cos(round) * out + (own(1) - 0.5) * 0.05;
		const z = Math.sin(round) * out + (own(2) - 0.5) * 0.05;
		const high = TURF_HEIGHT * (0.5 + 0.5 * own(3));
		const wide = (0.0042 + 0.0034 * own(4)) * wider;
		const way = own(5) * Math.PI * 2;
		const [cos, sin] = [Math.cos(way), Math.sin(way)];
		const reach = high * (0.35 + 0.75 * own(6));
		const color = (
			own(7) < DRY_BLADES ? BLADES[BLADES.length - 1] : BLADES[Math.floor(own(8) * 4)]
		) as Color;
		const at = (t: number, side: number): [number, number, number] => [
			x + cos * reach * t * t - sin * side * wide * 0.5,
			high * t * (1.25 - 0.25 * t),
			z + sin * reach * t * t + cos * side * wide * 0.5,
		];
		const first = b.colors.length;
		if (level === 0) {
			quad(b, at(0, -1), at(0, 1), at(0.55, 0.85), at(0.55, -0.85), color);
			triangle(b, at(0.55, -0.85), at(0.55, 0.85), at(1, 0), tone(color, 1.12));
		} else triangle(b, at(0, -1.2), at(0, 1.2), at(1, 0), color);
		// A blade leaves the ground in the ground's own color, a little shaded by its neighbors.
		for (const corner of [0, 1]) {
			b.colors[first + corner * 3] = 0.8;
			b.colors[first + corner * 3 + 1] = 0.8;
			b.colors[first + corner * 3 + 2] = 0.8;
		}
	}
	return b;
}

/** A daisy patch's levels: its long blades and its flowers, how much wider they stand, and the error. */
const DAISY_LEVELS = [
	{ blades: 90, flowers: 7, wider: 1, error: 0 },
	{ blades: 34, flowers: 7, wider: 2, error: 0.01 },
	{ blades: 12, flowers: 5, wider: 3.4, error: 0.025 },
] as const;
export const DAISY_ERRORS = DAISY_LEVELS.map(({ error }) => error);
/** The height of a daisy patch's tallest blade, in meters. */
const DAISY_HEIGHT = 0.13;
/** The linear colors of a long blade, of a daisy's petals and of its middle. */
const LONG_BLADE: Color = [0.105, 0.17, 0.045];
const PETAL: Color = [0.78, 0.78, 0.74];
/** The petals of a daisy near the camera. */
const DAISY_PETALS = 9;
const DAISY_EYE: Color = [0.62, 0.36, 0.03];

/** A small patch that the mower left: longer blades, and a few daisies that face the sky. */
export function daisies(level: number): Build {
	const { blades, flowers, wider } = DAISY_LEVELS[level] as (typeof DAISY_LEVELS)[number];
	const b = build();
	for (let k = 0; k < blades; k++) {
		const own = (channel: number) => hash01(k, channel, 1201);
		const out = 0.3 * Math.sqrt(own(1));
		const [x, z] = [Math.cos(k * 2.399963) * out, Math.sin(k * 2.399963) * out];
		const high = DAISY_HEIGHT * (0.45 + 0.55 * own(2)) * (1 - 0.9 * out);
		const [cos, sin] = [Math.cos(own(3) * 6.3), Math.sin(own(3) * 6.3)];
		const [wide, reach] = [0.0022 * wider, high * (0.25 + 0.6 * own(4))];
		triangle(
			b,
			[x + sin * wide, 0, z - cos * wide],
			[x - sin * wide, 0, z + cos * wide],
			[x + cos * reach, high, z + sin * reach],
			tone(LONG_BLADE, 0.8 + 0.6 * own(5)),
		);
	}
	for (let k = 0; k < flowers; k++) {
		const own = (channel: number) => hash01(k, channel, 1301);
		const [out, way] = [0.32 * Math.sqrt(own(1)), own(2) * Math.PI * 2];
		const [x, z] = [Math.cos(way) * out, Math.sin(way) * out];
		const [high, wide] = [0.045 + 0.04 * own(3), 0.011 + 0.004 * own(4)];
		const petals = tone(PETAL, 0.85 + 0.15 * own(5));
		if (level === 0)
			for (let q = 0; q < DAISY_PETALS; q++) {
				const a = way + (q / DAISY_PETALS) * Math.PI * 2;
				const at = (turn: number, out: number, up: number) =>
					[x + Math.cos(a + turn) * out, high + up, z + Math.sin(a + turn) * out] as const;
				triangle(b, at(0, 0, 0.001), at(0.27, wide, 0.002), at(-0.27, wide, -0.001), petals);
			}
		else
			quad(
				b,
				[x - wide, high, z],
				[x, high + 0.004, z + wide],
				[x + wide, high, z],
				[x, high - 0.004, z - wide],
				petals,
			);
		const eye = wide * 0.36;
		if (level === 0)
			quad(
				b,
				[x - eye, high + 0.003, z - eye],
				[x - eye, high + 0.003, z + eye],
				[x + eye, high + 0.003, z + eye],
				[x + eye, high + 0.003, z - eye],
				DAISY_EYE,
			);
	}
	return b;
}

/** The steps of a 16-bit number, and the size of the box that a pad's vertices are counted in. */
const STEPS = 65535;
const TURF_BOX = 1.2;
/** The scale and the corner, in meters, that take a pad's vertices back to their places. */
export const TURF_SCALE = TURF_BOX / STEPS;
export const TURF_CORNER = -TURF_BOX / 2;
/** The brightest share of the ground's color that a blade holds. Bytes store the shares below it. */
export const TURF_BRIGHTEST = 2.6;

/**
 * A pad's vertices in the layout that the plants' files give their wood, so the blades draw with the
 * shaders that the wood already has. Places are 16-bit steps from the box's corner, and the second
 * texture coordinate holds how far each vertex sways, by its height.
 */
export function packTurf({ positions, colors, indices }: Build): MeshArrays {
	const count = positions.length / 3;
	const at = (vertex: number, axis: number) => positions[vertex * 3 + axis] as number;
	const places = new Uint16Array(count * 3);
	const sways = new Uint16Array(count * 2);
	for (let v = 0; v < count; v++) {
		for (const [axis, corner] of [TURF_CORNER, 0, TURF_CORNER].entries())
			places[v * 3 + axis] = Math.round((at(v, axis) - corner) / TURF_SCALE);
		sways[v * 2] = Math.round(Math.min(1, at(v, 1) / TURF_HEIGHT) * STEPS);
	}
	const normals = new Int8Array(count * 3);
	for (let k = 0; k < indices.length; k += 3) {
		const [a, b, c] = [indices[k], indices[k + 1], indices[k + 2]] as [number, number, number];
		const [ux, uy, uz] = [0, 1, 2].map((n) => at(b, n) - at(a, n)) as [number, number, number];
		const [vx, vy, vz] = [0, 1, 2].map((n) => at(c, n) - at(a, n)) as [number, number, number];
		const face = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
		// Each blade turns most of its light toward the sky, as the lawn under it does, so a pad reads as
		// one soft surface and no blade that faces away shows as a dark speck.
		const side = Math.sign(face[1] || 1) / (Math.hypot(...face) || 1);
		const normal = [face[0] * side * 0.45, face[1] * side * 0.45 + 1, face[2] * side * 0.45];
		const long = Math.hypot(...normal);
		for (const vertex of [a, b, c])
			for (const [axis, n] of normal.entries())
				normals[vertex * 3 + axis] = Math.round((n / long) * 127);
	}
	return {
		positions: places,
		normals,
		uvs: new Float32Array(count * 2),
		uvs1: { array: sways, normalized: true },
		colors: Uint8Array.from(colors, (part) => Math.round((part / TURF_BRIGHTEST) * 255)),
		indices,
	};
}
