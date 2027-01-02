// Scanned stone, plaster, tiles, boards, moss and gravel for a demo's scenery. The scans are the ones
// that the Creek and the Island draw with, in texture arrays, so one shader draws every surface and a
// demo's materials share their textures. The scans lie along the world's axes: a wall, a boulder and
// a step need no texture coordinates of their own, and a scan never stretches down a side. The color
// that a surface takes sets its tone, and the scan gives the light and dark, the relief, the
// roughness and the joints.
import type { Material, SketchContext, StandardWetness, Texture } from '@null3d/engine';
import { sampleUrl } from './samples';

/** The arrays of one family of scans: the town's surfaces, or the garden's ground and rock. */
export interface Scans {
	readonly color: Texture;
	readonly normal: Texture;
	readonly rough: Texture;
	/** True where one array holds the normal, the roughness and the occlusion together. */
	readonly packed: boolean;
}

/**
 * Each scan: its layer in its family's arrays, the meters that one repeat covers, and its mean linear
 * color, which turns the scan into a share about one.
 */
export const SCANS = {
	plaster: { family: 'town', layer: 0, tile: 2, mean: [0.68, 0.651, 0.629] },
	rubble: { family: 'town', layer: 1, tile: 2, mean: [0.376, 0.243, 0.136] },
	tile: { family: 'town', layer: 2, tile: 2.5, mean: [0.311, 0.086, 0.026] },
	cobble: { family: 'town', layer: 3, tile: 1.8, mean: [0.447, 0.346, 0.227] },
	asphalt: { family: 'town', layer: 4, tile: 3, mean: [0.107, 0.106, 0.093] },
	paint: { family: 'town', layer: 5, tile: 1.6, mean: [0.221, 0.195, 0.14] },
	boards: { family: 'town', layer: 6, tile: 2, mean: [0.082, 0.058, 0.044] },
	flags: { family: 'town', layer: 7, tile: 2.12, mean: [0.312, 0.222, 0.15] },
	soil: { family: 'town', layer: 8, tile: 2, mean: [0.29, 0.246, 0.118] },
	cliff: { family: 'town', layer: 9, tile: 5.75, mean: [0.344, 0.219, 0.116] },
	moss: { family: 'garden', layer: 0, tile: 0.75, mean: [0.069, 0.13, 0.015] },
	litter: { family: 'garden', layer: 1, tile: 1.7, mean: [0.138, 0.1, 0.072] },
	rock: { family: 'garden', layer: 2, tile: 2.6, mean: [0.08, 0.072, 0.061] },
	gravel: { family: 'garden', layer: 3, tile: 0.9, mean: [0.27, 0.25, 0.185] },
} as const;

/** The name of a scan. */
export type ScanName = keyof typeof SCANS;

/** Loads the town's surfaces: plaster, rubble, roof tiles, paving, paint, boards, soil and cliff. */
export async function loadTownScans({ assets }: Pick<SketchContext, 'assets'>): Promise<Scans> {
	const tiled = { wrap: 'repeat', anisotropy: 8 } as const;
	const [color, normal, rough] = await Promise.all([
		assets.loadTexture(sampleUrl('sources/materials/island-town/town-color.ktx2'), tiled),
		assets.loadTexture(sampleUrl('sources/materials/island-town/town-normal.ktx2'), tiled),
		assets.loadTexture(sampleUrl('sources/materials/island-town/town-rough.ktx2'), tiled),
	]);
	return { color, normal, rough, packed: false };
}

/** Loads the garden's surfaces: moss, leaf litter, mossy rock and gravel. */
export async function loadGardenScans({ assets }: Pick<SketchContext, 'assets'>): Promise<Scans> {
	const tiled = { wrap: 'repeat', anisotropy: 8 } as const;
	const [color, detail] = await Promise.all([
		assets.loadTexture(sampleUrl('sources/materials/creek-ground/ground-color.ktx2'), tiled),
		assets.loadTexture(sampleUrl('sources/materials/creek-ground/ground-detail.ktx2'), tiled),
	]);
	return { color, normal: detail, rough: detail, packed: true };
}

