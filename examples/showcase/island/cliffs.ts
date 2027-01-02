// The bare rock of the island's steep cuts, close to the roads. The model file holds its shape, in
// square tiles that leave the view apart, as `cliff-shape.ts` says. The rock wears a scanned cliff
// from the side that it faces, so nothing on it stretches.
import type { LoadGltfOptions, Mesh, Prefab, SketchContext } from '@null3d/engine';
import { partsOf } from '../../lib/blender-models';
import { sampleUrl } from '../../lib/samples';
import { TIER_CLIFF_STRAY } from './parts';
import { SCANS, type TownScans } from './surfaces';

/** The file that holds the rock. */
export const CLIFFS_MODEL = sampleUrl('sources/showcase/island-cliffs/cliffs.glb');
/** The distance from the eye to which a tile draws, in meters. */
const REACH = 260;

const CLIFF = /* wgsl */ `
#import null3d::noise::{fbm3, value3}

struct Uniforms {
    // The scan's layer, the repeats that a meter holds, and its mean color.
    layer: f32,
    repeats: f32,
    mean: vec3f,
}

var scanColor: texture_2d_array<f32>;
var scanNormal: texture_2d_array<f32>;
var scanRough: texture_2d_array<f32>;

/// What a side of the rock shows: its color as a share of the scan's mean, and how it leans.
struct Side {
    share: vec3f,
    height: f32,
    lean: vec3f,
    occlusion: f32,
}

/// The scan as it lies on a side of the rock that faces out, with right and up along it.
fn side(place: vec2f, dx: vec2f, dy: vec2f, right: vec3f, up: vec3f) -> Side {
    let layer = i32(material.layer + 0.5);
    let color = textureSampleGrad(scanColor, scanColorSampler, place, layer, dx, dy).rgb;
    let lie = textureSampleGrad(scanNormal, scanNormalSampler, place, layer, dx, dy).ga * 2.0 - 1.0;
    let deep = textureSampleGrad(scanRough, scanRoughSampler, place, layer, dx, dy).ga;
    return Side(color / material.mean, deep.x, right * lie.x + up * lie.y, deep.y);
}

/// The scan on the rock from its two sides and from above, at repeats to a meter. Where the rock turns
/// from one to the other, the stone that stands higher wins, so the change follows the scan's cracks.
fn sides(p: vec3f, dp1: vec3f, dp2: vec3f, n: vec3f, repeats: f32) -> Side {
    let facing = sign(n + vec3f(1e-5));
    let part = pow(abs(n) + vec3f(1e-4), vec3f(5.0));
    let share = part / (part.x + part.y + part.z);
    var rights = array<vec3f, 3>(vec3f(0.0, 0.0, -facing.x), vec3f(1.0, 0.0, 0.0), vec3f(facing.z, 0.0, 0.0));
    var ups = array<vec3f, 3>(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), vec3f(0.0, 1.0, 0.0));
    var sum = Side(vec3f(0.0), 0.0, vec3f(0.0), 0.0);
    var whole = 0.0;
    for (var k = 0u; k < 3u; k++) {
        if (share[k] < 0.03) {
            continue;
        }
        let right = rights[k];
        let up = ups[k];
        let seen = side(
            vec2f(dot(p, right), -dot(p, up)) * repeats + 0.37 * f32(k),
            vec2f(dot(dp1, right), -dot(dp1, up)) * repeats,
            vec2f(dot(dp2, right), -dot(dp2, up)) * repeats,
            right,
            up,
        );
        let weight = share[k] * exp2(8.0 * (seen.height + share[k]));
        sum.share += seen.share * weight;
        sum.height += seen.height * weight;
        sum.lean += seen.lean * weight;
        sum.occlusion += seen.occlusion * weight;
        whole += weight;
    }
    return Side(sum.share / whole, sum.height / whole, sum.lean / whole, sum.occlusion / whole);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let dp1 = dpdx(input.relativePosition);
    let dp2 = dpdy(input.relativePosition);
    let n = s.normal;
    // The beds wander, so the scan's own repeat never lines up along a long face.
    let p = input.worldPosition + vec3f(0.0, 0.8 * value3(input.worldPosition * 0.13), 0.0);
    let rock = sides(p, dp1, dp2, n, material.repeats);
    var share = mix(vec3f(dot(rock.share, vec3f(0.3, 0.59, 0.11))), rock.share, 0.7);
    var lean = rock.lean * 1.2;
    var occlusion = rock.occlusion;
    // From a few steps away the scan's own texels show, so the same rock lies over it much smaller.
    let near = 1.0 - smoothstep(7.0, 18.0, length(input.relativePosition));
    if (near > 0.0) {
        let fine = sides(p.zyx + 3.0, dp1.zyx, dp2.zyx, n.zyx, material.repeats * 4.7);
        share *= mix(1.0, clamp(dot(fine.share, vec3f(0.3, 0.59, 0.11)), 0.5, 1.7), 0.55 * near);
        lean += fine.lean.zyx * 0.7 * near;
        occlusion *= mix(1.0, fine.occlusion, 0.6 * near);
    }
    // Pale limestone, warmer and darker in patches meters wide.
    let broad = value3(input.worldPosition * 0.21 + 3.0);
    var color = mix(vec3f(0.36, 0.3, 0.21), vec3f(0.52, 0.47, 0.38), broad) * share;
    // A bed's foot lies in the shelter of the ledge below it, where dirt gathers.
    color *= 0.72 + 0.28 * smoothstep(0.0, 0.3, input.vertexColor.g);
    var mapped = normalize(n + lean);
    // Soil and dry grass lie on the ledges, in a ragged line along the rock.
    let level = n.y + 0.16 * (fbm3(input.worldPosition * 1.9, 2u) + rock.height - 0.6);
    let soil = max(smoothstep(0.62, 0.74, level), 1.0 - smoothstep(0.1, 0.45, input.vertexColor.r + 0.2 * (rock.height - 0.5)));
    let ground = mix(vec3f(0.34, 0.26, 0.15), vec3f(0.27, 0.25, 0.11), smoothstep(0.35, 0.65, value3(input.worldPosition * 1.3)))
        * (0.7 + 0.6 * value3(input.worldPosition * 17.0));
    color = mix(color, ground, 0.9 * soil);
    mapped = normalize(mix(mapped, n, 0.7 * soil));
    s.baseColor = color;
    s.roughness = 0.93;
    s.occlusion = mix(occlusion, 1.0, soil);
    s.normal = mapped;
    s.diffuseNormal = mapped;
    s.ambientNormal = mapped;
    return s;
}
`;

