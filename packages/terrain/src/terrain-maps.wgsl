// The ground's surface with full material maps: up to four layers, each with a color, a height, a
// normal, a roughness and an occlusion, blended by a splat map and by the layers' own heights. Two
// texture arrays hold the maps, so one read of each gives a layer everything it needs:
//   - layerColors: the color, and the height in alpha;
//   - layerSurfaces: the tangent-space normal's x and y, the roughness and the occlusion.
//
// Three things more shape the ground. Wide patches vary its tint, brightness and roughness. A layer
// can read its maps from shifted places, patch by patch, which hides that they repeat. Water darkens
// the ground and smooths it, from a height band or from a map of the place.
//
// A layer with no weight at a pixel reads nothing there, and neither does a side of a face that the
// pixel does not show, so the cost follows what the pixel shows and not what the ground offers.
var splatMap: texture_2d<f32>;
var layerColors: texture_2d_array<f32>;
var layerSurfaces: texture_2d_array<f32>;
// The ground's baked normal as x and z in red and green, and how wet the place is in blue.
var groundMap: texture_2d<f32>;
// Smooth tiling noise: the tint, the brightness, the shift of a layer's maps, and the roughness.
var patchNoise: texture_2d<f32>;

struct Uniforms {
    // The meters that one repeat of each layer's maps covers.
    tiles: vec4f,
    // Three bytes for each layer: how strongly its height sets its weight, its roughness, and half
    // of its normals' strength.
    layerBlend: vec4f,
    // Three bytes for each layer: how much the patches vary it, how much water darkens it, and a
    // byte whose top bit hides the repeat and whose other bits hold how many times wider the far
    // tile is, in quarters.
    layerLook: vec4f,
    // x: the ground's width and depth in meters; y: its metalness; z: the features that are on, one
    // to a bit; w: the roughness of soaked ground.
    ground: vec4f,
    // The base-2 logarithm of the patches' tint, and in w that of their brightness.
    patchTint: vec4f,
    // x: the selection's scale, in screen pixels per world meter of a block's cell, or 0 to leave
    // every block where it is; y: the faces along each side of a block's grid.
    selection: vec2f,
    // x: how many repeats of the noise one meter covers; y: how far the patches move the roughness.
    patchScale: vec2f,
    // x: the height of the water in meters; y: one over the height that the wet band covers.
    water: vec2f,
}

const BAKED_NORMALS: u32 = 1u;
const STEEP_FACES: u32 = 2u;
const SURFACES: u32 = 4u;
const PATCHES: u32 = 8u;
const WET_MAP: u32 = 16u;
const WET_BAND: u32 = 32u;
// The quality preset's savings. The first narrows the bands where a layer reads its maps twice. The
// second drops the reads that show least: a layer or a side of a face with little weight, the
// finer noise, the hidden repeat of every layer but the main one, and the sharper reads at a slant.
const NARROW_JOINS: u32 = 64u;
const FEW_READS: u32 = 128u;
// The lowest quality tier's coarser ground: each layer reads its color alone, with no hidden repeat,
// and the ground draws no variation patches and keeps no relief, roughness or occlusion maps. The
// material leaves out the surface and patch flags with it; steep faces still map from the sides
// when the ground sets them.
const COARSE: u32 = 256u;

