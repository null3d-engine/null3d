// The statue's surface: old bronze, dark and brown where rain polishes it, with grey-green patina over
// the rest. The model's own map gives the folds and part of where the patina lies. The patina runs
// down the body in uneven streaks and gathers where the metal faces up, so no part, such as the face,
// stands out brighter than its neighbours.
import type { Material, SketchContext } from '@null3d/engine';
import type { Part } from '../../lib/blender-models';

const bronzeWgsl = /* wgsl */ `
#import null3d::noise::{fbm3}

var colorMap: texture_2d<f32>;
var normalMap: texture_2d<f32>;
var ormMap: texture_2d<f32>;

const BROWN: vec3f = vec3f(0.17, 0.105, 0.055);
const PATINA: vec3f = vec3f(0.13, 0.205, 0.165);

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let texel = textureSample(colorMap, colorMapSampler, input.uv).rgb;
    let bent = textureSample(normalMap, normalMapSampler, input.uv).xyz * 2.0 - 1.0;
    let orm = textureSample(ormMap, ormMapSampler, input.uv).rgb;
    // The model has no tangents, so its frame comes from how the position and the texture
    // coordinates change across the screen.
    let dp1 = dpdx(input.relativePosition);
    let dp2 = dpdy(input.relativePosition);
    let duv1 = dpdx(input.uv);
    let duv2 = dpdy(input.uv);
    let n = s.normal;
    let across1 = cross(n, dp1);
    let across2 = cross(dp2, n);
    let t = across2 * duv1.x + across1 * duv2.x;
    let b = across2 * duv1.y + across1 * duv2.y;
    let scale = inverseSqrt(max(max(dot(t, t), dot(b, b)), 1e-20));
    let mapped = normalize(t * (bent.x * scale) + b * (bent.y * scale) + n * bent.z);
    s.normal = mapped;
    s.diffuseNormal = mapped;
    s.ambientNormal = mapped;
    let light = dot(texel, vec3f(0.2126, 0.7152, 0.0722));
    let green = clamp((texel.g - texel.r) / max(texel.g, 0.01), 0.0, 1.0);
    let p = input.worldPosition;
    let streaks = fbm3(vec3f(p.x * 2.6, p.y * 0.5, p.z * 2.6), 4) * 0.5 + 0.5;
    let grain = fbm3(p * 9.0, 3) * 0.5 + 0.5;
    let aged = smoothstep(0.3, 0.75, 0.3 * green + 0.45 * streaks + 0.2 * grain + 0.25 * max(n.y, 0.0));
    // The map's light and dark keep the folds, within a narrow range.
    let fold = 0.6 + 0.75 * smoothstep(0.0, 0.16, light);
    s.baseColor = mix(BROWN, PATINA, aged) * fold * (0.85 + 0.3 * grain);
    s.metalness = mix(0.75, 0.1, aged);
    s.roughness = mix(0.42, 0.78, aged) + 0.1 * (grain - 0.5);
    s.occlusion = orm.r;
    return s;
}
`;

/** The statue's bronze, over its model's own maps. */
export const bronze = (
	materials: SketchContext['materials'],
	{ maps, material }: Part,
): Material =>
	maps.map && maps.normalMap && maps.metalnessRoughnessMap
		? materials.shader({
				wgsl: bronzeWgsl,
				textures: {
					colorMap: maps.map,
					normalMap: maps.normalMap,
					ormMap: maps.metalnessRoughnessMap,
				},
			})
		: material;
