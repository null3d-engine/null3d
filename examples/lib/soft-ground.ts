// Fresh snow and dry sand for a demo's ground, with the marks that feet and wheels press into it. The
// drifts, the wind's ripples and the grains come from noise, so the ground never repeats, and each
// one fades out where it gets finer than a pixel. The ground is one level square, larger than the
// square that takes the marks.
import type { SketchContext } from '@null3d/engine';
import type { GroundMarks } from '../addons/ground-marks/index';

const wgsl = /* wgsl */ `
#import null3d::cover::{cover_marked}
#import null3d::noise::{value2, value3}

struct Uniforms {
    // The square that takes marks: its middle in x and z, its side in meters, and the
    // layer of the newest map.
    square: vec4f,
    // The color of the ground that a mark packs down.
    packed: vec3f,
    // How high the drifts and the ripples stand, in meters, and how far apart the ripples are.
    drift: f32,
    ripple: f32,
    apart: f32,
    // How rough the grains read, and how many of them flash in the light.
    grain: f32,
    glint: f32,
}

var marks: texture_2d_array<f32>;

/// The height of the loose ground at a place, without its grains.
fn ground_height(p: vec2f, sharp: f32) -> f32 {
    let bend = value2(p * 0.55) * 5.0 + value2(p * 2.1 + 7.0) * 1.6;
    let wave = sin((p.x * 0.82 + p.y * 0.57) * 6.2832 / material.apart + bend);
    let calm = smoothstep(0.25, 0.7, value2(p * 0.23 + 3.0));
    let ridge = 0.5 * wave + 0.25 * abs(wave);
    return material.drift * (value2(p * 0.7) + 0.4 * value2(p * 2.3)) + material.ripple * ridge * calm * sharp;
}

/// How much lower than its level the ground lies in the marks, in meters. A rim counts below zero.
fn mark_depth(p: vec2f) -> f32 {
    let share = (p - material.square.xy) / material.square.z + 0.5;
    if (any(share <= vec2f(0.0)) || any(share >= vec2f(1.0))) { return 0.0; }
    let state = textureSampleLevel(marks, marksSampler, share, i32(material.square.w + 0.5), 0.0);
    return state.r - state.g;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let wide = max(length(fwidth(p)), 1e-4);
    let sharp = 1.0 - smoothstep(0.25, 0.6, wide / material.apart);
    let step = 0.012 + wide * 0.5;
    let here = ground_height(p, sharp);
    let slope = vec2f(
        ground_height(p + vec2f(step, 0.0), sharp) - here,
        ground_height(p + vec2f(0.0, step), sharp) - here,
    ) / step;
    // The grains tilt the light a little, each on its own.
    let fine = 1.0 - smoothstep(0.002, 0.012, wide);
    let grains = vec2f(value2(p * 210.0), value2(p * 210.0 + 31.0)) - 0.5;
    let lumps = vec2f(value2(p * 38.0), value2(p * 38.0 + 17.0)) - 0.5;
    let lumpy = 1.0 - smoothstep(0.01, 0.05, wide);
    let tilt = slope + material.grain * (0.5 * grains * fine + 0.35 * lumps * lumpy);
    var normal = normalize(vec3f(-tilt.x, 1.0, -tilt.y));
    // The marks: the slope of their walls, the shade on their floors and the packed ground in them.
    let reach = max(material.square.z / f32(textureDimensions(marks).x), wide * 0.6);
    let depth = mark_depth(p);
    let beside = vec4f(
        mark_depth(p + vec2f(reach, 0.0)), mark_depth(p - vec2f(reach, 0.0)),
        mark_depth(p + vec2f(0.0, reach)), mark_depth(p - vec2f(0.0, reach)),
    );
    normal = cover_marked(normal, beside, reach);
    let pressed = smoothstep(0.004, 0.03, depth);
    s.baseColor = mix(s.baseColor, material.packed, pressed);
    s.baseColor *= 0.93 + 0.14 * value2(p * 1.3);
    s.occlusion = 1.0 - 0.55 * smoothstep(0.0, 0.05, depth);
    s.occlusionDirect = 0.6;
    // A few grains face the eye and flash.
    if (material.glint > 0.0 && fine > 0.0) {
        let spark = value3(vec3f(p * 160.0, dot(input.viewDirection, vec3f(9.0, 7.0, 11.0))));
        s.roughness = mix(s.roughness, 0.12, material.glint * fine * smoothstep(0.93, 0.97, spark));
    }
    s.normal = normal;
    s.diffuseNormal = normal;
    s.ambientNormal = normal;
    return s;
}
`;

/** The looks of the two grounds. */
const LOOKS = {
	snow: {
		color: [0.82, 0.86, 0.92],
		roughness: 0.62,
		packed: [0.7, 0.77, 0.88],
		drift: 0.09,
		ripple: 0.006,
		apart: 0.42,
		grain: 0.34,
		glint: 1,
	},
	sand: {
		color: [0.5, 0.37, 0.235],
		roughness: 0.95,
		packed: [0.37, 0.265, 0.165],
		drift: 0.05,
		ripple: 0.011,
		apart: 0.13,
		grain: 0.5,
		glint: 0,
	},
} as const;

/** Makes the ground's material, which reads the marks of `marks`. */
export function softGround(
	{ materials }: Pick<SketchContext, 'materials'>,
	kind: keyof typeof LOOKS,
	marks: GroundMarks,
) {
	const { color, roughness, packed, ...look } = LOOKS[kind];
	return materials.shader({
		wgsl,
		color: [...color],
		roughness,
		uniforms: { square: [...marks.square], packed: [...packed], ...look },
		textures: { marks: marks.texture },
	});
}
