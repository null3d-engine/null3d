// The surface of an object that grows out of the ground. Near its foot it wears the maps of the two
// strongest layers that lie there, folded up its sides, and higher up it wears its own maps.
#import null3d::ground::{
    ground_away, ground_beside, ground_distance, ground_fold, ground_height, ground_known,
    ground_normal, ground_place, ground_reach, ground_share, ground_sides, ground_soak,
    ground_strongest, ground_tilt, ground_tint, ground_turn, ground_weights, ground_wet,
}

struct Uniforms {
    // Where the ground picture lies: its coordinates are xz * zw + xy.
    groundArea: vec4f,
    // The height that the picture counts from.
    groundBase: f32,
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

var groundHeights: texture_2d_array<f32>;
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

// The ground's shape at the picture's coordinates, blended from the four texels around them. A
// filtered read may round the coarse part of the height, and then the band would jump in steps.
fn shape_at(at: vec2f) -> vec4f {
    let size = vec2f(textureDimensions(groundHeights));
    let spot = clamp(at * size - 0.5, vec2f(0.0), size - 1.0);
    let low = vec2i(spot);
    let high = min(low + 1, vec2i(size) - 1);
    let part = spot - vec2f(low);
    let near = mix(
        textureLoad(groundHeights, low, 0, 0),
        textureLoad(groundHeights, vec2i(high.x, low.y), 0, 0),
        part.x,
    );
    let far = mix(
        textureLoad(groundHeights, vec2i(low.x, high.y), 0, 0),
        textureLoad(groundHeights, high, 0, 0),
        part.x,
    );
    return mix(near, far, part.y);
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
        s.occlusionDirect = 1.0;
    }

    // How high the place stands above the ground.
    let at = place.xz * material.groundArea.zw + material.groundArea.xy;
    let known = ground_known(at);
    let shape = shape_at(at);
    let above = place.y - ground_height(shape, material.groundBase);
    let above_across = dpdx(above);
    let above_down = dpdy(above);
    // The object's own light fades out before the edge of its lit side, where the shadow of both
    // faces would show the dark shapes of triangles under a normal map. The foot takes the ground's shade.
    s.faceShade = 1.0;
    if (known > 0.0) {
        let lie = ground_normal(shape);
        // The band sinks into the ground toward the picture's edge, so nothing cuts it there.
        let reach = ground_reach(material.climb, input.normal, place) * known;
        let away = ground_away(ground_distance(above, lie), reach);
        if (away < reach * 2.0) {
            let tint = ground_tint(textureSampleGrad(
                groundTints, groundTintsSampler, at,
                across.xz * material.groundArea.zw, down.xz * material.groundArea.zw,
            ));
            let cover = textureSampleLevel(groundHeights, groundHeightsSampler, at, 1, 0.0);
            let weights = ground_strongest(ground_weights(cover));
            let sides = ground_sides(input.normal);
            let turn = ground_turn(input.normal, away, reach);
            // The foot takes the shade of the ground that touches it, as it takes that ground's normal.
            let rise = -engine_frame.sun_direction.y;
            s.shadowOffset = ground_beside(input.normal, above, reach, rise) * turn;
            // A lamp's shadow starts a little behind its object, so its light comes from farther out.
            s.lampOffset = ground_beside(input.normal, above, reach, 1.0) * turn;
            s.faceShade = 1.0 - turn;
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
            let wet = ground_wet(cover.a, color.a);
            tilt *= part * (1.0 - 0.6 * wet);
            let grown = normalize(base + tilt - base * dot(tilt, base));
            s.baseColor = mix(s.baseColor, ground_soak(color.rgb * tint.rgb, wet), share);
            // Wet ground's shine fades as the light turns to the object, or the turn would catch the sun
            // in a row of white sparks.
            s.roughness = mix(s.roughness, rough * part * mix(1.0, tint.a, turn), share);
            s.metalness *= 1.0 - share;
            s.occlusion = mix(s.occlusion, open * part, share);
            s.occlusionDirect = mix(s.occlusionDirect, 1.0, share);
            normal = normalize(mix(normal, grown, share));
        }
    }
    s.roughness = clamp(s.roughness, 0.03, 1.0);
    s.normal = normal;
    return s;
}
