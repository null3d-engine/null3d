// The water of the square's fountain. The upper bowl overflows its lip in thin streams that fall
// into the basin, and rings run out over the water from where each one lands. The surfaces are
// opaque: each pixel bends its view ray at the rippled surface and paints the stone floor or wall
// that the ray meets, dimmed by the water on the way. The sky's reflection comes with the lighting.
import type { SketchContext } from '@null3d/engine';
import { FOUNTAIN_WATER } from './ground';
import { type Build, build, finish, ring } from './kit';

/** The streams that fall from the bowl's lip, evenly around it. */
export const STREAMS = 10;
/** How far past the bowl's own radius its lip reaches, and how far out from there a stream lands, in meters. */
const LIP = 0.17;
const THROW = 0.3;
/** The steps down each stream, and its half width at the lip and at the water, in meters. */
const STEPS = 8;
const WIDE = [0.05, 0.03] as const;
/** The water's depth in the basin and in the bowl, in meters. */
const DEPTH = { basin: 0.45, bowl: 0.2 } as const;

const WATER = /* wgsl */ `
#import null3d::noise::{random2, value2}

struct Uniforms {
    // The water's middle in the world, its radius and its depth, in meters.
    middle: vec2f,
    radius: f32,
    depth: f32,
    // How many streams land in the water, evenly around the middle, and how far out.
    streams: f32,
    landing: f32,
    time: f32,
}
/// The bright net that the ripples throw on the floor, from 0 to 1.
fn caustics(p: vec2f, time: f32) -> f32 {
    let bend = vec2f(value2(p * 2.3 + time * 0.35), value2(p * 2.3 + 17.0 - time * 0.3));
    let q = p * 3.4 + bend * 1.6;
    let a = 1.0 - abs(2.0 * value2(q + vec2f(time * 0.45, 0.0)) - 1.0);
    let b = 1.0 - abs(2.0 * value2(q * 1.3 + vec2f(9.0, -time * 0.4)) - 1.0);
    return pow(a * b, 5.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz - material.middle;
    let time = material.time;
    // One pixel's width on the water, which fades each wave out before it is too fine to draw.
    let pixel = max(length(dpdx(input.relativePosition)), length(dpdy(input.relativePosition)));

    // Rings run out from each landing and die away over a meter or so.
    var slope = vec2f(0.0);
    var foam = 0.0;
    for (var k = 0.0; k < material.streams; k += 1.0) {
        let turn = 6.2831853 * k / material.streams;
        let away = p - vec2f(sin(turn), cos(turn)) * material.landing;
        let far = max(length(away), 1e-3);
        let out = away / far;
        let fine = cos(far * 34.0 - time * 11.0 + k * 1.7) * exp(-far * 2.1) * (1.0 - smoothstep(0.03, 0.09, pixel));
        let wide = cos(far * 13.0 - time * 6.0 + k * 2.9) * exp(-far * 1.1) * (1.0 - smoothstep(0.08, 0.24, pixel));
        slope += out * (0.34 * fine + 0.15 * wide);
        // Broken foam boils at the foot, and thins into flecks that drift out on the rings.
        let boil = value2(away * 30.0 - out * time * 3.0 + k * 7.0);
        foam = max(foam, 1.0 - smoothstep(0.05, 0.2, far + 0.11 * boil));
        let flecks = smoothstep(0.62, 0.8, value2(away * 21.0 - out * time * 1.6 + k * 3.0));
        foam = max(foam, 0.7 * flecks * (1.0 - smoothstep(0.16, 0.44, far)) * (1.0 - smoothstep(0.02, 0.07, pixel)));
    }
    // A faint chop covers the whole surface.
    let chop = vec2f(value2(p * 5.0 + time * 0.6), value2(p * 5.0 + 23.0 - time * 0.5)) - 0.5;
    slope += chop * 0.1 * (1.0 - smoothstep(0.05, 0.2, pixel));
    let normal = normalize(vec3f(-slope.x, 1.0, -slope.y));

    // The view ray bends into the water and meets the floor, or the wall before it.
    let ray = refract(-input.viewDirection, normal, 0.75);
    let down = max(-ray.y, 0.2);
    var reach = material.depth / down;
    let floorAt = p + ray.xz * reach;
    let over = length(floorAt) - material.radius;
    let wall = smoothstep(-0.04, 0.03, over);
    reach = mix(reach, max(reach - over / max(length(ray.xz), 0.05), 0.0), wall);
    let bed = p + ray.xz * reach;

    // Pale stone slabs lie in rings, with joints between them and a film of algae near the wall.
    let out = length(bed);
    let course = out * 1.9;
    let around = atan2(bed.x, bed.y) * 0.15915494 * floor(max(course, 1.0)) * 6.0 + 0.5 * floor(course);
    let joint = 1.0 - smoothstep(0.44, 0.49, max(abs(fract(course) - 0.5), abs(fract(around) - 0.5)));
    let grain = 0.72 + 0.35 * value2(bed * 9.0) + 0.2 * (value2(bed * 31.0) - 0.5) + 0.16 * random2(vec2f(floor(course), floor(around)));
    var stone = vec3f(0.43, 0.4, 0.31) * grain * mix(0.55, 1.0, joint);
    let algae = smoothstep(0.55, 1.05, out / material.radius + 0.3 * (value2(bed * 2.7) - 0.5));
    stone = mix(stone, stone * vec3f(0.45, 0.62, 0.42), 0.65 * algae);
    stone = mix(stone, vec3f(0.13, 0.14, 0.1) * grain, wall);
    stone *= 1.0 + 1.5 * caustics(bed, time) * (1.0 - wall) * (1.0 - smoothstep(0.05, 0.25, pixel));
    // Light goes down to the floor and up to the eye, and loses its red on the way.
    let gone = exp(-(reach + material.depth) * vec3f(0.3, 0.09, 0.08));

    s.baseColor = mix(stone * gone, vec3f(0.8, 0.83, 0.82), 0.85 * foam);
    s.roughness = mix(0.05, 0.6, foam);
    s.normal = normal;
    s.diffuseNormal = vec3f(0.0, 1.0, 0.0);
    s.ambientNormal = vec3f(0.0, 1.0, 0.0);
    return s;
}
`;

