// The scanned surfaces that the island's town shares: plaster, rubble, roof tiles, cobbles, asphalt,
// limestone, painted and bare boards, flagstones and soil. Two texture arrays hold them, one layer
// each: a color with its occlusion, and the normal with the roughness and the occlusion. One shader
// draws them all, so every wall, roof and street of the town shares its textures.
//
// The scans keep their own detail, while the mesh's vertex colors and each copy's color set the
// tone, so the same plaster serves a white house and an ochre one.
import type { LoadTextureOptions, Material, SketchContext, Texture } from '@null3d/engine';
import { sampleUrl } from '../../lib/samples';

/** The two arrays of the town's scanned surfaces. */
export interface TownScans {
	readonly color: Texture;
	readonly detail: Texture;
}

/** The files of the two arrays. */
export const SCAN_FILES = [
	sampleUrl('sources/materials/island-town/town-color.ktx2'),
	sampleUrl('sources/materials/island-town/town-detail.ktx2'),
] as const;

/** Loads the town's scanned surfaces. */
export async function loadTownScans(
	{ assets }: Pick<SketchContext, 'assets'>,
	load?: Pick<LoadTextureOptions, 'group' | 'progressive'>,
): Promise<TownScans> {
	const tiled = { ...load, wrap: 'repeat', anisotropy: 8 } as const;
	const [color, detail] = await Promise.all([
		assets.loadTexture(SCAN_FILES[0], tiled),
		assets.loadTexture(SCAN_FILES[1], tiled),
	]);
	return { color, detail };
}

/**
 * Each surface: its layer in the arrays, the meters that one repeat covers, and the scan's mean
 * linear color, which turns the scan into a share about one.
 */
const SCANS = {
	plaster: { layer: 0, tile: 2, mean: [0.68, 0.651, 0.629] },
	rubble: { layer: 1, tile: 2, mean: [0.376, 0.243, 0.136] },
	tile: { layer: 2, tile: 2.5, mean: [0.311, 0.086, 0.026] },
	cobble: { layer: 3, tile: 1.8, mean: [0.211, 0.193, 0.165] },
	asphalt: { layer: 4, tile: 3, mean: [0.107, 0.106, 0.093] },
	limestone: { layer: 5, tile: 3, mean: [0.227, 0.158, 0.092] },
	paint: { layer: 6, tile: 1.6, mean: [0.221, 0.195, 0.14] },
	boards: { layer: 7, tile: 2, mean: [0.082, 0.058, 0.044] },
	flags: { layer: 8, tile: 2.12, mean: [0.312, 0.222, 0.15] },
	soil: { layer: 9, tile: 2, mean: [0.29, 0.246, 0.118] },
} as const;

/** The name of one of the town's scanned surfaces. */
export type ScanName = keyof typeof SCANS;