// The weight under which a layer, or one side of a face, adds nothing that a pixel can show.
const NO_WEIGHT: f32 = 0.004;
// What `FEW_READS` takes off every layer's weight and off every side's, so the small ones go without
// an edge, and the weight from which a layer still hides its repeat.
const LAYER_CUT: f32 = 0.12;
const SIDE_CUT: f32 = 0.25;
const MAIN_LAYER: f32 = 0.5;
// How many repeats of a layer's maps one repeat of the noise covers where the maps shift, and how
// many shifts the noise's range holds.
const SHIFT_SPAN: f32 = 16.0;
const SHIFT_STEPS: f32 = 10.0;
// The pixels that one repeat of a map covers below which its detail has averaged out, so a shift
// would show nothing.
const SHIFT_PIXELS: f32 = 4.0;
// The base-2 logarithm of the pixels that one repeat of a map covers half way through the hand-over
// to the far tile, where the map's own detail shrinks out of sight, and half the hand-over's span on
// that scale, whole and narrowed.
const FAR_MIDDLE: f32 = 6.0;
const FAR_SPAN: f32 = 1.0;
const FAR_SPAN_NARROW: f32 = 0.25;
// Half the share of a step over which one shift of a layer's maps blends into the next, whole and
// narrowed.
const JOIN_SPAN: f32 = 0.2;
const JOIN_SPAN_NARROW: f32 = 0.06;

// Each block morphs toward its parent block's surface as the camera pulls away, so a block that
// hands over to a coarser one does not pop. The block's vertex record holds the parent grid's
// height at the vertex, the block's size in meters, and the lowest and highest height of the
// block's ground. The size gives the block's cell, which the selection's scale turns into the
// distance at which the block splits; the parent's split lies twice as far. The distance is the
// one that the selection measured: to the nearest point of the block's footprint and its height
// box, so a block's own split leaves it at its own surface and a parent's split leaves it at the
// parent's.
fn vertexOffset(input: VertexInput) -> vec3f {
    let scale = material.selection.x;
    let block = input.vertexRecord.y;
    if (scale <= 0.0 || block <= 0.0) {
        return vec3f(0.0);
    }
    let half = block * 0.5;
    let centerX = object.position.x + half;
    let centerZ = object.position.z + half;
    let dx = max(abs(camera.position.x - centerX) - half, 0.0);
    let dz = max(abs(camera.position.z - centerZ) - half, 0.0);
    let low = input.vertexRecord.z;
    let high = input.vertexRecord.w;
    let dy = max(max(low - camera.position.y, camera.position.y - high), 0.0);
    let away = sqrt(dx * dx + dy * dy + dz * dz);
    let own = (block / material.selection.y) * scale;
    let parent = own * 2.0;
    let t = clamp((away - own) / max(parent - own, 0.0001), 0.0, 1.0);
    return vec3f(0.0, (input.vertexRecord.x - input.position.y) * t, 0.0);
}

// One byte of each of four packed numbers, from 0 to 1.
fn bytes(packed: vec4f, shift: u32) -> vec4f {
    return vec4f((vec4u(packed) >> vec4u(shift)) & vec4u(255u)) / 255.0;
}

// True when the ground has the feature or takes the saving of this bit.
fn has(bit: u32) -> bool {
    return (u32(material.ground.z) & bit) != 0u;
}

// The mip level of a map of `width` texels whose coordinates move by `across` and `down` to the next
// pixels.
fn level_of(across: vec2f, down: vec2f, width: u32) -> f32 {
    return 0.5 * log2(max(max(dot(across, across), dot(down, down)), 1e-20)) + log2(f32(width));
}

// A layer's texels at one place.
struct Texels {
    color: vec4f,
    surface: vec4f,
}

fn read_layer(layer: i32, uv: vec2f, across: vec2f, down: vec2f, surfaces: bool) -> Texels {
    var texels: Texels;
    if (has(FEW_READS)) {
        // One level for both reads, a little sharp, as the longer way across the pixel sets it.
        let level = level_of(across, down, textureDimensions(layerColors).x) - 0.5;
        texels.color = textureSampleLevel(layerColors, layerColorsSampler, uv, layer, level);
        texels.surface = vec4f(0.5, 0.5, 1.0, 1.0);
        if (surfaces) {
            texels.surface = textureSampleLevel(layerSurfaces, layerSurfacesSampler, uv, layer, level);
        }
        return texels;
    }
    texels.color = textureSampleGrad(layerColors, layerColorsSampler, uv, layer, across, down);
    texels.surface = vec4f(0.5, 0.5, 1.0, 1.0);
    if (surfaces) {
        texels.surface = textureSampleGrad(layerSurfaces, layerSurfacesSampler, uv, layer, across, down);
    }
    return texels;
}

