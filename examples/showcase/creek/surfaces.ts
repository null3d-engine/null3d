// The scanned surfaces that the garden's ground, stones, cliff and moss mounds share: soft moss, leaf
// litter on soil, mossy layered rock and gravel. Two texture arrays hold them, one layer each: a
// color with its height, and the normal with the roughness and the occlusion. The scans keep their
// own detail, while each mesh's vertex colors set the tone, so moss, rock and maples stay in one
// autumn palette.
import type {
	InstanceBatch,
	Material,
	MeshArrays,
	MeshGeometry,
	ShaderValues,
	SketchContext,
	Texture,
} from '@null3d/engine';
import { type GroundPicture, groundPicture } from '@null3d/engine/ground';
import { rock } from '../../lib/procedural';
import { sampleUrl } from '../../lib/samples';
import { CASTER_LAYER, groundCover, groundTint, RIM, sameHeight, WATER } from './land';

/** The two arrays of the scanned surfaces and the ground's picture. */
export interface FullScans {
	readonly color: Texture;
	readonly detail: Texture;
	/** The garden's ground from above, which the foot of each rock and lantern wears. */
	readonly ground: GroundPicture;
	/** False: the full scan shaders draw the garden. True marks a plain tier start. */
	readonly plain: false;
}

/**
 * The garden's surfaces as a page that starts in the lowest quality tier draws them: with the
 * engine's plain lit material, and neither scan array nor the ground picture loaded.
 */
export interface PlainScans {
	readonly plain: true;
}

/** The garden's scanned surfaces, full or plain. */
export type Scans = FullScans | PlainScans;

/** The samples along each side of the ground's picture. */
const GROUND_SAMPLES = 192;

/** Loads the scanned surfaces, and takes the ground's picture. */
export async function loadScans({
	assets,
	textures,
	quality,
}: Pick<SketchContext, 'assets' | 'textures' | 'quality'>): Promise<Scans> {
	// A page that starts in the lowest quality tier draws the ground, rocks and lantern with the
	// engine's plain lit material, which reads none of the scans, so it loads neither array nor the
	// ground's picture.
	if (quality.governor.lowest) return { plain: true };
	const tiled = {
		wrap: 'repeat',
		anisotropy: 8,
	} as const;
	const [color, detail] = await Promise.all([
		assets.loadTexture(sampleUrl('sources/materials/creek-ground/ground-color.ktx2'), tiled),
		assets.loadTexture(sampleUrl('sources/materials/creek-ground/ground-detail.ktx2'), tiled),
	]);
	const ground = groundPicture(
		{ textures },
		{
			size: 2 * RIM + 1,
			resolution: GROUND_SAMPLES,
			height: sameHeight,
			maps: { color, surface: detail },
			// The scans' own layers, in their order, with the meters that each covers on the ground.
			layers: [{ tile: 0.75 }, { tile: 1.7 }, { tile: 2.6 }, { tile: 0.9 }],
			weights: groundCover,
			tint: groundTint,
		},
	);
	return { color, detail, ground, plain: false };
}

/**
 * The options of the plain material that the tier draws a lantern with: its own maps and colors,
 * without the ground picture that blends the foot into the moss.
 */
export function plainLanternOptions(maps: {
	readonly map?: Texture;
	readonly normalMap?: Texture;
}) {
	// The lantern model has no colour attribute, so vertexColors draws nothing different here.
	return {
		vertexColors: true as const,
		roughness: 0.92,
		...(maps.map !== undefined && { map: maps.map }),
		...(maps.normalMap !== undefined && { normalMap: maps.normalMap }),
	};
}

/**
 * Rock that wears moss. Both scans lie along the world's axes, so they never stretch down a wall or
 * swim over a copied stone. The vertex color's own hue tells moss from stone: moss holds little
 * blue. The two scans meet by height, so moss fills the rock's cracks first and its border is uneven.
 */
