#define_import_path null3d::opaque_copy

/// The copy of the view's opaque color, at binding 15 of the frame's group. Shaders that let
/// light through and screen-space reflections read it with the environment's filtering sampler.
/// While a frame draws tinted shadows, the camera's opaque pass binds its shadow tint map here
/// instead, as the device's count of sampled textures in a fragment shader leaves no unit for
/// both: an opaque surface that casts and receives shadows reads the tint at this binding.
@group(0) @binding(15) var transmission_map: texture_2d_array<f32>;