const wgsl = /* wgsl */ `
#import null3d::cover::{cover_normal, cover_share}
#import null3d::noise::{value3}

struct Uniforms {
    // The scan's mean color, and the repeats that a meter holds.
    mean: vec3f,
    repeats: f32,
    // The scan that grows on upper faces: its mean color and its own repeats.
    topMean: vec3f,
    topRepeats: f32,
    // The color of what grows on upper faces, and how much of them it takes, from 0 to 1.
    topColor: vec3f,
    top: f32,
    // The color of the dirt that gathers at the foot, and how high it climbs over base, in meters.
    dirt: vec3f,
    climb: f32,
    // The snow or sand that has settled on upper faces: its color, and how much has fallen.
    cover: vec3f,
    fallen: f32,
    base: f32,
    // The scan's layer, 16 times the layer of what grows on it, and 256 where one array holds the
    // normal, the roughness and the occlusion.
    layers: f32,
    // How deep the relief reads, how far the tone wanders over meters, and how much of the scan's
    // own hue shows.
    relief: f32,
    drift: f32,
    hue: f32,
}

var scanColor: texture_2d_array<f32>;
var scanNormal: texture_2d_array<f32>;
var scanRough: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let layers = i32(material.layers + 0.5);
    let n = normalize(input.normal);
    let dx = dpdx(p);
    let dy = dpdy(p);
    // The world's axis that the face looks along most takes the scan. Where two are close, both
    // draw, so no seam shows on a round stone. The dominant axis alone costs one read of each map.
    var axes = pow(abs(n), vec3f(6.0));
    axes /= axes.x + axes.y + axes.z;
    axes = max(axes - 0.12, vec3f(0.0));
    axes /= axes.x + axes.y + axes.z;
    let wander = value3(p * 0.21) * 0.6 + value3(p * 0.83 + 11.0) * 0.4;
    // What grows on upper faces keeps to them with an uneven edge.
    let growth = material.top * smoothstep(0.45, 0.75, n.y + 0.55 * (wander - 0.5) + 0.35 * (value3(p * 3.1) - 0.5));
    var share = vec3f(0.0);
    var bump = vec3f(0.0);
    var surfaceOf = vec2f(0.0);
    for (var k = 0; k < 3; k++) {
        if (axes[k] <= 0.0) { continue; }
        var at = p.xz;
        var ddx = dx.xz;
        var ddy = dy.xz;
        if (k == 0) { at = vec2f(p.z, -p.y); ddx = vec2f(dx.z, -dx.y); ddy = vec2f(dy.z, -dy.y); }
        if (k == 2) { at = vec2f(p.x, -p.y); ddx = vec2f(dx.x, -dx.y); ddy = vec2f(dy.x, -dy.y); }
        let r = material.repeats;
        let layer = layers & 15;
        var texel = textureSampleGrad(scanColor, scanColorSampler, at * r, layer, ddx * r, ddy * r).rgb / material.mean;
        let slope = textureSampleGrad(scanNormal, scanNormalSampler, at * r, layer, ddx * r, ddy * r);
        var read = slope.zw;
        var lie = slope.xy;
        if (layers < 256) {
            lie = slope.ga;
            read = textureSampleGrad(scanRough, scanRoughSampler, at * r, layer, ddx * r, ddy * r).ga;
        }
        lie = lie * 2.0 - 1.0;
        share += texel * axes[k];
        surfaceOf += read * axes[k];
        // The scan's green slope climbs with the image, which runs down a wall and along +z on level
        // ground.
        if (k == 0) { bump += vec3f(0.0, lie.y, lie.x) * axes.x; }
        if (k == 1) { bump += vec3f(lie.x, 0.0, -lie.y) * axes.y; }
        if (k == 2) { bump += vec3f(lie.x, lie.y, 0.0) * axes.z; }
    }
    share = mix(vec3f(dot(share, vec3f(0.3, 0.59, 0.11))), share, material.hue);
    var color = s.baseColor * share * (1.0 + material.drift * 2.0 * (wander - 0.5));
    // Growth fills the scan's dark joints first.
    if (growth > 0.0) {
        let q = material.topRepeats;
        let layer = (layers >> 4u) & 15;
        let top = textureSampleGrad(scanColor, scanColorSampler, p.xz * q, layer, dx.xz * q, dy.xz * q);
        let low = 1.0 - clamp(dot(share, vec3f(0.333)), 0.0, 1.4) / 1.4;
        let lies = smoothstep(0.32, 0.6, growth + 0.35 * (low - 0.4));
        let grown = material.topColor * mix(vec3f(1.0), top.rgb / material.topMean, 0.85);
        color = mix(color, grown, lies);
        surfaceOf = mix(surfaceOf, vec2f(0.95, 0.85 + 0.15 * dot(top.rgb / material.topMean, vec3f(0.333))), lies);
        bump *= 1.0 - 0.5 * lies;
    }
    // Earth splashed up by rain darkens the foot, with an uneven edge.
    if (material.climb > 0.0) {
        let up = p.y - material.base;
        let foot = 1.0 - smoothstep(0.0, material.climb * (0.4 + 1.2 * wander), up);
        color = mix(color, material.dirt * (0.6 + 0.4 * share), 0.75 * foot);
        surfaceOf.x = mix(surfaceOf.x, 1.0, foot);
    }
    var normal = normalize(n + bump * material.relief);
    // Snow or sand lies over it all, first in the scan's own hollows.
    if (material.fallen > 0.0) {
        let low = 1.0 - clamp(dot(share, vec3f(0.333)) * 0.5, 0.0, 1.0);
        let lies = cover_share(n, p, material.fallen, low);
        color = mix(color, material.cover * (0.92 + 0.16 * wander), lies);
        surfaceOf = mix(surfaceOf, vec2f(0.85, 1.0), lies);
        normal = cover_normal(normal, n, lies);
    }
    s.baseColor = color;
    s.roughness *= surfaceOf.x;
    s.occlusion = surfaceOf.y;
    s.occlusionDirect = 1.0;
    s.normal = normal;
    s.diffuseNormal = s.normal;
    s.ambientNormal = s.normal;
    return s;
}
`;