const mossyRockWgsl = /* wgsl */ `
#import creek::ripple_light::{UNDER_WATER, ripple_light}
#import null3d::ground::{ground_away, ground_distance, ground_height, ground_normal, ground_reach, ground_share, ground_strongest, ground_tint, ground_turn, ground_weights}
#import null3d::noise::{value3}

struct Uniforms { rockTile: f32, mossTile: f32, relief: f32, moss: f32, cracks: f32, wet: f32, growth: f32, ledges: f32, water: f32, seeps: f32, damp: f32, dampFrom: f32, dampTo: f32, weeps: f32, crevices: f32, worn: f32, splash: f32, ripples: f32, foot: f32, drowned: f32, groundBase: f32, groundArea: vec4f }

var scanColor: texture_2d_array<f32>;
var scanDetail: texture_2d_array<f32>;
var groundHeights: texture_2d_array<f32>;
var groundTints: texture_2d<f32>;

const MOSS: i32 = 0;
const ROCK: i32 = 2;
/// Each scan's mean linear color, which turns the scan into a share about one.
const MOSS_MEAN: vec3f = vec3f(0.069, 0.13, 0.015);
/// The olive of moss that grows where the mesh's own colors name bare rock.
const OLIVE: vec3f = vec3f(0.12, 0.112, 0.045);
/// A boulder's bare stone.
const BOULDER_TONE: vec3f = vec3f(0.05, 0.047, 0.0415);
/// The moss on a boulder, as green as the ground's round it.
const GREENER: vec3f = vec3f(0.098, 0.118, 0.03);
const ROCK_MEAN: vec3f = vec3f(0.08, 0.072, 0.061);

/// The mean linear color of each layer of the scans, and the meters that it covers on the ground.
fn ground_layer(layer: i32) -> vec4f {
    if (layer == 0) { return vec4f(MOSS_MEAN, 0.75); }
    if (layer == 1) { return vec4f(0.138, 0.1, 0.072, 1.7); }
    if (layer == 2) { return vec4f(ROCK_MEAN, 2.6); }
    return vec4f(0.27, 0.25, 0.185, 0.9);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let n = normalize(input.normal);
    // A boulder's colors hold its marks: moss in red, lichen in green, and in blue how far it curves in.
    let marks = s.baseColor;
    let tone = select(marks, BOULDER_TONE, material.worn > 0.0);
    let dx = dpdx(p);
    let dy = dpdy(p);
    // The faces of the world's axes that the surface looks along, sharpened so few pixels mix them.
    // Where the mesh turns sharply, its smooth normal leaves the true face. A scan laid along an axis
    // that the face leans away from would stretch into fibers down it, so both decide, and that axis
    // gives way.
    let face = abs(cross(dx, dy));
    let facing = face / max(length(face), 1e-20);
    var axes = pow((abs(n) + 0.05) * (facing + 0.05), vec3f(3.0)) * (smoothstep(vec3f(0.3), vec3f(0.56), facing) + 1e-4);
    axes /= axes.x + axes.y + axes.z;

    var rock = vec4f(0.0);
    var rockDetail = vec2f(0.0);
    var rockBump = vec3f(0.0);
    let r = 1.0 / material.rockTile;
    if (axes.x > 0.03) {
        let c = textureSampleGrad(scanColor, scanColorSampler, p.zy * r, ROCK, dx.zy * r, dy.zy * r);
        let d = textureSampleGrad(scanDetail, scanDetailSampler, p.zy * r, ROCK, dx.zy * r, dy.zy * r);
        rock += c * axes.x;
        rockDetail += d.zw * axes.x;
        rockBump += vec3f(0.0, d.y * 2.0 - 1.0, d.x * 2.0 - 1.0) * axes.x;
    }
    if (axes.y > 0.03) {
        let c = textureSampleGrad(scanColor, scanColorSampler, p.xz * r, ROCK, dx.xz * r, dy.xz * r);
        let d = textureSampleGrad(scanDetail, scanDetailSampler, p.xz * r, ROCK, dx.xz * r, dy.xz * r);
        rock += c * axes.y;
        rockDetail += d.zw * axes.y;
        rockBump += vec3f(d.x * 2.0 - 1.0, 0.0, d.y * 2.0 - 1.0) * axes.y;
    }
    if (axes.z > 0.03) {
        let c = textureSampleGrad(scanColor, scanColorSampler, p.xy * r, ROCK, dx.xy * r, dy.xy * r);
        let d = textureSampleGrad(scanDetail, scanDetailSampler, p.xy * r, ROCK, dx.xy * r, dy.xy * r);
        rock += c * axes.z;
        rockDetail += d.zw * axes.z;
        rockBump += vec3f(d.x * 2.0 - 1.0, d.y * 2.0 - 1.0, 0.0) * axes.z;
    }

    // The scan's own light and dark, about one, which a stone keeps under the water.
    let veins = clamp(dot(rock.rgb / ROCK_MEAN, vec3f(0.3, 0.6, 0.1)), 0.35, 1.8);
    if (material.worn > 0.0) {
        // Water has worn the stone round and smooth. It keeps the scan's fine grain, a few broad
        // flats and one or two long cracks.
        let split = smoothstep(0.4, 0.6, value3(p * 1.1 + 9.0)) - 0.5;
        rockBump = rockBump * 0.3 + split * vec3f(0.22, 0.12, -0.18) * material.worn;
        let wander = p * 0.45 + 0.12 * (value3(p * 2.9 + 5.0) - 0.5);
        let crack = 1.0 - smoothstep(0.002, 0.009, abs(value3(wander + 51.0) - 0.5));
        // Its color drifts softly from cool to warm, and pale lichen grows in patches on the dry stone.
        let drift = mix(vec3f(0.84, 0.88, 0.92), vec3f(1.16, 1.08, 0.94), smoothstep(0.3, 0.7, value3(p * 0.9 + 33.0)));
        let spots = value3(p * 7.0 + 3.0) + 0.4 * value3(p * 19.0) - 0.2;
        let lichen = max(
            0.5 * smoothstep(0.56, 0.66, spots) * smoothstep(0.5, 0.68, value3(p * 1.3 + 71.0)),
            smoothstep(0.45, 0.6, marks.g + 0.5 * (spots - 0.5))
        );
        let grain = mix(vec3f(1.0), rock.rgb / ROCK_MEAN, 0.45);
        // Dirt darkens its hollows, and wear pales its ridges.
        let folds = mix(1.25, 0.5, smoothstep(0.2, 0.85, marks.b));
        let skin = mix(grain * drift * folds, vec3f(2.4, 2.45, 2.05), 0.75 * lichen) * (1.0 - 0.6 * crack);
        rock = vec4f(mix(rock.rgb, ROCK_MEAN * skin, material.worn), rock.a);
    }
    let broad = value3(p * 0.6);
    let fine = value3(p * 3.1);
    // The mesh's green names the moss. A color that is almost black has no hue, so it names none.
    let bright = max(tone.r, tone.g);
    let hue = tone.b / max(bright, 1e-4);
    let painted = (1.0 - smoothstep(0.36, 0.68, hue)) * smoothstep(0.0, 0.004, bright) * material.growth;
    // Moss of its own accord gathers on ledges and the tops of blocks, in broad patches.
    // A face with cracks holds none where it stands steep, so the noise alone paints no round dots there.
    var ledge = material.ledges * smoothstep(0.62 + 0.2 * material.crevices, 1.15, n.y + 0.9 * (broad - 0.5) + 0.35 * (fine - 0.5));
    // On a boulder its own marks and the slope decide, and small tufts and gaps break the edge. It thins out
    // over the proud places of the top.
    if (material.worn > 0.0) {
        // The noise lies turned and bent, so its grid draws no straight edge.
        let bend = vec3f(fine, broad, value3(p * 2.3 + 61.0)) - 0.5;
        let q = vec3f(0.72 * p.x + 0.6 * p.z, p.y + 0.35 * p.x, 0.75 * p.z - 0.58 * p.x) + 0.35 * bend;
        let tufts = 0.45 * value3(q * 3.7 + 7.0) + 0.33 * value3(q * 9.1 + 13.0) + 0.22 * value3(q * 27.0 + 5.0) - 0.5;
        // It runs further down the side away from the sun's path, which stays damp.
        let perch = 0.85 * marks.r + 0.35 * (n.y - 0.35) - 0.2 * n.z + 0.35 * bend.z + 1.5 * tufts;
        ledge = mix(ledge, material.ledges * smoothstep(0.42, 1.1, perch), material.worn);
    }
    // None grows on one under the water.
    let dry = smoothstep(-0.02, 0.06, p.y - material.water);
    let sheltered = mix(1.0, dry * (1.1 - 0.35 * smoothstep(0.45, 0.9, rock.a)), material.worn);
    var share = max(max(painted, ledge * sheltered), material.moss) + 0.22 * fine;
    // The scan's palest crystals would glint on a dark face in the sun, so its lightest shares are held.
    var color = tone * min(rock.rgb / ROCK_MEAN, vec3f(1.7));
    var roughness = rockDetail.x;
    var occlusion = rockDetail.y;
    // Under the water no shine shows a stone's relief, so its shading takes more of it.
    let sunk = select(0.0, smoothstep(0.02, 0.35, material.water - p.y), material.splash > 0.0);
    var bump = rockBump * material.relief * (1.0 + 0.8 * sunk);
    // Two sizes of noise, which bend the cracks and break the borders of the moss.
    let bend = vec2f(value3(p * vec3f(1.3, 0.8, 1.3) + 71.0), value3(p * vec3f(3.7, 2.6, 3.7) + 37.0)) - 0.5;
    // Thin shaded cracks wander down the face, and break its broad planes. Each one widens, thins out
    // and ends, so none rules a line down the rock.
    let strays = vec3f(p.x + 0.8 * bend.x + 0.22 * bend.y, p.y * 0.3, p.z - 0.7 * bend.x + 0.26 * bend.y);
    let opened = smoothstep(0.38, 0.66, broad + 0.7 * bend.y);
    let seam = opened * (1.0 - smoothstep(0.0, mix(0.02, 0.07, fine), abs(value3(strays * vec3f(1.9, 1.0, 1.9)) - 0.5)));
    color *= 1.0 - material.cracks * seam;
    // The wall's stone is coarse: its hollows lie in shade of their own.
    color *= mix(1.0, mix(0.42, 1.2, smoothstep(0.25, 0.65, rock.a)), material.crevices);
    // Moss holds on in patches where the water keeps the face damp, and fills the stone's hollows first,
    // so it ends in tufts and never on a line.
    if (material.crevices > 0.0) {
        // What the mesh paints says where moss may grow. The noise and the stone's hollows draw its edge,
        // so no patch shows the straight sides of the mesh's own columns.
        let creeps = share + 1.1 * bend.x + 0.9 * bend.y + 0.7 * (0.5 - rock.a);
        share *= smoothstep(0.3, 0.85, creeps);
        // Broad patches of damp rock hold moss of their own: most of it on what faces up and in the dark
        // cracks, and between them only where the stone is hollow.
        let damp = smoothstep(0.5, 0.74, value3(vec3f(p.x * 0.55, p.y * 0.42, p.z * 0.55) + 29.0) + 0.3 * bend.x + 0.2 * bend.y);
        let rest = max(smoothstep(0.05, 0.45, n.y), 0.8 * seam);
        share = max(share, material.crevices * damp * (0.2 + 0.6 * rest + 1.1 * (0.5 - rock.a)));
    }
    if (share > 0.05) {
        // Moss lies on what faces up, so one plane serves it, tilted by the slope on steep faces.
        let m = 1.0 / material.mossTile;
        let steep = facing.y < 0.6;
        let side = facing.x > facing.z;
        let uv = select(p.xz, select(p.xy, p.zy, side), steep) * m;
        let ux = select(dx.xz, select(dx.xy, dx.zy, side), steep) * m;
        let uy = select(dy.xz, select(dy.xy, dy.zy, side), steep) * m;
        let c = textureSampleGrad(scanColor, scanColorSampler, uv, MOSS, ux, uy);
        let d = textureSampleGrad(scanDetail, scanDetailSampler, uv, MOSS, ux, uy);
        let t = d.xy * 2.0 - 1.0;
        let w = smoothstep(0.35, 0.65, share + mix(0.45, 0.8, material.worn) * (c.a - rock.a));
        // The scan's green is held back, so the moss keeps the garden's olive.
        let ratio = c.rgb / MOSS_MEAN;
        var muted = mix(vec3f(dot(ratio, vec3f(0.3, 0.6, 0.1))), ratio, 0.35);
        // Old growth lies in darker, browner patches through the fresh, and barely browns in a damp crack.
        let old = smoothstep(0.45, 0.75, value3(p * 1.3 + 7.0)) * (1.0 - 0.75 * material.crevices);
        muted *= mix(vec3f(0.93, 0.93, 0.74), vec3f(0.72, 0.46, 0.55), old);
        // The hollows between the cushions of moss lie in shade.
        muted *= mix(0.6, 1.3, smoothstep(0.45, 0.95, c.a));
        // On a boulder young tufts stand yellow among the old.
        muted *= mix(vec3f(1.0), vec3f(1.45, 1.12, 0.75), material.worn * smoothstep(0.45, 0.7, value3(p.zxy * 2.6 + 19.0) + 0.25 * (fine - 0.5)));
        color = mix(color, mix(mix(OLIVE, GREENER, material.worn) * mix(1.0, 0.6, material.crevices), tone, max(painted, material.moss)) * muted, w);
        roughness = mix(roughness, 0.92, w);
        occlusion = mix(occlusion, 0.5 + 0.5 * d.w, w);
        let along = select(vec3f(t.x, 0.0, t.y), select(vec3f(t.x, t.y, 0.0), vec3f(0.0, t.y, t.x), side), steep);
        bump = mix(bump, along * mix(1.7, 0.5, material.worn), w);
    }
    // The ground climbs the rock's foot: its own moss, litter or gravel, in the ground's tone there,
    // fills the hollows first, so no line shows where the two meet.
    var lit = n;
    // The sun fades out by the stone's own shape before the edge of its lit side. Past that edge the
    // scan's veins would each catch the light and fray it into fringes.
    s.faceShade = 1.0;
    // How close the ground lies, from 0 to 1 where the stone meets it, and how much of it lies on the stone.
    var low = 0.0;
    var covered = 0.0;
    if (material.foot > 0.0) {
        let at = p.xz * material.groundArea.zw + material.groundArea.xy;
        let shape = textureSampleLevel(groundHeights, groundHeightsSampler, at, 0, 0.0);
        let slope = ground_normal(shape);
        let reach = ground_reach(material.foot, n, p);
        let away = ground_away(ground_distance(p.y - ground_height(shape, material.groundBase), slope), reach);
        low = 1.0 - smoothstep(0.0, 4.0 * reach, away);
        if (away < 2.0 * reach) {
            let cover = ground_strongest(ground_weights(textureSampleLevel(groundHeights, groundHeightsSampler, at, 1, 0.0)));
            let tint = ground_tint(textureSampleLevel(groundTints, groundTintsSampler, at, 0.0)).rgb;
            let steep = facing.y < 0.6;
            let side = facing.x > facing.z;
            let uv = select(p.xz, select(p.xy, p.zy, side), steep);
            let ux = select(dx.xz, select(dx.xy, dx.zy, side), steep);
            let uy = select(dy.xz, select(dy.xy, dy.zy, side), steep);
            var laid = vec4f(0.0);
            var laidDetail = vec4f(0.0);
            for (var layer = 0; layer < 4; layer++) {
                let weight = cover[layer];
                if (weight > 0.01) {
                    let about = ground_layer(layer);
                    let c = textureSampleGrad(scanColor, scanColorSampler, uv / about.w, layer, ux / about.w, uy / about.w);
                    let ratio = c.rgb / about.rgb;
                    laid += weight * vec4f(about.rgb * mix(vec3f(dot(ratio, vec3f(0.3, 0.6, 0.1))), ratio, 0.4), c.a);
                    laidDetail += weight * textureSampleGrad(scanDetail, scanDetailSampler, uv / about.w, layer, ux / about.w, uy / about.w);
                }
            }
            // Nothing lies on a side that leans out over the ground, and raked gravel climbs no stone.
            let loose = smoothstep(0.05, 0.4, cover.w) * smoothstep(0.15, 0.35, p.y - material.water);
            let climbs = ground_share(away, reach, laid.a, rock.a, 0.3) * smoothstep(-0.15, 0.25, n.y) * (1.0 - loose) * (1.0 - material.drowned * smoothstep(-0.06, 0.0, p.y - material.water));
            let t = laidDetail.xy * 2.0 - 1.0;
            let along = select(vec3f(t.x, 0.0, t.y), select(vec3f(t.x, t.y, 0.0), vec3f(0.0, t.y, t.x), side), steep);
            covered = climbs;
            color = mix(color, tint * laid.rgb, climbs);
            roughness = mix(roughness, max(laidDetail.z, 0.72), climbs);
            occlusion = mix(occlusion, laidDetail.w, climbs);
            bump = mix(bump, along, climbs);
            let turn = climbs * ground_turn(n, away, reach);
            lit = normalize(mix(n, slope, turn));
            s.faceShade = 1.0 - turn;
        }
    }
    // Damp streaks, where water seeps out and runs down the face: broad, with ragged sides.
    var wet = material.wet;
    // Gravel under the water keeps the tone of the bed that it runs on from.
    wet *= 1.0 - covered * smoothstep(-0.02, 0.02, material.water - p.y);
    // A stone at the water is wet in a band over it, with an uneven edge, and dry above that.
    if (material.splash > 0.0) {
        let line = material.splash * (0.35 + 1.3 * value3(vec3f(p.x * 2.3, 0.0, p.z * 2.3) + 41.0));
        wet *= 1.0 - smoothstep(0.2 * line, 1.3 * line, p.y - material.water);
    }
    if (material.seeps > 0.0) {
        let run = value3(vec3f(p.x * 0.5, p.y * 0.035, p.z * 0.5) + 3.0);
        let ragged = value3(vec3f(p.x * 3.3, p.y * 0.14, p.z * 3.3));
        let steep = 1.0 - smoothstep(0.35, 0.7, n.y);
        // More of them start at the turf, whose soil lets its water go, and dry out on the way down.
        let fed = material.weeps * smoothstep(-7.0, 0.5, p.y + 4.0 * (ragged - 0.5));
        wet = max(wet, material.seeps * steep * smoothstep(0.6, 0.74, run + 0.12 * fed + 0.22 * (ragged - 0.5)));
    }
    let bent = normalize(lit + bump - lit * dot(bump, lit));
    s.normal = bent;
    s.diffuseNormal = bent;
    s.ambientNormal = bent;
    // A thin film of algae greens the stone just over the water, thicker in some places than others.
    if (material.splash > 0.0) {
        let film = 1.0 - smoothstep(0.0, 0.05 + 0.12 * fine, p.y - material.water);
        color = mix(color, vec3f(0.062, 0.07, 0.04), 0.5 * film);
    }
    s.baseColor = color * (0.86 + 0.3 * broad) * (1.0 - mix(mix(0.45, 0.32, material.worn), 0.62, material.weeps) * wet * (1.0 - sunk));
    // Under the water a stone stays dark, wet rock with the scan's grain. A thin coat lies over it: pale
    // silt in the hollows of what faces up, olive algae round them, and a thick, pale silt on the sides,
    // whose shade would else let the mirrored sky paint them one dark blue. The foot lies in
    // soft shade.
    if (sunk > 0.0) {
        let up = smoothstep(-0.1, 0.75, n.y);
        let patchy = value3(p * 2.3 + 47.0) + 0.5 * (value3(p * 8.0 + 13.0) - 0.5);
        let hollow = 1.0 - smoothstep(0.25, 0.75, rock.a + 0.5 * (fine - 0.5));
        let coat = mix(vec3f(0.3, 0.29, 0.22), mix(vec3f(0.07, 0.078, 0.042), vec3f(0.17, 0.155, 0.11), hollow), up);
        let laid = (1.0 - covered) * mix(0.6 + 0.35 * smoothstep(0.3, 0.7, patchy), 0.65 * smoothstep(0.3, 0.7, patchy + 0.3 * (hollow - 0.5)), up);
        var coated = mix(s.baseColor * mix(1.0, veins, 0.6), coat * veins, laid);
        coated *= ripple_light(p, n, material.water - p.y, max(length(dx), length(dy)), material.ripples, engine_frame.sun_direction.xyz, frame.time);
        s.baseColor = mix(s.baseColor, coated * UNDER_WATER * (1.0 - 0.4 * low), sunk);
    }
    // The rock darkens toward the cloud that keeps its foot damp, along an uneven line. It soaks the
    // damp up, so it turns dark and cool and gains no shine.
    if (material.damp > 0.0) {
        let height = p.y + 5.0 * (value3(vec3f(p.x * 0.45, p.y * 0.1, p.z * 0.45) + 17.0) - 0.5) + 1.2 * (fine - 0.5);
        let soaked = material.damp * (1.0 - smoothstep(material.dampTo, material.dampFrom, height));
        s.baseColor *= mix(vec3f(1.0), vec3f(0.34, 0.34, 0.34), soaked);
    }
    // Dry rock is rough. A boulder's wet band shines above the water alone, and a wall's damp
    // streaks have only a dull sheen.
    s.roughness = mix(max(roughness, mix(0.74, 0.9, material.worn)), select(0.7, 0.5, material.splash > 0.0), wet * smoothstep(-0.03, 0.01, p.y - material.water));
    // The water takes the shine off what lies in it.
    s.roughness = mix(s.roughness, 1.0, sunk);
    s.occlusion = occlusion;
    s.occlusionDirect = 1.0;
    return s;
}
`;

