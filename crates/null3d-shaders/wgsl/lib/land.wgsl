#define_import_path null3d::land

/// The height map of the terrain's far sun shadow, as the renderer's `land_shadow` module writes
/// it into the frame's shadow settings. The map itself is in the corner of layer 3 of the light
/// tables, one texel per sample, with the height in meters in the red channel.
struct SunLand {
    /// The camera's world position in `xyz`, and the shadow's strength in `w`, 0 without a map.
    camera: vec4f,
    /// The ground's side in meters, half its side, its highest sample index and its highest height.
    area: vec4f,
    /// The first trace step in meters, how much each step grows, the step count and the edge bias.
    trace: vec4f,
    /// Kept for alignment.
    spare: vec4f,
}
