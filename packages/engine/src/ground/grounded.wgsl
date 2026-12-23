// The surface of an object that grows out of the ground. Near its foot it wears the maps of the two
// strongest layers that lie there, folded up its sides, and higher up it wears its own maps.
#import null3d::ground::{
    ground_distance, ground_fold, ground_height, ground_normal, ground_place, ground_reach, ground_share,
    ground_sides, ground_strongest, ground_tilt, ground_tint, ground_turn, ground_weights,
}

struct Uniforms {
    // Where the ground picture lies: its coordinates are xz * zw + xy.
    groundArea: vec4f,
    // x: the width of a texel in the picture's coordinates; y: that width in meters; z: the height
    // that the picture counts from.
    groundGrid: vec3f,
    // How high the ground climbs in meters.
    climb: f32,
    // The meters that one repeat of each layer's maps covers.
    tiles: vec4f,
    // Each layer's roughness, and how strongly its normals tilt the light.
    layerRoughness: vec4f,
    layerNormals: vec4f,
    softness: f32,
    // How strongly the object's own normals tilt the light.
    normalScale: f32,
    // How often the object's maps repeat over its texture coordinates.
    repeats: f32,
    // Which maps the material has, one to a bit.
    maps: f32,
}

const GROUND_SURFACE: u32 = 1u;
const OWN_NORMALS: u32 = 2u;
const OWN_SURFACE: u32 = 4u;
const HEIGHT_IN_ALPHA: u32 = 8u;

var groundHeights: texture_2d<f32>;
var groundTints: texture_2d<f32>;
var groundColors: texture_2d_array<f32>;
var groundSurfaces: texture_2d_array<f32>;
var ownColor: texture_2d<f32>;
var ownNormal: texture_2d<f32>;

fn has(bit: u32) -> bool {
    return (u32(material.maps) & bit) != 0u;
}