/** How a mesh wears the mossy rock. */
export interface MossyRock {
	/** The meters that one repeat of the rock and of the moss cover. */
	readonly rockTile?: number;
	readonly mossTile?: number;
	/** How deep the rock's relief reads: 1 for the scan's own. */
	readonly relief?: number;
	/** The least share of moss, from 0, where the colors alone decide, to 1, all moss. */
	readonly moss?: number;
	/** How dark the thin cracks run down the rock, from 0 to 1. */
	readonly cracks?: number;
	/** How wet the rock is, from 0 to 1: wet rock is darker and smoother. */
	readonly wet?: number;
	/** How wet the streaks are where water seeps down a steep face, from 0, for none, to 1. */
	readonly seeps?: number;
	/** How many more of the streaks start under the turf at the cliff's rim, from 0 to 1. */
	readonly weeps?: number;
	/** How much moss grows in patches on the damp parts of the face, from 0 to 1. */
	readonly crevices?: number;
	/** How far the rock is a worn boulder, from 0 to 1: smooth, with few cracks, soft colors and lichen. */
	readonly worn?: number;
	/** How high over the water a wet rock's dark band reaches, in meters: 0 for a rock wet all over. */
	readonly splash?: number;
	/**
	 * How dark the rock turns toward its damp foot, from 0, for none, to 1, and the heights at which
	 * it starts to and is as dark as it gets.
	 */
	readonly damp?: { readonly share: number; readonly from: number; readonly to: number };
	/** How much of the moss that the colors paint grows, from 0 to 1. */
	readonly growth?: number;
	/** How much moss grows on ledges of bare rock, from 0 to 1. */
	readonly ledges?: number;
	/** How high the ground's own moss, litter and gravel climb the rock's foot, in meters: 0 for none. */
	readonly foot?: number;
	/** 1 for a rock that the ground climbs only below the water, 0 for one that it climbs everywhere. */
	readonly drowned?: number;
	/**
	 * Which faces cast the rock's shadow. The lit faces of a stone on the ground cast too, so its
	 * shadow starts at its very foot and leaves no bright line.
	 */
	readonly shadowSide?: 'auto' | 'both';
	/** A color that multiplies the mesh's own, for a mesh with plain white ones. */
	readonly tone?: string;
}