/** Loads the rock. */
export function loadCliffs({ assets }: SketchContext, load?: LoadGltfOptions): Promise<Prefab> {
	return assets.loadGltf(CLIFFS_MODEL, load);
}

/**
 * Skins the steep cuts by the roads with the loaded rock. Each tile stands once, so each is a mesh of
 * its own: a batch for every tile would use up the engine's room for batches. `coarser`, at a page
 * start in the lowest quality tier, makes the tiles take their coarse level from nearer.
 */
export function standCliffs(
	ctx: SketchContext,
	model: Prefab,
	scans: TownScans,
	coarser = false,
): Mesh[] {
	const part = partsOf(model);
	const material = scans.plain
		? ctx.materials.standard({ vertexColors: true, roughness: 0.93 })
		: ctx.materials.shader({
				wgsl: CLIFF,
				vertexColors: true,
				roughness: 0.93,
				uniforms: {
					layer: SCANS.cliff.layer,
					repeats: 1 / SCANS.cliff.tile,
					mean: SCANS.cliff.mean,
				},
				textures: { scanColor: scans.color, scanNormal: scans.normal, scanRough: scans.rough },
			});
	const tiles: Mesh[] = [];
	for (let name = 'cliff-0'; model.find(name); name = `cliff-${tiles.length}`) {
		const { mesh, position, rotation, scale } = part(name);
		if (coarser && mesh.levels.length > 0)
			mesh.setLevels(
				mesh.levels.map((level) =>
					level.error === undefined ? level : { ...level, error: level.error * TIER_CLIFF_STRAY },
				),
			);
		const tile = ctx.scene.createMesh({
			mesh,
			material,
			position,
			rotation,
			scale,
			castShadows: false,
			receiveShadows: true,
		});
		tile.setDrawRange(0, REACH);
		tiles.push(tile);
	}
	return tiles;
}
