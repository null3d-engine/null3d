// The vehicle of a traffic lane: its place along the lane, its paint and the lights it shows from
// its own coordinates. The row's values hold its start offset, its speed, the lane's length and a
// tint. A row's heading turns the movement and the light areas together, so the same mesh drives
// every way.
//
// From the null3D engine's example add-on traffic-lanes, MIT OR Apache-2.0.
export const VEHICLE_WGSL = /* wgsl */ `
struct Uniforms {
    // The row's heading, in radians about +y, which turns local +Z onto the lane.
    heading: f32,
    // Seconds of travel.
    clock: f32,
    // How brightly the lamps burn, from 0 to 1.
    lamp: f32,
    // How far the colours cool toward a calm blue, from 0 to 1.
    calm: f32,
    // The hull's half width, its height and its half length, in meters.
    size: vec3f,
    // How brightly the neon band glows.
    glow: f32,
    tail: vec3f,
    // 0 draws the whole screen, 1 its right half only, -1 its left half only.
    side: f32,
    nose: vec3f,
    // How far a vehicle grows or shrinks at each end of its lane.
    edge: f32,
    skirt: vec3f,
    // How far a vehicle rises and falls as it travels.
    bob: f32,
}

// How far the row has come along its lane, wrapped at the lane's end.
fn travelled() -> f32 {
    let span = max(object.values.z, 1.0);
    let d = object.values.x + material.clock * object.values.y;
    return d - span * floor(d / span);
}

// The vehicle's size at a place along its lane: nothing at the ends, whole between them.
fn grown(d: f32) -> f32 {
    let span = max(object.values.z, 1.0);
    let e = max(material.edge, 0.01);
    return smoothstep(0.0, e, d) * (1.0 - smoothstep(span - e, span, d));
}

// How far the vehicle rises above its lane at a place along it.
fn rise(d: f32) -> f32 {
    return material.bob * sin(d * 0.031 + object.values.w * 6.2832);
}

fn vertexOffset(input: VertexInput) -> vec3f {
    let d = travelled();
    return input.position * (grown(d) - 1.0) + vec3f(0.0, rise(d), d);
}

// Car paint: white, silver, black, graphite, red, blue or taxi yellow, in linear colour.
fn paint(k: f32) -> vec3f {
    if (k < 0.26) { return vec3f(0.72, 0.72, 0.74); }
    if (k < 0.44) { return vec3f(0.34, 0.35, 0.37); }
    if (k < 0.6) { return vec3f(0.025, 0.025, 0.025); }
    if (k < 0.7) { return vec3f(0.1, 0.1, 0.11); }
    if (k < 0.8) { return vec3f(0.5, 0.04, 0.03); }
    if (k < 0.92) { return vec3f(0.04, 0.1, 0.36); }
    return vec3f(0.85, 0.6, 0.06);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // The speed split: each half of the screen draws one set of rows.
    if (material.side != 0.0) {
        let right = step(frame.resolution.x * 0.5, input.fragCoord.x);
        s.alpha = select(1.0 - right, right, material.side > 0.0);
    }
    // The vehicle's own coordinates, from its heading: its length runs along local +Z.
    let c = cos(material.heading);
    let sn = sin(material.heading);
    let d = input.worldPosition - object.position;
    let along = travelled();
    let k = max(grown(along), 0.001);
    let lx = (c * d.x - sn * d.z) / k;
    let ly = (d.y - rise(along)) / k;
    let lz = (sn * d.x + c * d.z - along) / k;
    let half = max(material.size, vec3f(0.001));
    let tint = object.values.w;

    s.baseColor = paint(fract(tint * 3.71));
    s.metalness = 0.6;
    s.roughness = 0.32;

    // Tinted glass over the middle of the roof.
    let canopy = step(half.y * 0.72, ly) * step(abs(lz), half.z * 0.55);
    s.baseColor = mix(s.baseColor, vec3f(0.012, 0.014, 0.018), canopy);
    s.metalness = mix(s.metalness, 0.0, canopy);
    s.roughness = mix(s.roughness, 0.05, canopy);

    // Tail lights: two bars, and a thin strip above them.
    let rear = 1.0 - step(-half.z * 0.86, lz);
    let bars = rear * step(half.y * 0.18, ly) * step(ly, half.y * 0.42)
        * step(half.x * 0.17, abs(lx)) * step(abs(lx), half.x * 0.7);
    var glow = material.tail * bars * 3.0;
    let strip = rear * step(half.y * 0.44, ly) * step(ly, half.y * 0.52) * step(abs(lx), half.x * 0.75);
    glow += material.tail * strip * 1.6;
    // Nose lamps.
    let front = step(half.z * 0.84, lz) * step(half.y * 0.16, ly) * step(ly, half.y * 0.38)
        * step(half.x * 0.1, abs(lx)) * step(abs(lx), half.x * 0.6);
    glow += material.nose * front * 6.0;
    // A neon band round the lower edge of the body, in the vehicle's own tint, on the faces that
    // look outward, not the belly.
    let band = step(half.y * 0.12, ly) * step(ly, half.y * 0.21) * step(abs(input.normal.y), 0.8);
    glow += mix(material.skirt, material.tail, tint * 0.5) * band * material.glow;
    // The lamps dim by day, and the cabin glows faintly behind the glass at night.
    s.emissive = glow * mix(0.25, 1.0, material.lamp) + vec3f(0.5, 0.6, 1.0) * canopy * 0.04 * material.lamp;

    // The calm: cooler, dimmer colours, so other lights stand out.
    let cool = vec3f(0.55, 0.65, 0.9);
    let luma = vec3f(0.3, 0.55, 0.15);
    s.baseColor = mix(s.baseColor, vec3f(dot(s.baseColor, luma)) * cool, material.calm);
    s.emissive = mix(s.emissive, vec3f(dot(s.emissive, luma)) * cool * 0.6, material.calm);
    return s;
}
`;