/**
 * The rock that wears moss, on a mesh whose vertex colors set its tones. A mesh in one `tone` carries
 * white colors, so every rock of the scene draws with one GPU program.
 */
export const mossyRock = (
	materials: SketchContext['materials'],
	scans: Scans,
	{
		rockTile = 1.6,
		mossTile = 0.9,
		relief = 1,
		moss = 0,
		cracks = 0,
		wet = 0,
		seeps = 0,
		weeps = 0,
		crevices = 0,
		worn = 0,
		splash = 0,
		foot = 0,
		drowned = 0,
		shadowSide = foot > 0 ? 'both' : 'auto',
		damp = { share: 0, from: 1, to: 0 },
		growth = 1,
		ledges = 0,
		tone,
	}: MossyRock = {},
): Material<ShaderValues> => {
	// The tier's surface keeps each rock's own tones and its shadow side, without the scan layers.
	if (scans.plain)
		return materials.standard({
			vertexColors: true,
			roughness: 0.92,
			shadowSide,
			...(tone !== undefined && { color: tone }),
		});
	return materials.shader({
		wgsl: mossyRockWgsl,
		vertexColors: true,
		shadowSide,
		...(tone !== undefined && { color: tone }),
		uniforms: {
			rockTile,
			mossTile,
			relief,
			moss,
			cracks,
			wet,
			growth,
			ledges,
			water: WATER,
			seeps,
			damp: damp.share,
			dampFrom: damp.from,
			dampTo: damp.to,
			weeps,
			crevices,
			worn,
			splash,
			ripples: 0,
			foot,
			drowned,
			...scans.ground.uniforms,
		},
		textures: { scanColor: scans.color, scanDetail: scans.detail, ...scans.ground.textures },
	});
};