// The slope of a map's normal texel, from its red and green.
fn slope_of(texel: vec2f) -> vec2f {
    // The two coordinates of a unit normal never reach one together, so a white texel is a map
    // whose image is still on its way.
    if (texel.x + texel.y > 1.9) {
        return vec2f(0.0);
    }
    let tilt = texel * 2.0 - 1.0;
    return tilt / sqrt(max(1.0 - dot(tilt, tilt), 0.04));
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let place = input.worldPosition;
    let across = dpdx(place);
    let down = dpdy(place);
    let uv = input.uv * material.repeats;
    let uv_across = dpdx(uv);
    let uv_down = dpdy(uv);

    // The object's own maps.
    let own = textureSample(ownColor, ownColorSampler, uv);
    let detail = textureSample(ownNormal, ownNormalSampler, uv);
    s.baseColor *= own.rgb;
    var normal = input.normal;
    if (has(OWN_NORMALS)) {
        let slope = slope_of(detail.rg) * material.normalScale;
        // The directions in which the texture coordinates grow along the surface. The way that
        // rows run on the screen turns both cross products alike, so it cancels out.
        let q1 = cross(down, input.normal);
        let q0 = cross(input.normal, across);
        let tangent = q1 * uv_across.x + q0 * uv_down.x;
        let bitangent = q1 * uv_across.y + q0 * uv_down.y;
        let size = max(dot(tangent, tangent), dot(bitangent, bitangent));
        let facing = sign(dot(cross(across, down), input.normal));
        let bend = (tangent * slope.x + bitangent * slope.y) * facing * inverseSqrt(max(size, 1e-20));
        normal = normalize(input.normal + bend);
    }
    if (has(OWN_SURFACE)) {
        s.roughness *= detail.b;
        s.occlusion = detail.a;
    }

    // How high the place stands above the ground. Past the picture's edge no ground is known.
    let at = place.xz * material.groundArea.zw + material.groundArea.xy;
    let held = textureSampleLevel(groundHeights, groundHeightsSampler, at, 0.0);
    let height = ground_height(held, material.groundGrid);
    let above = place.y - height;
    let above_across = dpdx(above);
    let above_down = dpdy(above);
    let known = all(at >= vec2f(0.0)) && all(at <= vec2f(1.0));
    if (known && above < material.climb * 6.0) {
        let next = material.groundGrid.x;
        let along_x = textureSampleLevel(groundHeights, groundHeightsSampler, at + vec2f(next, 0.0), 0.0);
        let along_z = textureSampleLevel(groundHeights, groundHeightsSampler, at + vec2f(0.0, next), 0.0);
        let lie = ground_normal(
            height,
            ground_height(along_x, material.groundGrid),
            ground_height(along_z, material.groundGrid),
            material.groundGrid.y,
        );
        let away = ground_distance(above, lie);
        let reach = ground_reach(material.climb, input.normal, place);
        if (away < reach * 2.0) {
            let tint = ground_tint(textureSampleGrad(
                groundTints, groundTintsSampler, at,
                across.xz * material.groundArea.zw, down.xz * material.groundArea.zw,
            ));
            let weights = ground_strongest(ground_weights(held));
            let sides = ground_sides(input.normal);
            let turn = ground_turn(input.normal, away, reach);
            var color = vec4f(0.0);
            var rough = 0.0;
            var open = 0.0;
            var tilt = vec3f(0.0);
            var total = 0.0;
            for (var layer = 0; layer < 4; layer++) {
                let weight = weights[layer];
                if (weight <= 0.0) {
                    continue;
                }
                let tile = 1.0 / material.tiles[layer];
                var layer_color = vec4f(0.0);
                var layer_surface = vec2f(0.0);
                var layer_tilt = vec3f(0.0);
                for (var side = 0; side < 3; side++) {
                    let share = sides[side];
                    if (share <= 0.0) {
                        continue;
                    }
                    let fold = ground_fold(input.normal, side);
                    let map_uv = ground_place(place, above, fold) * tile;
                    let map_across = ground_place(across, above_across, fold) * tile;
                    let map_down = ground_place(down, above_down, fold) * tile;
                    layer_color += share * textureSampleGrad(
                        groundColors, groundColorsSampler, map_uv, layer, map_across, map_down,
                    );
                    if (has(GROUND_SURFACE)) {
                        let texel = textureSampleGrad(
                            groundSurfaces, groundSurfacesSampler, map_uv, layer, map_across, map_down,
                        );
                        layer_surface += share * texel.ba;
                        // The relief turns with the normal: at the contact it tilts the light as on the ground.
                        layer_tilt += share * ground_tilt(slope_of(texel.rg), fold * (1.0 - turn));
                    } else {
                        layer_surface += vec2f(share);
                    }
                }
                // A higher texel wins the meeting of two layers, as it does on the ground.
                let blend = weight * max(layer_color.a * 2.0, 0.001);
                color += layer_color * blend;
                rough += layer_surface.x * material.layerRoughness[layer] * blend;
                open += layer_surface.y * blend;
                tilt += layer_tilt * (material.layerNormals[layer] * blend);
                total += blend;
            }
            let part = 1.0 / max(total, 1e-5);
            color *= part;
            let bright = dot(own.rgb, vec3f(0.2126, 0.7152, 0.0722));
            let own_height = select(sqrt(bright), own.a, has(HEIGHT_IN_ALPHA));
            let share = ground_share(away, reach, color.a, own_height, material.softness);
            let base = normalize(mix(input.normal, lie, turn));
            tilt *= part;
            let grown = normalize(base + tilt - base * dot(tilt, base));
            s.baseColor = mix(s.baseColor, color.rgb * tint.rgb, share);
            s.roughness = mix(s.roughness, rough * part * tint.a, share);
            s.metalness *= 1.0 - share;
            s.occlusion = mix(s.occlusion, open * part, share);
            normal = normalize(mix(normal, grown, share));
        }
    }
    s.roughness = clamp(s.roughness, 0.03, 1.0);
    s.normal = normal;
    s.diffuseNormal = normal;
    s.ambientNormal = normal;
    return s;
}