/** How a surface wears its scan. */
export interface ScanSurface {
	/** The surface's own color, which the scan's light and dark multiply. */
	readonly color?: string | readonly [number, number, number];
	/** The meters that one repeat covers, in place of the scan's own. */
	readonly tile?: number;
	/** How deep the relief reads, with 1 for the scan's own. */
	readonly relief?: number;
	/** How far the tone wanders over meters, from 0 to 1. */
	readonly drift?: number;
	/** How much of the scan's own hue shows, from 0 for its light and dark alone to 1. */
	readonly hue?: number;
	/** The factor of the scan's roughness. */
	readonly roughness?: number;
	/** What grows on upper faces: a scan of the same family, its color and how much of them it takes. */
	readonly top?: {
		readonly scan: ScanName;
		readonly color: readonly [number, number, number];
		readonly amount: number;
	};
	/** The earth at the foot: its linear color, how high it climbs and the foot's height, in meters. */
	readonly foot?: {
		readonly color: readonly [number, number, number];
		readonly climb: number;
		readonly base?: number;
	};
	/** The snow or sand on upper faces: its linear color and how much has fallen, from 0 to 1. */
	readonly cover?: {
		readonly color: readonly [number, number, number];
		readonly amount: number;
	};
	/** False for a mesh whose vertex colors hold something else than a tone. */
	readonly vertexColors?: boolean;
	/** The share of the scene's environment light that the surface takes. The default is 1. */
	readonly envIntensity?: number;
	/** Rain wetness and a waterline band, which the engine applies after the surface function. */
	readonly wetness?: StandardWetness;
	/** True draws both faces. */
	readonly doubleSided?: boolean;
}

/** Makes a material that draws a scan along the world's axes. Load the scan's family first. */
export function scanSurface(
	{ materials }: Pick<SketchContext, 'materials'>,
	scans: Scans,
	name: ScanName,
	look: ScanSurface = {},
): Material {
	const scan = SCANS[name];
	const top = look.top ? SCANS[look.top.scan] : scan;
	if ((scan.family === 'garden') !== scans.packed || top.family !== scan.family)
		throw new Error(`The scan ${name} and what grows on it need the ${scan.family}'s arrays`);
	return materials.shader({
		wgsl,
		color: look.color ?? scan.mean,
		roughness: look.roughness ?? 1,
		vertexColors: look.vertexColors ?? true,
		doubleSided: look.doubleSided ?? false,
		...(look.envIntensity !== undefined && { envIntensity: look.envIntensity }),
		...(look.wetness !== undefined && { wetness: look.wetness }),
		uniforms: {
			mean: [...scan.mean],
			repeats: 1 / (look.tile ?? scan.tile),
			topMean: [...top.mean],
			topRepeats: 1 / top.tile,
			topColor: [...(look.top?.color ?? top.mean)],
			top: look.top?.amount ?? 0,
			dirt: [...(look.foot?.color ?? ([0, 0, 0] as const))],
			climb: look.foot?.climb ?? 0,
			base: look.foot?.base ?? 0,
			cover: [...(look.cover?.color ?? ([0, 0, 0] as const))],
			fallen: look.cover?.amount ?? 0,
			layers: scan.layer + top.layer * 16 + (scans.packed ? 256 : 0),
			relief: look.relief ?? 1,
			drift: look.drift ?? 0.25,
			hue: look.hue ?? 0.6,
		},
		textures: { scanColor: scans.color, scanNormal: scans.normal, scanRough: scans.rough },
	});
}