/**
 * A mesh with its colors and no texture coordinates. The rock and the ground take their scans from
 * the place in the world, so all their meshes share one layout and one set of shader builds.
 */
export function withColors({ uvs: _, ...arrays }: MeshArrays, colors = arrays.colors): MeshArrays {
	return { ...arrays, colors };
}

/**
 * How far each lighter form of a loose stone strays from its finest, as a share of its reach at the most,
 * from the finest of them to the lightest.
 */
const PEBBLE_ERRORS = [0.1, 0.2] as const;
/** How far broad planes push a loose stone in and out: little, since the water has worn it round. */
const PEBBLE_FACETS = 0.05;

/**
 * A pebble's mesh: round to a camera just over it, with ever lighter forms down to a few triangles for
 * where it covers a few pixels. One that covers less than a pixel draws nothing.
 */
export function pebble(
	geometry: SketchContext['geometry'],
	seed: number,
	squash: readonly [number, number, number],
): MeshGeometry {
	const at = (detail: number) =>
		geometry.fromArrays({ ...whitened(rock(seed, detail, squash, PEBBLE_FACETS)), levels: false });
	const finest = PEBBLE_ERRORS.length;
	const mesh = at(finest);
	mesh.setLevels(
		PEBBLE_ERRORS.map((error, level) => ({ mesh: at(finest - 1 - level), error })),
		{ fade: false },
	);
	return mesh;
}