const STREAM = /* wgsl */ `
#import null3d::noise::{value2}

struct Uniforms {
    time: f32,
}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // Strands of water race down the stream and break into drops near its end.
    let fall = input.uv.y;
    let run = vec2f(input.uv.x * 3.0, fall * 7.0 - material.time * 9.0 * (0.5 + fall * 0.1));
    let strand = 0.65 * value2(run) + 0.35 * value2(run * 3.1);
    let side = 1.0 - pow(abs(fract(input.uv.x) * 2.0 - 1.0), 2.0);
    s.alpha = clamp(side * smoothstep(0.12 + 0.3 * fall, 0.75, strand + 0.25) * 0.75, 0.0, 1.0);
    s.baseColor = vec3f(0.72, 0.78, 0.8);
    s.roughness = 0.12;
    return s;
}
`;

/**
 * Stains the bowl's stone under its lip, where the water leaves: each stream has a pale crust of lime
 * down its middle and a dark, damp edge on both sides. `inside` picks the stone by its height and its
 * distance from the fountain's middle.
 */
export function stainStreams(b: Build, inside: (radius: number, y: number) => boolean): void {
	for (let k = 0; k < b.positions.length / 3; k++) {
		const [px, py, pz] = [b.positions[k * 3], b.positions[k * 3 + 1], b.positions[k * 3 + 2]] as [
			number,
			number,
			number,
		];
		const [dx, dz] = [px - FOUNTAIN_WATER.x, pz - FOUNTAIN_WATER.z];
		if (!inside(Math.hypot(dx, dz), py)) continue;
		const share = (Math.atan2(dx, dz) / (Math.PI * 2)) * STREAMS;
		const apart = Math.abs(share - Math.round(share));
		const stain =
			apart < 0.04 ? [1.12, 1.14, 1.16] : apart < 0.21 ? [0.5, 0.52, 0.44] : [0.86, 0.86, 0.82];
		for (let c = 0; c < 3; c++)
			b.colors[k * 3 + c] = (b.colors[k * 3 + c] as number) * (stain[c] as number);
	}
}

/** One stream as two crossed ribbons that fall in a thrown stone's arc. */
function stream(b: Build, turn: number, from: number, to: number, fall: number, id: number): void {
	const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
	for (const [ax, az] of [
		[cos, -sin],
		[sin, cos],
	] as const) {
		const at = b.positions.length / 3;
		for (let k = 0; k <= STEPS; k++) {
			const t = k / STEPS;
			const r = from + (to - from) * Math.sqrt(t);
			const y = fall * (1 - t);
			const half = WIDE[0] + (WIDE[1] - WIDE[0]) * t;
			b.positions.push(sin * r - ax * half, y, cos * r - az * half);
			b.positions.push(sin * r + ax * half, y, cos * r + az * half);
			b.colors.push(1, 1, 1, 1, 1, 1);
			b.uvs.push(id, t * fall, id + 0.999, t * fall);
			if (k === STEPS) break;
			const p = at + k * 2;
			b.indices.push(p, p + 2, p + 3, p, p + 3, p + 1);
		}
	}
}

/** The fountain's water over a square whose paving lies at `top`. `update` moves it to a time in seconds. */
export function createFountain(
	{ scene, geometry, materials }: SketchContext,
	top: number,
	sides: number,
): { update(time: number): void } {
	const { x, z, basin, basinAbove, bowl, bowlAbove } = FOUNTAIN_WATER;
	const landing = bowl + LIP + THROW;
	const surfaces = [
		{ radius: basin, above: basinAbove, depth: DEPTH.basin, streams: STREAMS, landing },
		{ radius: bowl, above: bowlAbove, depth: DEPTH.bowl, streams: 1, landing: 0 },
	].map(({ radius, above, depth, streams, landing }) => {
		const disc = build();
		ring(disc, x, z, radius, top + above, 0, top + above, sides, [1, 1, 1]);
		const material = materials.shader({
			wgsl: WATER,
			roughness: 0.05,
			uniforms: { middle: [x, z], radius, depth, streams, landing, time: 0 },
		});
		scene.createMesh({
			mesh: geometry.fromArrays(finish(disc)),
			material,
			receiveShadows: true,
			castShadows: false,
		});
		return material;
	});
	const falls = build();
	for (let k = 0; k < STREAMS; k++)
		stream(falls, (k / STREAMS) * Math.PI * 2, bowl + LIP, landing, bowlAbove - basinAbove, k);
	const falling = materials.shader({
		wgsl: STREAM,
		alphaMode: 'blend',
		depthWrite: false,
		doubleSided: true,
		forceSinglePass: true,
		uniforms: { time: 0 },
	});
	scene.createMesh({
		mesh: geometry.fromArrays(finish(falls)),
		material: falling,
		position: [x, top + basinAbove, z],
		receiveShadows: true,
		castShadows: false,
	});
	return {
		update(time) {
			for (const material of surfaces) material.setUniform('time', time);
			falling.setUniform('time', time);
		},
	};
}
