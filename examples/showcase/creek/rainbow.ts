// The rainbow in the falls' spray. Drops send the sun back in a ring about the point opposite the
// sun, about 42 degrees out from it, and in a fainter ring outside that with its colors reversed. So
// the bow belongs to the eye and the sun, and moves with the camera. It shows only where the view
// crosses spray that the sun reaches: a box round each fall walks the view ray through the spray and
// adds the light that comes back. A fall whose spray lies nowhere near either ring draws nothing.
import type { Camera, MeshArrays, SketchContext } from '@null3d/engine';
import { EFFECT_LAYER } from '../../lib/layers';
import { fallFoot } from './clouds';
import { bearingOf, CLOUD_TOP, FALL, LIPS, rimRadius, streamHalf, streamZ, WATER } from './land';

/**
 * The rings, in degrees from the point opposite the sun, in red, green and blue: the middle of each
 * color, and how wide it spreads, which takes in the width of the sun's own disc. The second ring
 * turns its colors round and spreads wider, and has the given share of the first one's light.
 */
export const BOW = {
	first: [42.2, 41.4, 40.6],
	firstWidth: 0.62,
	second: [50.6, 51.9, 53.4],
	secondWidth: 1.05,
	secondShare: 0.24,
	/** The faint white light that the drops send back inside the first ring, as a share of its own. */
	inside: 0.07,
} as const;

/**
 * The spray round a fall, in meters: how far it reaches out from the column and past its sides, how
 * far over the lip and under the cloud's tops it is followed, and how much of the sun's light a meter
 * of the densest spray sends back at the ring's brightest.
 */
const SPRAY = { out: 7.5, back: 2, beside: 5, over: 1, under: 1, gain: 0.07 } as const;

const DEGREES = 180 / Math.PI;

/**
 * True when some direction at most `reach` radians round a view direction can meet a ring, for an
 * angle in radians between that direction and the point opposite the sun.
 */
export function bowMeets(angle: number, reach: number): boolean {
	const spread = 3 * BOW.secondWidth;
	const from = (angle - reach) * DEGREES;
	const to = (angle + reach) * DEGREES;
	return to > BOW.first[2] - spread && from < BOW.second[2] + spread;
}