/** A mesh of rock with plain white colors, for a material that gives it one tone. */
export function whitened(arrays: MeshArrays): MeshArrays {
	const { length } = arrays.positions as ArrayLike<number>;
	return withColors(arrays, new Float32Array(length).fill(1));
}

/**
 * The dark, weathered stone of the finished rock models: worn round and smooth, moss on
 * what faces up, and a dark wet band where one stands in the creek. The stones of it cast no shadow
 * of their own: `castInside` casts it.
 */
export const boulderRock = (
	materials: SketchContext['materials'],
	scans: Scans,
): Material<ShaderValues> =>
	mossyRock(materials, scans, {
		rockTile: 0.9,
		ledges: 1.6,
		worn: 1,
		wet: 0.85,
		splash: 0.2,
		foot: 0.06,
	});

/** The dark, cracked rock of the banks' cut stones, wet where one stands in the creek. */
export const bankRock = (
	materials: SketchContext['materials'],
	scans: Scans,
): Material<ShaderValues> =>
	mossyRock(materials, scans, {
		rockTile: 0.9,
		relief: 1.5,
		cracks: 0.6,
		wet: 0.85,
		splash: 0.2,
		foot: 0.1,
		shadowSide: 'auto',
	});

/** The size of the hidden copy that casts a boulder's shadow, as a share of the boulder's. */
const CASTER = 0.94;