// Where the maps shift to at step `i`: a low-discrepancy sequence, so two steps that meet lie far
// apart on the map.
fn shift_at(i: f32) -> vec2f {
    return fract(i * vec2f(0.75487767, 0.56984029));
}

// A layer's texels with the repeat hidden. Slow noise walks through steps, and each step reads the
// maps at a place of its own. Between two steps both are read, and the higher texel wins, so the
// join follows the maps' detail and keeps their contrast. The maps shift and never turn, so ripples
// and strata keep their direction and the normals stay right.
fn read_shifted(layer: i32, uv: vec2f, across: vec2f, down: vec2f, surfaces: bool) -> Texels {
    let walk = textureSampleLevel(patchNoise, patchNoiseSampler, uv / SHIFT_SPAN, 0.0).b * SHIFT_STEPS;
    let step_index = floor(walk);
    let join = select(JOIN_SPAN, JOIN_SPAN_NARROW, has(NARROW_JOINS));
    let share = smoothstep(0.5 - join, 0.5 + join, walk - step_index);
    if (share <= 0.0) {
        return read_layer(layer, uv + shift_at(step_index), across, down, surfaces);
    }
    let next = read_layer(layer, uv + shift_at(step_index + 1.0), across, down, surfaces);
    if (share >= 1.0) {
        return next;
    }
    let first = read_layer(layer, uv + shift_at(step_index), across, down, surfaces);
    let lift = (next.color.a - first.color.a) * share * (1.0 - share) * 6.0;
    let blend = saturate(share + lift);
    var texels: Texels;
    texels.color = mix(first.color, next.color, blend);
    texels.surface = mix(first.surface, next.surface, blend);
    return texels;
}

// A layer's texels at one distance, with the repeat hidden where the layer asks for it and a repeat
// still covers enough pixels to be seen.
fn read_tile(layer: i32, uv: vec2f, across: vec2f, down: vec2f, surfaces: bool, hide: bool) -> Texels {
    let extent = max(dot(across, across), dot(down, down));
    if (hide && extent * SHIFT_PIXELS * SHIFT_PIXELS < 1.0) {
        return read_shifted(layer, uv, across, down, surfaces);
    }
    return read_layer(layer, uv, across, down, surfaces);
}

// The two coordinates of a world vector that a map laid along one axis reads: 0 lays it from the
// side along x, 1 from above, and 2 from the side along z.
fn laid(v: vec3f, axis: i32) -> vec2f {
    if (axis == 0) {
        return v.zy;
    }
    if (axis == 1) {
        return v.xz;
    }
    return v.xy;
}