const bowWgsl = /* wgsl */ `
#import null3d::noise::{value3}

struct Uniforms {
    /// The spray's box: its middle, and half its size along the fall's own axes: out, up and across.
    middle: vec3f,
    gain: f32,
    half: vec3f,
    /// Half the fall's width.
    wide: f32,
    /// The fall's level way out from its lip.
    out: vec2f,
    /// How far out of the box's middle the column leaves the lip and meets the cloud.
    column: vec2f,
    /// The heights of the lip and of the cloud's tops.
    levels: vec2f,
    /// The light of the second ring and of the disc inside the first, as shares of the first's.
    shares: vec2f,
    toward: vec3f,
    /// The rim's radius beside the fall.
    rim: f32,
    sun: vec3f,
    /// Each ring's middles for red, green and blue, and its colors' width, in degrees.
    first: vec4f,
    second: vec4f,
}

const STEPS: i32 = 10;
/// The distances from the eye, in meters, over which the spray starts to show a bow. The drops close by
/// stand too far apart, and a bow over the near water would read as a stain on it.
const NEAR: vec2f = vec2f(7.0, 14.0);
/// How far past the lip a view from above starts to meet the spray under it, and sees all of it, in meters.
const EDGE: vec2f = vec2f(0.4, 1.6);

/// How thick the spray is at a point, from 0 to 1: thin beside the lip, wide and dense at the foot,
/// in clouds that drift down and out with the water.
fn spray(p: vec3f) -> f32 {
    let rel = p - material.middle;
    let out = dot(rel.xz, material.out);
    let across = dot(rel.xz, vec2f(-material.out.y, material.out.x));
    let fallen = saturate((material.levels.x - p.y) / (material.levels.x - material.levels.y));
    let away = (out - mix(material.column.x, material.column.y, fallen)) / (0.7 + 2.3 * fallen);
    let beside = across / (material.wide * 0.8 + 1.8 * fallen);
    let body = exp(-away * away - beside * beside) * mix(0.12, 1.0, fallen);
    // The falling sheet shades the narrow gap between itself and the rock.
    let front = smoothstep(-1.2, 0.0, away);
    let level = smoothstep(-0.6, 1.6, p.y - material.levels.y) * (1.0 - smoothstep(-0.2, 0.8, p.y - material.levels.x));
    let drift = p + vec3f(-material.out.x, 1.6, -material.out.y) * frame.time;
    let puffs = 0.65 * value3(drift * 0.55) + 0.35 * value3(drift * 1.7 + 11.0);
    return body * front * level * smoothstep(0.2, 0.75, puffs);
}

/// How much of the sun reaches a point beside the cliff: the rock is a drum as high as the lip.
fn sunlit(p: vec3f) -> f32 {
    let way = material.toward;
    let level = max(dot(way.xz, way.xz), 1e-4);
    let nearest = -dot(p.xz, way.xz) / level;
    let miss = length(p.xz + way.xz * max(nearest, 0.0));
    let radius = material.rim;
    // The height at which the ray toward the sun comes to the rock.
    let enters = max(nearest - sqrt(max(radius * radius - miss * miss, 0.0) / level), 0.0);
    let clears = smoothstep(-0.8, 1.2, p.y + way.y * enters - material.levels.x);
    return max(clears, smoothstep(radius - 0.8, radius + 0.8, miss));
}

fn ring(angle: f32, colors: vec4f) -> vec3f {
    let off = (vec3f(angle) - colors.xyz) / colors.w;
    return exp(-off * off);
}

fn unlit(input: SurfaceInput) -> vec4f {
    let dir = normalize(input.relativePosition);
    let angle = degrees(acos(clamp(-dot(dir, material.toward), -1.0, 1.0)));
    var bow = ring(angle, material.first)
        + material.shares.x * ring(angle, material.second);
    bow += material.shares.y * (1.0 - smoothstep(material.first.z - 6.0, material.first.x, angle)) * smoothstep(20.0, 40.0, angle);
    if (max(bow.r, max(bow.g, bow.b)) < 0.002) {
        return vec4f(0.0);
    }
    // The stretch of the view ray inside the box, up to the solid surface behind it.
    let eye = input.worldPosition - input.relativePosition - material.middle;
    let across = vec2f(-material.out.y, material.out.x);
    let at = vec3f(dot(eye.xz, material.out), eye.y, dot(eye.xz, across));
    let raw = vec3f(dot(dir.xz, material.out), dir.y, dot(dir.xz, across));
    let along = select(raw, vec3f(1e-5), abs(raw) < vec3f(1e-5));
    let a = (-material.half - at) / along;
    let b = (material.half - at) / along;
    let near = min(a, b);
    let far = max(a, b);
    let start = max(max(near.x, max(near.y, near.z)), 0.0);
    let ahead = -(camera.view * vec4f(dir, 0.0)).z;
    let solid = sceneDistance(input.fragCoord.xy / frame.resolution) / max(ahead, 0.05);
    var end = min(min(far.x, min(far.y, far.z)), solid);
    // The creek's surface runs up to the lip and hides the spray below it from an eye above. Its edge is
    // uneven and the water bends over it, so the spray sets in softly past the lip.
    let level = material.levels.x - material.middle.y;
    let sinks = (level - at.y) / along.y;
    if (sinks > 0.0 && at.y > level) {
        let past = at.x + sinks * along.x - material.column.x;
        end = mix(min(end, sinks), end, smoothstep(EDGE.x, EDGE.y, past));
    }
    if (end <= start) {
        return vec4f(0.0);
    }
    let step = (end - start) / f32(STEPS);
    let origin = eye + material.middle;
    var sent = 0.0;
    for (var k = 0; k < STEPS; k++) {
        let away = start + (f32(k) + 0.5) * step;
        let p = origin + dir * away;
        let thick = spray(p) * smoothstep(NEAR.x, NEAR.y, away);
        if (thick > 0.004) {
            sent += thick * sunlit(p);
        }
    }
    // Deep spray hides its own far drops, so the light grows ever slower with the depth.
    let light = 1.0 - exp(-material.gain * sent * step);
    return vec4f(bow * material.sun * light, 1.0);
}
`;

/** The twelve triangles of a box whose faces look inward, so it still draws with the eye inside it. */
function insideBox(half: readonly [number, number, number]): MeshArrays {
	const positions = new Float32Array(24);
	for (let k = 0; k < 8; k++)
		positions.set(
			half.map((size, axis) => ((k >> axis) & 1 ? size : -size)),
			k * 3,
		);
	const indices = new Uint32Array([
		0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 2, 3, 0, 3, 1, 4, 5,
		7, 4, 7, 6,
	]);
	// The material's vertex layout holds texture coordinates, which its shader leaves unread.
	return { positions, indices, uvs: new Float32Array(16), computeNormals: true };
}