/**
 * The form that a boulder's hidden copies cast with: its first lighter one, with the lighter ones
 * after it for the maps of wide texels. It strays from the boulder's own form by about half the gap
 * that the copy's size leaves under the skin, so it stays inside the stone.
 */
function casterForm(mesh: MeshGeometry): MeshGeometry {
	const [light, ...lighter] = mesh.levels;
	if (!light) return mesh;
	light.mesh.setLevels(lighter);
	return light.mesh;
}

/**
 * Casts the shadows of a batch of boulders from hidden copies a little inside them, with all their
 * faces, so the shade reaches the ground right up to the foot. The copies lie under the skin, so they
 * blacken no triangle of its lit side in a low sun. The boulders themselves cast none, since a second
 * shadow in the same place shows nothing. `stands` holds the middle of each stone's foot.
 */
export function castInside(
	scene: SketchContext['scene'],
	mesh: MeshGeometry,
	batch: InstanceBatch,
	stands: readonly { readonly x: number; readonly y: number; readonly z: number }[],
	material: Material,
): void {
	const inside = scene.createInstances(casterForm(mesh), stands.length, {
		material,
		castShadows: true,
		receiveShadows: false,
		layers: CASTER_LAYER,
	});
	inside.rotations.set(batch.rotations);
	inside.scales.set(batch.scales.map((scale) => scale * CASTER));
	stands.forEach(({ x, y, z }, row) => {
		[x, y, z].forEach((foot, axis) => {
			const k = row * 3 + axis;
			inside.positions[k] = foot + ((batch.positions[k] as number) - foot) * CASTER;
		});
	});
	inside.markDirty();
}

/** The material of the hidden copies: any rock whose lit faces cast too, so it adds no GPU program. */
export const boulderCaster = (materials: SketchContext['materials'], scans: Scans): Material =>
	mossyRock(materials, scans, { shadowSide: 'both' });

/**
 * Stands one mesh of rock at the scene's origin. It draws as a batch of one copy, so it shares the GPU
 * programs of the scattered rocks, and the scene starts with fewer to build.
 */
export function standRock(
	scene: SketchContext['scene'],
	mesh: MeshGeometry,
	material: Material,
): void {
	const batch = scene.createInstances(mesh, 1, {
		material,
		castShadows: true,
		receiveShadows: true,
	});
	batch.rotations.set([0, 0, 0, 1]);
	batch.scales.set([1, 1, 1]);
	batch.markDirty();
}