const TOWN_SURFACE = /* wgsl */ `
#import null3d::noise::{value2, value3}

struct Uniforms {
    // The scan's layer, and the repeats that a meter holds.
    layer: f32,
    repeats: f32,
    // The scan's mean color.
    mean: vec3f,
    // How deep the relief reads, with 1 for the scan's own.
    relief: f32,
    // How far the tone wanders over meters, from 0 to 1.
    drift: f32,
    // How much of the scan's own hue shows, from 0 for its light and dark alone to 1.
    hue: f32,
    // The meters that one unit of the mesh's texture coordinates covers up a wall, whose zero is the
    // wall's foot, and 0 for a mesh whose coordinates say nothing of its height.
    foot: f32,
    // How stained the wall is, and how much plaster has come off its rubble, each from 0 to 1.
    stains: f32,
    bare: f32,
    // 1 lays the scan by the mesh's own texture coordinates, for a curved surface.
    unwrapped: f32,
    // How wet the surface is, from 0 to 1.
    wet: f32,
}

var scanColor: texture_2d_array<f32>;
var scanDetail: texture_2d_array<f32>;

/// The rubble that shows where plaster has come off, with its repeats and its mean color.
const RUBBLE: i32 = 1;
const RUBBLE_REPEATS: f32 = 0.5;
const RUBBLE_MEAN: vec3f = vec3f(0.376, 0.243, 0.136);
/// The warm limestone that the bare rubble is made of.
const BARE_STONE: vec3f = vec3f(0.42, 0.34, 0.24);
/// The height of a floor, whose ledge holds the rain back from the wall under it.
const FLOOR: f32 = 3.05;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let n = normalize(input.normal);
    let tone = s.baseColor;

    // A flat face lies in its own frame: level along it, and straight up its slope. A course of
    // stones then stays level and a roof's tiles run down it, whichever way the house stands.
    let level = abs(n.y) > 0.98;
    let along = select(normalize(vec3f(n.z, 0.0, -n.x) + vec3f(1e-6, 0.0, 0.0)), vec3f(1.0, 0.0, 0.0), level);
    let up = select(cross(n, along), vec3f(0.0, 0.0, -1.0), level);
    var place = vec2f(dot(p, along), -dot(p, up)) * material.repeats;
    var right = along;
    var top = up;
    let dp1 = dpdx(input.relativePosition);
    let dp2 = dpdy(input.relativePosition);
    if (material.unwrapped > 0.5) {
        place = input.uv * material.unwrapped * material.repeats;
    }
    let dx = dpdx(place);
    let dy = dpdy(place);
    if (material.unwrapped > 0.5) {
        let across1 = cross(n, dp1);
        let across2 = cross(dp2, n);
        let t = across2 * dx.x + across1 * dy.x;
        let b = across2 * dx.y + across1 * dy.y;
        let scale = inverseSqrt(max(max(dot(t, t), dot(b, b)), 1e-20));
        right = t * scale;
        // An image's rows run down, and its normals' green points up it.
        top = -b * scale;
    }

    let layer = i32(material.layer + 0.5);
    let texel = textureSampleGrad(scanColor, scanColorSampler, place, layer, dx, dy);
    let detail = textureSampleGrad(scanDetail, scanDetailSampler, place, layer, dx, dy);
    let share = texel.rgb / material.mean;
    var color = tone * mix(vec3f(dot(share, vec3f(0.3, 0.59, 0.11))), share, material.hue);
    var roughness = s.roughness * detail.z;
    var occlusion = detail.w;
    var bent = (detail.xy * 2.0 - 1.0) * material.relief;

    // The tone wanders over meters, so no wall and no street is one flat color.
    let broad = value3(p * 0.23);
    let middle = value3(p * 0.9 + 11.0);
    color *= 1.0 + material.drift * (0.6 * (broad - 0.5) + 0.4 * (middle - 0.5));

    if (material.foot > 0.0 && abs(n.y) < 0.5) {
        let height = (1.0 - input.uv.y) * material.foot;
        let side = dot(p, along);
        // Splashes and damp stain the wall's foot, higher in some places than in others.
        let reach = 0.35 + 0.75 * value2(vec2f(side * 0.55, p.y * 0.2)) + 0.25 * value2(vec2f(side * 3.1, p.y * 2.0));
        let damp = 1.0 - smoothstep(0.1 * reach, reach, height);
        color *= mix(vec3f(1.0), vec3f(0.66, 0.59, 0.48), damp * material.stains);
        // Rain carries dust down the wall in threads of many widths, under each ledge and sill and
        // from the wall's top, and leaves whole stretches gray where it runs often.
        let under = fract(height / FLOOR) * FLOOR;
        let ledge = smoothstep(FLOOR - 2.2, FLOOR - 0.05, under);
        let sill = smoothstep(0.0, 0.9, under) * (1.0 - smoothstep(0.88, 0.95, under));
        let fall = vec2f(side, height * 0.05);
        let thread = 0.5 * value2(fall * vec2f(3.1, 1.0)) + 0.3 * value2(fall * vec2f(11.0, 2.0) + 7.0) + 0.2 * value2(fall * vec2f(37.0, 5.0) + 3.0);
        let often = smoothstep(0.3, 0.75, value2(vec2f(side * 0.45 + 9.0, height * 0.16)));
        let streak = smoothstep(0.42, 0.72, thread) * (0.25 + 0.75 * max(ledge, 0.7 * sill)) * (0.3 + 0.7 * often);
        color *= mix(vec3f(1.0), vec3f(0.62, 0.58, 0.5), streak * material.stains);
        // The lime itself weathers unevenly over a hand's breadth and over a meter.
        let lime = value3(p * 2.3 + 17.0) * 0.6 + value3(p * 7.9) * 0.4;
        color *= 1.0 - 0.16 * material.stains * smoothstep(0.35, 0.8, lime);
        // Plaster comes off in patches, most of them low on the wall, and shows the rubble.
        let patchy = value3(p * 0.75 + 31.0) + 0.3 * (value3(p * 3.7) - 0.5) + 0.1 * (value3(p * 13.0) - 0.5);
        let gone = patchy + 0.22 * (1.0 - smoothstep(0.0, 1.6, height)) - (1.0 - material.bare);
        if (material.bare > 0.0 && gone > -0.03) {
            let uv = vec2f(side, -p.y) * RUBBLE_REPEATS;
            let step1 = dx / material.repeats * RUBBLE_REPEATS;
            let step2 = dy / material.repeats * RUBBLE_REPEATS;
            let stone = textureSampleGrad(scanColor, scanColorSampler, uv, RUBBLE, step1, step2);
            let cut = textureSampleGrad(scanDetail, scanDetailSampler, uv, RUBBLE, step1, step2);
            let open = smoothstep(0.0, 0.012, gone);
            color = mix(color, BARE_STONE * stone.rgb / RUBBLE_MEAN, open);
            roughness = mix(roughness, cut.z, open);
            // The plaster's broken edge stands over the stone, which lies in its shade.
            occlusion = mix(occlusion, cut.w * smoothstep(-0.01, 0.045, gone), open);
            bent = mix(bent, cut.xy * 2.0 - 1.0, open);
        }
    }

    s.baseColor = color * (1.0 - 0.45 * material.wet);
    s.roughness = mix(clamp(roughness, 0.05, 1.0), 0.18, material.wet);
    s.occlusion *= occlusion;
    let rise = sqrt(max(1.0 - dot(bent, bent), 0.05));
    let mapped = normalize(right * bent.x + top * bent.y + n * rise);
    s.normal = mapped;
    s.diffuseNormal = mapped;
    s.ambientNormal = mapped;
    return s;
}
`;

