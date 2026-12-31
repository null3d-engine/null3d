#define_import_path null3d::bend

// The bend of a picture seen through something that moves and bends light, such as flowing water or
// hot air. An effect adds the bend, times a small strength, to the place that it reads the picture
// at.

/// The way in which the picture bends at `place`, at `time` seconds: slow waves that cross each
/// other, so no line stays straight and no pattern shows. Each part lies within -1.6 to 1.6. The
/// waves across repeat after each whole turn of `place.x` in radians.
fn bend_waves(place: vec2f, time: f32) -> vec2f {
    return vec2f(
        sin(place.y * 23.0 + time * 1.7) + 0.6 * sin(place.y * 41.0 + place.x * 9.0 - time * 2.3),
        cos(place.x * 19.0 + time * 1.3) + 0.5 * sin(place.x * 37.0 - place.y * 7.0 + time * 2.9),
    );
}