/** The falls' rainbows. */
export interface Rainbow {
	/** Follows the eye and the sun; `day` is how much of the main light is the sun's, from 0 to 1. */
	update(
		light: { readonly toward: readonly number[]; readonly color: readonly number[] },
		day: number,
	): void;
}

/** Makes the bow of each fall. */
export function createRainbow(ctx: SketchContext, camera: Camera): Rainbow {
	const { scene, geometry, materials } = ctx;
	const bows = [LIPS.west, LIPS.east].map((x) => {
		const lip = [x, streamZ(x)] as const;
		const foot = fallFoot(x);
		const run = Math.hypot(foot[0] - lip[0], foot[1] - lip[1]);
		const out = [(foot[0] - lip[0]) / run, (foot[1] - lip[1]) / run] as const;
		const halfWidth = streamHalf(x) * FALL.width;
		const top = WATER + SPRAY.over;
		const bottom = CLOUD_TOP - SPRAY.under;
		const half = [
			(SPRAY.out + SPRAY.back) / 2,
			(top - bottom) / 2,
			halfWidth + SPRAY.beside,
		] as const;
		const past = (SPRAY.out - SPRAY.back) / 2;
		const middle = [lip[0] + out[0] * past, (top + bottom) / 2, lip[1] + out[1] * past] as const;
		const material = materials.shader({
			wgsl: bowWgsl,
			fog: false,
			alphaMode: 'blend',
			blending: 'additive',
			depthWrite: false,
			depthTest: false,
			sceneInputs: ['sceneDepth'],
			uniforms: {
				middle: [...middle] as [number, number, number],
				half: [...half] as [number, number, number],
				out: [...out] as [number, number],
				column: [-past, run - past],
				levels: [WATER, CLOUD_TOP],
				wide: halfWidth,
				rim: rimRadius(bearingOf(...lip)),
				toward: [0, 1, 0],
				sun: [0, 0, 0],
				first: [...BOW.first, BOW.firstWidth],
				second: [...BOW.second, BOW.secondWidth],
				shares: [BOW.secondShare, BOW.inside],
				gain: SPRAY.gain,
			},
		});
		const mesh = scene.createMesh({
			mesh: geometry.fromArrays(insideBox(half)),
			material,
			position: [...middle] as [number, number, number],
			// The water's reflection leaves the bow out, since the mirrored eye has a bow of its own.
			layers: EFFECT_LAYER,
			castShadows: false,
			receiveShadows: false,
		});
		// The box's own axes run out from the lip, up, and across the fall.
		const turn = Math.atan2(-out[1], out[0]) / 2;
		mesh.setRotation(0, Math.sin(turn), 0, Math.cos(turn));
		mesh.setRenderOrder(10);
		mesh.setVisible(false);
		return { material, mesh, middle, radius: Math.hypot(...half), shown: false };
	});
	const eye = new Float32Array(3);
	// The sun, kept and written in place, so a frame allocates nothing.
	const lit = {
		toward: [0, 1, 0] as [number, number, number],
		sun: [0, 0, 0] as [number, number, number],
	};
	return {
		update({ toward, color }, day) {
			camera.getPosition(eye);
			for (let c = 0; c < 3; c++) {
				lit.toward[c] = toward[c] as number;
				lit.sun[c] = (color[c] as number) * day;
			}
			const bright = Math.max(lit.sun[0], lit.sun[1], lit.sun[2]) > 0.01 && lit.toward[1] > 0;
			for (const bow of bows) {
				const x = bow.middle[0] - (eye[0] as number);
				const y = bow.middle[1] - (eye[1] as number);
				const z = bow.middle[2] - (eye[2] as number);
				const far = Math.hypot(x, y, z);
				const behind = -(x * lit.toward[0] + y * lit.toward[1] + z * lit.toward[2]) / far;
				const shown =
					bright &&
					(far <= bow.radius ||
						bowMeets(Math.acos(Math.min(1, Math.max(-1, behind))), Math.asin(bow.radius / far)));
				if (shown !== bow.shown) {
					bow.mesh.setVisible(shown);
					bow.shown = shown;
				}
				if (shown) bow.material.set(lit);
			}
		},
	};
}