/** How a mesh wears one of the town's scanned surfaces. */
export interface TownSurface {
	/** The surface's color, for a mesh that carries none, or one that tints the mesh's own. */
	readonly color?: string;
	/** False draws a mesh that carries no vertex colors and stands in no colored batch. */
	readonly vertexColors?: boolean;
	/** The meters that one repeat covers. The scan's own size is the default. */
	readonly tile?: number;
	/** How deep the relief reads, with 1 for the scan's own. */
	readonly relief?: number;
	/** How far the tone wanders over meters, from 0 to 1. */
	readonly drift?: number;
	/** How much of the scan's own hue shows, from 0 for its light and dark alone to 1. */
	readonly hue?: number;
	/** The meters that one unit of the mesh's texture coordinates covers up a wall from its foot. */
	readonly foot?: number;
	/** How stained the wall is, from 0 to 1. It needs `foot`. */
	readonly stains?: number;
	/** How much plaster has come off the wall's rubble, from 0 to 1. It needs `foot`. */
	readonly bare?: number;
	/** The meters that one unit of the mesh's texture coordinates covers, for a curved surface. */
	readonly unwrapped?: number;
	/** How wet the surface is, from 0 to 1. */
	readonly wet?: number;
	/** What the scan's own roughness is multiplied by. */
	readonly roughness?: number;
}

/** A material that draws one of the town's scanned surfaces. */
export function townSurface(
	{ materials }: Pick<SketchContext, 'materials'>,
	scans: TownScans,
	name: ScanName,
	{
		color,
		vertexColors = true,
		tile = SCANS[name].tile,
		relief = 1,
		drift = 0.25,
		hue = 1,
		foot = 0,
		stains = 0,
		bare = 0,
		unwrapped = 0,
		wet = 0,
		roughness = 1,
	}: TownSurface = {},
): Material {
	return materials.shader({
		wgsl: TOWN_SURFACE,
		vertexColors,
		roughness,
		...(color !== undefined && { color }),
		uniforms: {
			layer: SCANS[name].layer,
			repeats: 1 / tile,
			mean: SCANS[name].mean,
			relief,
			drift,
			hue,
			foot,
			stains,
			bare,
			unwrapped,
			wet,
		},
		textures: { scanColor: scans.color, scanDetail: scans.detail },
	});
}