// The world vector of a vector on a map laid along `axis`.
fn unlaid(v: vec2f, axis: i32) -> vec3f {
    if (axis == 0) {
        return vec3f(0.0, v.y, v.x);
    }
    if (axis == 1) {
        return vec3f(v.x, 0.0, v.y);
    }
    return vec3f(v, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let place = input.worldPosition;
    let across = dpdx(place);
    let down = dpdy(place);
    let few = has(FEW_READS);
    let uv = place.xz / material.ground.x + vec2f(0.5);
    // A splat map may hold weights of any sum, so each becomes its share of the whole. The largest of
    // four shares is always above the cut, so every point keeps its main layer.
    var weights = textureSample(splatMap, splatMapSampler, uv);
    weights /= max(dot(weights, vec4f(1.0)), 0.0001);
    if (few) {
        weights = max(weights - LAYER_CUT, vec4f(0.0));
    }
    let baked = textureSample(groundMap, groundMapSampler, uv);
    var patches = vec4f(0.0);
    if (has(PATCHES | WET_BAND)) {
        // A cliff's own height joins the noise's place, so its patches do not streak down the face.
        let lean = vec2f(0.61, -0.47);
        let spread = material.patchScale.x;
        let patch_place = (place.xz + place.y * lean) * spread;
        let level = level_of(
            (across.xz + across.y * lean) * spread,
            (down.xz + down.y * lean) * spread,
            textureDimensions(patchNoise).x,
        );
        patches = textureSampleLevel(patchNoise, patchNoiseSampler, patch_place, level);
        if (!few) {
            // The second read turns and shrinks the noise by amounts that never line up with the
            // first, so the patches show no repeat either.
            let turned = vec2f(
                patch_place.x * 2.13 - patch_place.y * 1.71,
                patch_place.x * 1.71 + patch_place.y * 2.13,
            );
            let fine = textureSampleLevel(
                patchNoise, patchNoiseSampler, turned, level + log2(length(vec2f(2.13, 1.71))),
            );
            patches = patches * 0.64 + fine * 0.36;
        }
        patches = patches * 2.0 - 1.0;
    }

    // The ground's own normal. A baked one stores x and z, and the unit length rebuilds y. A back
    // face turns it toward the camera, as a double-sided surface asks.
    let facing = select(-1.0, 1.0, input.frontFacing);
    var normal = input.normal;
    if (has(BAKED_NORMALS)) {
        let encoded = baked.rg * 2.0 - 1.0;
        normal = normalize(vec3f(encoded.x, sqrt(max(1.0 - dot(encoded, encoded), 0.0)), encoded.y))
            * facing;
    }

    // How much of each layer's maps comes from the side along x, from above, and from the side
    // along z. A map laid from above stretches on a steep face.
    var sides = vec3f(0.0, 1.0, 0.0);
    if (has(STEEP_FACES)) {
        let slant = abs(normal);
        let steep = 1.0 - smoothstep(0.45, 0.75, slant.y);
        let along_z = smoothstep(0.35, 0.65, slant.z / max(slant.x + slant.z, 0.0001));
        sides = vec3f(steep * (1.0 - along_z), 1.0 - steep, steep * along_z);
        if (few) {
            sides = max(sides - SIDE_CUT, vec3f(0.0));
            sides /= sides.x + sides.y + sides.z;
        }
    }

    let surfaces = has(SURFACES);
    let contrast = bytes(material.layerBlend, 0u);
    let roughness = bytes(material.layerBlend, 8u);
    let strength = bytes(material.layerBlend, 16u) * 2.0;
    let varied = bytes(material.layerLook, 0u);
    let porous = bytes(material.layerLook, 8u);
    let reads = (vec4u(material.layerLook) >> vec4u(16u)) & vec4u(255u);

    var total = 0.0;
    var color = vec4f(0.0);
    var rough = 0.0;
    var open = 0.0;
    var vary = 0.0;
    var soak = 0.0;
    // The slope that the layers' normals add, as a world vector: the way down each map's relief.
    var relief = vec3f(0.0);
    for (var layer = 0; layer < 4; layer++) {
        let weight = weights[layer];
        if (weight < NO_WEIGHT) {
            continue;
        }
        let tile = material.tiles[layer];
        let hide = (reads[layer] & 128u) != 0u && (!few || weight > MAIN_LAYER);
        let wider = f32(reads[layer] & 127u) * 0.25;
        var layer_color = vec4f(0.0);
        var layer_rough = 0.0;
        var layer_open = 0.0;
        var layer_relief = vec3f(0.0);
        for (var axis = 0; axis < 3; axis++) {
            let side = sides[axis];
            if (side < NO_WEIGHT) {
                continue;
            }
            let map_uv = laid(place, axis) / tile;
            let map_across = laid(across, axis) / tile;
            let map_down = laid(down, axis) / tile;
            // Far off, a wider tile takes over from the one whose detail has shrunk out of sight, so
            // a distant slope keeps its relief. Only the hand-over between them reads both.
            var far = 0.0;
            if (wider > 1.0) {
                let extent = max(dot(map_across, map_across), dot(map_down, map_down));
                let span = select(FAR_SPAN, FAR_SPAN_NARROW, has(NARROW_JOINS));
                far = smoothstep(-span, span, 0.5 * log2(max(extent, 1e-20)) + FAR_MIDDLE);
            }
            var texels: Texels;
            if (far < 1.0) {
                texels = read_tile(layer, map_uv, map_across, map_down, surfaces, hide);
            }
            if (far > 0.0) {
                let distant = read_tile(
                    layer, map_uv / wider, map_across / wider, map_down / wider, surfaces, hide,
                );
                texels.color = mix(texels.color, distant.color, far);
                texels.surface = mix(texels.surface, distant.surface, far);
            }
            layer_color += texels.color * side;
            layer_rough += texels.surface.b * side;
            layer_open += texels.surface.a * side;
            // The two coordinates of a unit normal never reach one together, so a white texel is a
            // map whose image is still on its way.
            if (texels.surface.r + texels.surface.g < 1.9) {
                let tilt = texels.surface.rg * 2.0 - 1.0;
                let rise = sqrt(max(1.0 - dot(tilt, tilt), 0.04));
                layer_relief += unlaid(tilt / rise, axis) * side;
            }
        }
        // A layer's height scales the weight that the splat map gives it, so a higher texel wins
        // the meeting with a lower one. The floor keeps the weights' shares where every layer sinks.
        let scale = 1.0 - contrast[layer] + layer_color.a * contrast[layer] * 2.0;
        let blend = weight * max(scale, 0.001);
        total += blend;
        color += layer_color * blend;
        rough += layer_rough * roughness[layer] * blend;
        open += layer_open * blend;
        relief += layer_relief * (strength[layer] * blend);
        vary += varied[layer] * blend;
        soak += porous[layer] * blend;
    }
    let share = 1.0 / max(total, 0.00001);
    color *= share;
    rough *= share;
    relief *= share;
    vary *= share;
    soak *= share;
    var base = s.baseColor * color.rgb;

    if (has(PATCHES)) {
        base *= exp2((material.patchTint.rgb * patches.r + material.patchTint.w * patches.g) * vary);
        rough += patches.a * material.patchScale.y * vary;
    }

    var wet = 0.0;
    if (has(WET_MAP)) {
        wet = baked.b;
    }
    if (has(WET_BAND)) {
        let above = (place.y - material.water.x) * material.water.y;
        // The noise moves the band's upper edge and leaves the water line alone.
        let edge = above * (1.0 + patches.g * 0.6);
        wet = max(wet, 1.0 - smoothstep(0.0, 1.0, edge));
    }
    if (wet > 0.0) {
        // Water gathers in the low texels first, so the edge of the wet ground follows its detail.
        wet = saturate(wet * 1.6 - color.a * 0.6);
        // Water in the pores sends light through the ground more times before it leaves. So a dark
        // ground darkens more than a pale one, and its hue deepens a little.
        let bright = dot(base, vec3f(0.2126, 0.7152, 0.0722));
        let body = max(mix(vec3f(bright), base, 0.3), vec3f(0.0001));
        base *= pow(body, vec3f(0.6 * wet * soak));
        rough = mix(rough, material.ground.w, wet);
        relief *= 1.0 - 0.6 * wet;
    }

    s.baseColor = base;
    s.roughness = clamp(rough, 0.03, 1.0);
    s.metalness = material.ground.y;
    s.occlusion = open * share;
    // The maps hold the small hollows of the ground, which no shadow map can hold.
    s.occlusionDirect = 1.0;
    // The relief tilts the ground's normal along the surface alone, which holds for a map laid from
    // any side of any slope.
    relief *= facing;
    s.normal = normalize(normal + relief - normal * dot(relief, normal));
    return s;
}
