//! The two halves of the baked light map pipeline that the tool runs before the engine sees a
//! file: the encoder of a linear radiance EXR, and the tracer of each texel's main light direction.
//!
//! The encoder reads the radiance EXR with the environment reader, so the tool and the environment
//! command share one OpenEXR decoder. It finds the texels that the model's light map coordinates
//! cover, normalises the atlas at one percentile, writes the radiance in sRGB or half floats, and
//! writes the scale that a decoded value multiplies by to give the EXR's linear value back. The
//! direction is clamped to each surface's hemisphere and written as three signed bytes.
//!
//! The tracer casts one shadow ray for each light at each covered texel, through the engine core's
//! mesh tree. It weighs each light by its luminance, the Lambert cosine, the distance falloff, the
//! spot cone and the area it covers, and sums the unit vectors toward the lights that reach the
//! texel. A light's `range` cuts its effect off, as the engine's live lights do.
//!
//! Both requests and responses are little-endian, and the layouts are documented on the exports
//! in [`crate`]. The module holds no state between calls.

use half::f16;
use null3d_core::bvh::Ray;
use null3d_core::bvh::mesh::{IndexedTriangles, MeshBvh, Side};

use crate::environment::exr;

/// The most texels on one side of a light map's radiance or direction, as the engine's files hold.
pub const MAX_SIDE: usize = 4096;

/// The linear light that sRGB byte 8 decodes to, which is above the engine's near-black line. Every
/// covered texel keeps at least this much light, so the loader never reads it as a zero hole.
pub fn floor_linear() -> f32 {
    srgb_decode(8)
}

/// The sRGB decode of one byte.
fn srgb_decode(byte: u8) -> f32 {
    let c = f32::from(byte) / 255.0;
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// The table of sRGB's 256 decoded values, which the encoder searches for the byte closest to a
/// linear value.
fn srgb_table() -> [f32; 256] {
    let mut table = [0.0f32; 256];
    for (byte, value) in table.iter_mut().enumerate() {
        *value = srgb_decode(byte as u8);
    }
    table
}

/// The byte whose decoded value lies closest to `value`, which must be from 0 to 1. The table is
/// monotonic, so a bisection finds it.
fn closest_byte(table: &[f32; 256], value: f32) -> u8 {
    let value = value.clamp(0.0, 1.0);
    let mut low = 0usize;
    let mut high = 255usize;
    while low < high {
        let middle = (low + high) / 2;
        if table[middle] < value {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    // The byte above may be nearer than the one at or below the value.
    let above = low;
    if above > 0 {
        let below = above - 1;
        if (table[below] - value).abs() <= (table[above] - value).abs() {
            return below as u8;
        }
    }
    above as u8
}

/// The least byte whose decoded value reaches `value`, which must be from 0 to 1.
fn byte_at_least(table: &[f32; 256], value: f32) -> u8 {
    let value = value.clamp(0.0, 1.0);
    let mut low = 0usize;
    let mut high = 255usize;
    while low < high {
        let middle = (low + high) / 2;
        if table[middle] < value {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    low as u8
}

/// The mesh that both requests carry: its vertices, in the scene's frame, and its triangles.
struct Mesh {
    positions: Vec<f32>,
    normals: Vec<f32>,
    uvs: Vec<f32>,
    indices: Vec<u32>,
}

impl Mesh {
    fn length(&self) -> f32 {
        self.positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| p[0] * p[0] + p[1] * p[1] + p[2] * p[2])
            .fold(0.0, f32::max)
            .sqrt()
    }
}

/// Reads the mesh at `bytes`: `vertices` vertices of eight floats each (position, normal and the
/// light map coordinates), then `triangles` of three indices each. `normals` may be all zeros,
/// which the rasteriser reads as a face normal.
fn read_mesh(bytes: &[u8], vertices: usize, triangles: usize) -> Result<Mesh, String> {
    let expected = vertices
        .checked_mul(32)
        .and_then(|v| triangles.checked_mul(12).and_then(|i| v.checked_add(i)))
        .ok_or("the mesh's counts are too large")?;
    if bytes.len() != expected {
        return Err(format!(
            "the mesh's {} bytes do not hold {vertices} vertices of 8 floats and {triangles} triangles of 3 indices",
            bytes.len()
        ));
    }
    let mut positions = Vec::with_capacity(vertices * 3);
    let mut normals = Vec::with_capacity(vertices * 3);
    let mut uvs = Vec::with_capacity(vertices * 2);
    for vertex in 0..vertices {
        let at = vertex * 32;
        for axis in 0..3 {
            positions.push(float_at(bytes, at + axis * 4)?);
            normals.push(float_at(bytes, at + 12 + axis * 4)?);
        }
        for axis in 0..2 {
            uvs.push(float_at(bytes, at + 24 + axis * 4)?);
        }
    }
    let mut indices = Vec::with_capacity(triangles * 3);
    let index_bytes = &bytes[vertices * 32..];
    for word in index_bytes.as_chunks::<4>().0 {
        let index = u32::from_le_bytes(*word);
        if index as usize >= vertices {
            return Err(format!(
                "the index {index} lies past the mesh's {vertices} vertices"
            ));
        }
        indices.push(index);
    }
    Ok(Mesh {
        positions,
        normals,
        uvs,
        indices,
    })
}

/// A little-endian 32-bit float at `at`, or a refusal that names the request.
fn float_at(bytes: &[u8], at: usize) -> Result<f32, String> {
    let word = bytes
        .get(at..at + 4)
        .ok_or_else(|| format!("the request stops before its float at byte {at}"))?;
    Ok(f32::from_le_bytes(word.try_into().expect("4 bytes")))
}

/// A little-endian 32-bit word at `at`, or a refusal that names the request.
fn word_at(bytes: &[u8], at: usize) -> Result<u32, String> {
    let word = bytes
        .get(at..at + 4)
        .ok_or_else(|| format!("the request stops before its word at byte {at}"))?;
    Ok(u32::from_le_bytes(word.try_into().expect("4 words")))
}

/// The position of one vertex.
fn position(mesh: &Mesh, vertex: u32) -> [f32; 3] {
    let at = vertex as usize * 3;
    [
        mesh.positions[at],
        mesh.positions[at + 1],
        mesh.positions[at + 2],
    ]
}

/// The normal of one vertex, or zeros when the mesh holds none.
fn vertex_normal(mesh: &Mesh, vertex: u32) -> [f32; 3] {
    let at = vertex as usize * 3;
    [mesh.normals[at], mesh.normals[at + 1], mesh.normals[at + 2]]
}

/// The light map coordinates of one vertex.
fn vertex_uv(mesh: &Mesh, vertex: u32) -> [f32; 2] {
    let at = vertex as usize * 2;
    [mesh.uvs[at], mesh.uvs[at + 1]]
}

/// Calls `visit` once for each texel that a triangle's light map coordinates cover, with the
/// texel's index, its interpolated position and its interpolated normal. A texel is covered when
/// its center lies inside the triangle, or on an edge that rounds there. The last triangle wins where
/// charts overlap. A triangle whose coordinates have no area covers no texel.
fn rasterize(
    mesh: &Mesh,
    width: usize,
    height: usize,
    visit: &mut impl FnMut(usize, [f32; 3], [f32; 3]),
) {
    let (width_f, height_f) = (width as f32, height as f32);
    for triangle in mesh.indices.as_chunks::<3>().0 {
        let corners = [triangle[0], triangle[1], triangle[2]];
        let uv = corners.map(|vertex| {
            let uv = vertex_uv(mesh, vertex);
            [uv[0] * width_f, uv[1] * height_f]
        });
        let denominator = (uv[1][1] - uv[2][1]) * (uv[0][0] - uv[2][0])
            + (uv[2][0] - uv[1][0]) * (uv[0][1] - uv[2][1]);
        if !denominator.is_finite() || denominator.abs() < 1e-12 {
            continue;
        }
        let least_x = uv.iter().map(|p| p[0]).fold(f32::INFINITY, f32::min);
        let most_x = uv.iter().map(|p| p[0]).fold(f32::NEG_INFINITY, f32::max);
        let least_y = uv.iter().map(|p| p[1]).fold(f32::INFINITY, f32::min);
        let most_y = uv.iter().map(|p| p[1]).fold(f32::NEG_INFINITY, f32::max);
        if !least_x.is_finite() || !least_y.is_finite() {
            continue;
        }
        let first_x = (least_x.ceil() as isize - 1).max(0) as usize;
        let last_x = (most_x.floor() as isize + 1).min(width as isize - 1).max(0) as usize;
        let first_y = (least_y.ceil() as isize - 1).max(0) as usize;
        let last_y = (most_y.floor() as isize + 1)
            .min(height as isize - 1)
            .max(0) as usize;
        if first_x > last_x || first_y > last_y {
            continue;
        }
        let places = corners.map(|vertex| (position(mesh, vertex), vertex_normal(mesh, vertex)));
        let face = face_normal(places[0].0, places[1].0, places[2].0);
        for y in first_y..=last_y {
            for x in first_x..=last_x {
                let point = [x as f32 + 0.5, y as f32 + 0.5];
                let weight = |_a: [f32; 2], b: [f32; 2], c: [f32; 2]| {
                    ((b[1] - c[1]) * (point[0] - c[0]) + (c[0] - b[0]) * (point[1] - c[1]))
                        / denominator
                };
                let weights = [
                    weight(uv[0], uv[1], uv[2]),
                    weight(uv[1], uv[2], uv[0]),
                    0.0,
                ];
                let weights = [weights[0], weights[1], 1.0 - weights[0] - weights[1]];
                if weights.iter().any(|weight| *weight < -1e-5) {
                    continue;
                }
                let blend = |first: [f32; 3], second: [f32; 3], third: [f32; 3]| {
                    [
                        first[0] * weights[0] + second[0] * weights[1] + third[0] * weights[2],
                        first[1] * weights[0] + second[1] * weights[1] + third[1] * weights[2],
                        first[2] * weights[0] + second[2] * weights[1] + third[2] * weights[2],
                    ]
                };
                let place = blend(places[0].0, places[1].0, places[2].0);
                let normal =
                    normalize(blend(places[0].1, places[1].1, places[2].1)).unwrap_or(face);
                visit(y * width + x, place, normal);
            }
        }
    }
}

/// The normal of a triangle's face, from its corners in counterclockwise order.
fn face_normal(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    normalize([
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
    ])
    .unwrap_or([0.0, 1.0, 0.0])
}

/// A vector at unit length, or `None` for a zero-length one.
fn normalize(v: [f32; 3]) -> Option<[f32; 3]> {
    let length = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if !length.is_finite() || length < 1e-9 {
        None
    } else {
        Some([v[0] / length, v[1] / length, v[2] / length])
    }
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn luminance(color: [f32; 3]) -> f32 {
    0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]
}

/// The value at a percentile of `values`, sorted first: the nearest rank, from the least. `None`
/// for no value.
fn percentile(values: &mut [f32], percentile: f32) -> Option<f32> {
    if values.is_empty() {
        return None;
    }
    values.sort_unstable_by(|a, b| a.total_cmp(b));
    let rank = ((percentile / 100.0) * values.len() as f32).ceil() as isize - 1;
    Some(values[rank.clamp(0, values.len() as isize - 1) as usize])
}

/// Encodes a radiance EXR, or a radiance EXR and a direction, into a light map's payloads. See
/// [`crate`] for the request's layout.
///
/// # Errors
/// When the request breaks its layout, the EXR is not one the reader takes, the mesh does not cover
/// a texel, a radiance value is negative or not finite, or an option is out of range.
pub fn encode_bytes(request: &[u8]) -> Result<Vec<u8>, String> {
    let header = request.get(..48).ok_or("the request has no header")?;
    let radiance_len = word_at(header, 0)? as usize;
    let direction_len = word_at(header, 4)? as usize;
    let vertices = word_at(header, 8)? as usize;
    let triangles = word_at(header, 12)? as usize;
    let encoding = word_at(header, 16)?;
    let flags = word_at(header, 20)?;
    let raw_width = word_at(header, 24)? as usize;
    let raw_height = word_at(header, 28)? as usize;
    let target_percentile = f32::from_bits(word_at(header, 32)?);
    let target = f32::from_bits(word_at(header, 36)?);
    let min_radiance = f32::from_bits(word_at(header, 40)?);
    let explicit = flags & 8 != 0;
    let explicit_scale = f32::from_bits(word_at(header, 44)?);
    if encoding > 1 {
        return Err(format!(
            "the request names the unknown encoding {encoding}; it takes 0 for rgb8 or 1 for rgba16float"
        ));
    }
    if !(0.0..=100.0).contains(&target_percentile) {
        return Err(format!(
            "the percentile {target_percentile} is not from 0 to 100"
        ));
    }
    if target <= 0.0 || !target.is_finite() {
        return Err(format!("the target {target} is not a number above 0"));
    }
    if !min_radiance.is_finite() || min_radiance < 0.0 {
        return Err(format!(
            "the minimum radiance {min_radiance} is not a number of 0 or more"
        ));
    }
    if explicit && (!explicit_scale.is_finite() || explicit_scale <= 0.0) {
        return Err(format!(
            "the scale {explicit_scale} is not a finite number above 0"
        ));
    }
    let mesh_bytes = vertices
        .checked_mul(32)
        .and_then(|v| triangles.checked_mul(12).and_then(|i| v.checked_add(i)))
        .ok_or("the request's counts are too large")?;
    let expected = 48usize
        .checked_add(radiance_len)
        .and_then(|v| v.checked_add(direction_len))
        .and_then(|v| v.checked_add(mesh_bytes))
        .ok_or("the request's counts are too large")?;
    if request.len() != expected {
        return Err(format!(
            "the request of {} bytes does not hold its header, a {radiance_len}-byte radiance, a {direction_len}-byte direction and a mesh of {vertices} vertices and {triangles} triangles",
            request.len()
        ));
    }
    let at = 48;
    let radiance_exr = &request[at..at + radiance_len];
    let direction_bytes = &request[at + radiance_len..at + radiance_len + direction_len];
    let mesh = read_mesh(
        &request[at + radiance_len + direction_len..],
        vertices,
        triangles,
    )?;
    let (width, height) = exr::exr_size(radiance_exr)?;
    if width > MAX_SIDE || height > MAX_SIDE {
        return Err(format!(
            "the radiance is {width} x {height} texels, and a light map holds at most {MAX_SIDE} on each side"
        ));
    }
    let (width, height, radiance) = exr::read_exr_raw(radiance_exr)?;
    let mut covered = vec![0u8; width * height];
    rasterize(&mesh, width, height, &mut |texel, _, _| covered[texel] = 1);
    let covered_count = covered.iter().filter(|bit| **bit != 0).count();
    if covered_count == 0 {
        return Err("the model's light map coordinates cover no texel".into());
    }
    for (texel, value) in radiance.iter().enumerate() {
        if covered[texel] == 0 {
            continue;
        }
        for channel in value {
            if !channel.is_finite() {
                return Err(format!(
                    "the radiance texel at column {} and row {} holds a value that is not finite",
                    texel % width,
                    texel / width
                ));
            }
            if *channel < 0.0 {
                return Err(format!(
                    "the radiance texel at column {} and row {} holds the negative value {channel}",
                    texel % width,
                    texel / width
                ));
            }
        }
    }
    // The greatest channel value over the covered texels. A floor at or above it would lift every
    // texel to the same value and lose the bake, so the encoder refuses such a floor.
    let peak = radiance
        .iter()
        .enumerate()
        .filter(|(texel, _)| covered[*texel] != 0)
        .map(|(_, value)| value[0].max(value[1]).max(value[2]))
        .fold(0.0f32, f32::max);
    if min_radiance > 0.0 && peak > 0.0 && min_radiance >= peak {
        return Err(format!(
            "the minimum radiance {min_radiance} is at or above the atlas's brightest texel {peak}, so it would flatten every texel to one value"
        ));
    }
    let mut brightest: Vec<f32> = radiance
        .iter()
        .enumerate()
        .filter(|(texel, _)| covered[*texel] != 0)
        .map(|(_, value)| value[0].max(value[1]).max(value[2]))
        .collect();
    let brightest = percentile(&mut brightest, target_percentile).unwrap_or(0.0);
    // The floor is the least light that the loader must read from a covered texel, in the file's
    // decoded units: the encoder's own byte-8 floor and the caller's minimum both apply, and the
    // greater one wins. The scale keeps the atlas's peak inside the normalised range, so the peak,
    // not the floor, is the usual lower bound. The floor still bounds it, so an atlas with no lit
    // texel decodes to the floor rather than to 1. A floor below the peak then maps below 1 and
    // the bake keeps its variation. An explicit scale takes the bake's own physical units instead,
    // so its typical light is neither moved by a bright tail nor normalised.
    let floor_decoded = floor_linear().max(min_radiance);
    let scale = if explicit {
        explicit_scale
    } else {
        (brightest / target).max(peak).max(floor_decoded)
    };
    // The floor is in the file's decoded units, so the normalised value needs it divided by the
    // scale that the engine multiplies back.
    let floor = (floor_decoded / scale).min(1.0);
    let table = srgb_table();
    let texel_bytes = if encoding == 0 { 3 } else { 8 };
    let mut out = vec![0u8; width * height * texel_bytes];
    for (texel, value) in radiance.iter().enumerate() {
        if covered[texel] == 0 {
            continue;
        }
        let mut linear = [value[0] / scale, value[1] / scale, value[2] / scale];
        let most = linear[0].max(linear[1]).max(linear[2]);
        if most < floor {
            if most > 0.0 {
                let lift = floor / most;
                for channel in &mut linear {
                    *channel *= lift;
                }
            } else {
                linear = [floor; 3];
            }
        }
        if encoding == 0 {
            let at = texel * 3;
            let widest = if linear[1] > linear[0] { 1 } else { 0 };
            let widest = if linear[2] > linear[widest] {
                2
            } else {
                widest
            };
            let mut byte = [0u8; 3];
            for channel in 0..3 {
                byte[channel] = closest_byte(&table, linear[channel]);
            }
            // The nearest byte can fall below the floor at a high scale, where the floor's
            // normalised value is a tiny fraction of a step. The largest channel then takes the
            // least byte that clears it, so the texel is never a zero hole.
            if table[byte[widest] as usize] < floor {
                byte[widest] = byte_at_least(&table, floor);
            }
            out[at..at + 3].copy_from_slice(&byte);
        } else {
            let at = texel * 8;
            let widest = if linear[1] > linear[0] { 1 } else { 0 };
            let widest = if linear[2] > linear[widest] {
                2
            } else {
                widest
            };
            let mut bits = [0u16; 3];
            for channel in 0..3 {
                bits[channel] = f16::from_f32(linear[channel]).to_bits();
            }
            // Rounding to half can take a floored texel below the floor at a high scale, where the
            // normalised floor is smaller than the smallest half subnormal and rounds to zero. The
            // widest channel then takes the least half that clears the floor, so a covered texel is
            // never a zero hole.
            let least = f16::from_f32(floor).to_bits();
            let least = if floor > 0.0 { least.max(1) } else { least };
            if bits[widest] < least {
                bits[widest] = least;
            }
            for (channel, half) in bits.iter().enumerate() {
                let at = at + channel * 2;
                out[at] = *half as u8;
                out[at + 1] = (*half >> 8) as u8;
            }
            let one = f16::from_f32(1.0).to_bits();
            out[at + 6] = one as u8;
            out[at + 7] = (one >> 8) as u8;
        }
    }
    let (direction_width, direction_height, direction) =
        encode_direction(&mesh, direction_bytes, flags, raw_width, raw_height)?;
    let mut response = Vec::with_capacity(32 + out.len() + direction.len());
    for word in [
        width as u32,
        height as u32,
        direction_width as u32,
        direction_height as u32,
        scale.to_bits(),
        brightest.to_bits(),
        floor_decoded.to_bits(),
        peak.to_bits(),
    ] {
        response.extend(word.to_le_bytes());
    }
    response.extend(out);
    response.extend(direction);
    Ok(response)
}

/// The direction payload, clamped to each surface's hemisphere: its size, and three signed bytes
/// for each texel. The returned size is zero for a request without a direction.
fn encode_direction(
    mesh: &Mesh,
    bytes: &[u8],
    flags: u32,
    raw_width: usize,
    raw_height: usize,
) -> Result<(usize, usize, Vec<u8>), String> {
    if bytes.is_empty() {
        return Ok((0, 0, Vec::new()));
    }
    let from_exr = flags & 1 == 0;
    let z_up = flags & 2 != 0;
    let (width, height, vectors) = if from_exr {
        let (width, height) = exr::exr_size(bytes)?;
        if width > MAX_SIDE || height > MAX_SIDE {
            return Err(format!(
                "the direction is {width} x {height} texels, and a light map holds at most {MAX_SIDE} on each side"
            ));
        }
        let (width, height, texels) = exr::read_exr_raw(bytes)?;
        let vectors = texels
            .into_iter()
            .map(|texel| {
                if texel.iter().any(|value| !value.is_finite()) {
                    return Err("the direction EXR holds a value that is not finite".to_string());
                }
                Ok(if z_up {
                    [texel[0], texel[2], -texel[1]]
                } else {
                    texel
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        (width, height, vectors)
    } else {
        if raw_width == 0 || raw_height == 0 || raw_width > MAX_SIDE || raw_height > MAX_SIDE {
            return Err(format!(
                "the direction is {raw_width} x {raw_height} texels, and a light map holds from 1 to {MAX_SIDE} on each side"
            ));
        }
        if bytes.len() != raw_width * raw_height * 3 {
            return Err(format!(
                "the direction holds {} bytes, and {raw_width} x {raw_height} texels of 3 bytes need {}",
                bytes.len(),
                raw_width * raw_height * 3
            ));
        }
        let vectors = bytes
            .as_chunks::<3>()
            .0
            .iter()
            .map(|texel| {
                [
                    f32::from(texel[0] as i8) / 127.0,
                    f32::from(texel[1] as i8) / 127.0,
                    f32::from(texel[2] as i8) / 127.0,
                ]
            })
            .collect();
        (raw_width, raw_height, vectors)
    };
    let mut out = vec![0u8; width * height * 3];
    let clamp = flags & 4 == 0;
    rasterize(mesh, width, height, &mut |texel, _, normal| {
        let direction = vectors[texel];
        let Some(mut unit) = normalize(direction) else {
            return;
        };
        if clamp {
            let facing = dot(normal, unit);
            if facing < 0.0 {
                unit = [
                    unit[0] - 2.0 * facing * normal[0],
                    unit[1] - 2.0 * facing * normal[1],
                    unit[2] - 2.0 * facing * normal[2],
                ];
                if let Some(mirrored) = normalize(unit) {
                    unit = mirrored;
                }
            }
        }
        let at = texel * 3;
        for axis in 0..3 {
            let byte = (unit[axis] * 127.0).round().clamp(-127.0, 127.0) as i8;
            out[at + axis] = byte as u8;
        }
    });
    Ok((width, height, out))
}

/// One light of the direction request.
struct Light {
    kind: u32,
    position: [f32; 3],
    direction: [f32; 3],
    color: [f32; 3],
    intensity: f32,
    range: f32,
    inner: f32,
    outer: f32,
    width: f32,
    height: f32,
    samples: u32,
}

/// Traces each covered texel's main light direction. See [`crate`] for the request's layout.
///
/// # Errors
/// When the request breaks its layout, the counts are too large, a size is outside the light map's
/// limits, the mesh is empty, or the tree cannot be built.
pub fn direction_bytes(request: &[u8]) -> Result<Vec<u8>, String> {
    let header = request.get(..24).ok_or("the request has no header")?;
    let vertices = word_at(header, 0)? as usize;
    let triangles = word_at(header, 4)? as usize;
    let light_count = word_at(header, 8)? as usize;
    let width = word_at(header, 12)? as usize;
    let height = word_at(header, 16)? as usize;
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return Err(format!(
            "the direction is {width} x {height} texels, and a light map holds from 1 to {MAX_SIDE} on each side"
        ));
    }
    let mesh_bytes = vertices
        .checked_mul(32)
        .and_then(|v| triangles.checked_mul(12).and_then(|i| v.checked_add(i)))
        .ok_or("the request's counts are too large")?;
    let expected = 24usize
        .checked_add(mesh_bytes)
        .and_then(|v| light_count.checked_mul(80).and_then(|l| v.checked_add(l)))
        .ok_or("the request's counts are too large")?;
    if request.len() != expected {
        return Err(format!(
            "the request of {} bytes does not hold a mesh of {vertices} vertices and {triangles} triangles with {light_count} lights",
            request.len()
        ));
    }
    let mesh_at = 24;
    let mesh_bytes = vertices * 32 + triangles * 12;
    let mesh = read_mesh(&request[mesh_at..mesh_at + mesh_bytes], vertices, triangles)?;
    if mesh.indices.is_empty() {
        return Err("the mesh has no triangle, so it casts no shadow".into());
    }
    let mut lights = Vec::with_capacity(light_count);
    let lights_at = mesh_at + mesh_bytes;
    for index in 0..light_count {
        let at = lights_at + index * 80;
        let record = request.get(at..at + 80).expect("the request's length");
        let vector = |word: usize| -> Result<[f32; 3], String> {
            Ok([
                f32::from_bits(word_at(record, word * 4)?),
                f32::from_bits(word_at(record, (word + 1) * 4)?),
                f32::from_bits(word_at(record, (word + 2) * 4)?),
            ])
        };
        let light = Light {
            kind: word_at(record, 0)?,
            position: vector(1)?,
            direction: vector(4)?,
            color: vector(7)?,
            intensity: f32::from_bits(word_at(record, 40)?),
            range: f32::from_bits(word_at(record, 44)?),
            inner: f32::from_bits(word_at(record, 48)?),
            outer: f32::from_bits(word_at(record, 52)?),
            width: f32::from_bits(word_at(record, 56)?),
            height: f32::from_bits(word_at(record, 60)?),
            samples: word_at(record, 64)?,
        };
        if light.kind > 3 {
            return Err(format!(
                "light {index} has the unknown type {}; it takes 0 for directional, 1 for point, 2 for spot or 3 for area",
                light.kind
            ));
        }
        if !light.intensity.is_finite() || light.intensity < 0.0 {
            return Err(format!(
                "light {index} has the intensity {}, and it takes a number of 0 or more",
                light.intensity
            ));
        }
        lights.push(light);
    }
    let indexed = IndexedTriangles {
        positions: &mesh.positions,
        indices: &mesh.indices,
    };
    let tree = MeshBvh::build(&indexed)
        .map_err(|error| format!("the tree could not be built: {error:?}"))?;
    let mut out = vec![0u8; width * height * 3];
    let offset = mesh.length().max(1.0) * 1e-4;
    rasterize(&mesh, width, height, &mut |texel, place, normal| {
        let mut sum = [0.0f32; 3];
        for light in &lights {
            let samples = if light.kind == 3 {
                light.samples.max(1)
            } else {
                1
            };
            for sample in 0..samples * samples {
                let (position, share) = if light.kind == 3 {
                    area_sample(light, sample as usize, samples)
                } else {
                    (light.position, 1.0)
                };
                // A directional light has no place: its vector is the reverse of the direction it
                // travels, so a sun over the whole atlas reads the same at every texel.
                let (unit, distance, attenuation) = if light.kind == 0 {
                    let Some(unit) = normalize([
                        -light.direction[0],
                        -light.direction[1],
                        -light.direction[2],
                    ]) else {
                        continue;
                    };
                    (unit, f32::INFINITY, 1.0)
                } else {
                    let to_light = [
                        position[0] - place[0],
                        position[1] - place[1],
                        position[2] - place[2],
                    ];
                    let distance = (to_light[0] * to_light[0]
                        + to_light[1] * to_light[1]
                        + to_light[2] * to_light[2])
                        .sqrt();
                    if distance < 1e-6 {
                        continue;
                    }
                    let Some(unit) = normalize(to_light) else {
                        continue;
                    };
                    // Every light with a place falls off with distance and ends at its range. A
                    // spot also keeps only the light inside its cone; an area light emits from its
                    // one face, as the engine's rectangle light does.
                    let mut attenuation = distance_attenuation(distance, light.range);
                    if light.kind == 2 {
                        attenuation *= spot_attenuation(light, unit);
                    } else if light.kind == 3 {
                        let Some(axis) = normalize(light.direction) else {
                            continue;
                        };
                        if dot(axis, [-unit[0], -unit[1], -unit[2]]) <= 0.0 {
                            continue;
                        }
                    }
                    (unit, distance, attenuation)
                };
                let cosine = dot(normal, unit).max(0.0);
                if cosine == 0.0 {
                    continue;
                }
                let weight =
                    light.intensity * luminance(light.color) * cosine * attenuation * share
                        / (samples * samples) as f32;
                if weight <= 0.0 {
                    continue;
                }
                if blocked(&tree, &indexed, place, normal, unit, distance, offset) {
                    continue;
                }
                for axis in 0..3 {
                    sum[axis] += unit[axis] * weight;
                }
            }
        }
        let Some(unit) = normalize(sum) else {
            return;
        };
        let at = texel * 3;
        for axis in 0..3 {
            let byte = (unit[axis] * 127.0).round().clamp(-127.0, 127.0) as i8;
            out[at + axis] = byte as u8;
        }
    });
    Ok(out)
}

/// One sample of an area light: its place, and the share of the light that it stands for.
fn area_sample(light: &Light, sample: usize, samples: u32) -> ([f32; 3], f32) {
    let axis = normalize(light.direction).unwrap_or([0.0, 1.0, 0.0]);
    let up = if axis[1].abs() < 0.99 {
        [0.0, 1.0, 0.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let tangent = normalize(cross(axis, up)).unwrap_or([1.0, 0.0, 0.0]);
    let bitangent = cross(axis, tangent);
    let side = samples.max(1);
    let column = sample as u32 % side;
    let row = sample as u32 / side;
    let u = (column as f32 + 0.5) / side as f32 - 0.5;
    let v = (row as f32 + 0.5) / side as f32 - 0.5;
    (
        [
            light.position[0] + tangent[0] * u * light.width + bitangent[0] * v * light.height,
            light.position[1] + tangent[1] * u * light.width + bitangent[1] * v * light.height,
            light.position[2] + tangent[2] * u * light.width + bitangent[2] * v * light.height,
        ],
        1.0,
    )
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// glTF's window for a light with a range: the inverse square, cut smoothly to zero at the range.
fn distance_attenuation(distance: f32, range: f32) -> f32 {
    let inverse = 1.0 / (distance * distance).max(0.01);
    if range > 0.0 {
        let t = (distance / range).min(1.0);
        inverse * (1.0 - t * t * t * t).max(0.0).powi(2)
    } else {
        inverse
    }
}

/// glTF's spot cone: nothing outside the outer angle, and a smooth step across the penumbra.
fn spot_attenuation(light: &Light, unit_to_light: [f32; 3]) -> f32 {
    let Some(axis) = normalize(light.direction) else {
        return 0.0;
    };
    // The light's axis points from the light toward the surface, which is the reverse of the vector
    // from the surface to the light.
    let cosine = dot(
        axis,
        [-unit_to_light[0], -unit_to_light[1], -unit_to_light[2]],
    );
    let outer = light.outer.clamp(0.0, std::f32::consts::FRAC_PI_2).cos();
    let inner = light.inner.clamp(0.0, light.outer).cos();
    if cosine < outer {
        return 0.0;
    }
    if inner <= outer {
        return 1.0;
    }
    let t = ((cosine - outer) / (inner - outer)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// True when a surface point's ray toward the light meets the mesh.
fn blocked(
    tree: &MeshBvh,
    mesh: &IndexedTriangles<u32>,
    place: [f32; 3],
    normal: [f32; 3],
    unit_to_light: [f32; 3],
    distance: f32,
    offset: f32,
) -> bool {
    let origin = [
        place[0] + normal[0] * offset,
        place[1] + normal[1] * offset,
        place[2] + normal[2] * offset,
    ];
    let ray = Ray {
        origin,
        direction: unit_to_light,
        t_min: offset * 0.5,
        t_max: distance - offset,
    };
    tree.raycast_any(mesh, &ray, Side::Double)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ::exr::prelude::WritableImage;

    /// A request for the encoder: a 2 x 2 radiance EXR, a plane that covers it, and its settings.
    fn encode_request(
        radiance: &[[f32; 3]],
        direction: &[u8],
        raw: Option<(usize, usize)>,
        min_radiance: f32,
    ) -> Vec<u8> {
        encode_request_with(radiance, direction, raw, min_radiance, 0)
    }

    /// The same request with an explicit encoding: 0 for rgb8, 1 for rgba16float.
    fn encode_request_with(
        radiance: &[[f32; 3]],
        direction: &[u8],
        raw: Option<(usize, usize)>,
        min_radiance: f32,
        encoding: u32,
    ) -> Vec<u8> {
        encode_request_full(radiance, direction, raw, min_radiance, encoding, 99.9)
    }

    /// The same request with an explicit encoding and percentile.
    fn encode_request_full(
        radiance: &[[f32; 3]],
        direction: &[u8],
        raw: Option<(usize, usize)>,
        min_radiance: f32,
        encoding: u32,
        percentile: f32,
    ) -> Vec<u8> {
        let (width, height) = (2usize, 2usize);
        let channels = ::exr::prelude::SpecificChannels::rgb(|at: ::exr::prelude::Vec2<usize>| {
            let value = radiance[at.y() * width + at.x()];
            (value[0], value[1], value[2])
        });
        let image = ::exr::prelude::Image::from_encoded_channels(
            (width, height),
            ::exr::prelude::Encoding::SMALL_LOSSLESS,
            channels,
        );
        let mut file = std::io::Cursor::new(Vec::new());
        image
            .write()
            .non_parallel()
            .to_buffered(&mut file)
            .expect("a file");
        let radiance = file.into_inner();
        // A plane over the whole atlas: two triangles, normal up, with the four corners' UVs.
        let vertices: Vec<f32> = vec![
            -1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, //
            1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, //
            1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0, //
            -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, //
        ];
        let indices: [u32; 6] = [0, 1, 2, 0, 2, 3];
        let (raw_width, raw_height, flags) = match raw {
            Some((width, height)) => (width, height, 1),
            None => (0, 0, 0),
        };
        let mut request = Vec::new();
        for word in [
            radiance.len() as u32,
            direction.len() as u32,
            4,
            2,
            encoding,
            flags,
            raw_width as u32,
            raw_height as u32,
            percentile.to_bits(),
            0.9f32.to_bits(),
            min_radiance.to_bits(),
            0u32,
        ] {
            request.extend(word.to_le_bytes());
        }
        request.extend(radiance);
        request.extend(direction);
        for value in vertices {
            request.extend(value.to_le_bytes());
        }
        for index in indices {
            request.extend(index.to_le_bytes());
        }
        request
    }

    #[test]
    fn the_encoder_normalises_the_atlas_and_writes_the_scale() {
        let radiance = [
            [0.1, 0.1, 0.1],
            [0.2, 0.2, 0.2],
            [0.3, 0.3, 0.3],
            [4.0, 4.0, 4.0],
        ];
        let response =
            encode_bytes(&encode_request(&radiance, &[], None, 0.0)).expect("an encoded map");
        let word = |at: usize| u32::from_le_bytes(response[at..at + 4].try_into().unwrap());
        let scale = f32::from_bits(word(16));
        // The 99.9th percentile of four values is the largest.
        assert!((scale - 4.0 / 0.9).abs() < 1e-4, "{scale}");
        let radiance_bytes = &response[32..32 + 2 * 2 * 3];
        // A decoded channel times the scale gives the EXR's value back within one 8-bit step.
        for (texel, expected) in radiance.iter().enumerate() {
            for channel in 0..3 {
                let decoded = srgb_table()[radiance_bytes[texel * 3 + channel] as usize];
                let value = decoded * scale;
                assert!(
                    (value - expected[channel]).abs() <= 0.02,
                    "texel {texel} channel {channel}: {value} against {}",
                    expected[channel]
                );
            }
        }
    }

    #[test]
    fn the_floor_lifts_a_dark_chart_texel_above_the_black_line() {
        let radiance = [
            [0.0, 0.0, 0.0],
            [0.5, 0.5, 0.5],
            [0.5, 0.5, 0.5],
            [0.5, 0.5, 0.5],
        ];
        let response =
            encode_bytes(&encode_request(&radiance, &[], None, 0.0)).expect("an encoded map");
        let radiance_bytes = &response[32..32 + 2 * 2 * 3];
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let dark = srgb_table()[radiance_bytes[0] as usize] * scale;
        assert!(dark >= floor_linear() * 0.99, "{dark}");
    }

    #[test]
    fn the_encoder_refuses_a_negative_radiance() {
        let radiance = [
            [-0.1, 0.0, 0.0],
            [0.2, 0.2, 0.2],
            [0.3, 0.3, 0.3],
            [0.4, 0.4, 0.4],
        ];
        let message =
            encode_bytes(&encode_request(&radiance, &[], None, 0.0)).expect_err("a refusal");
        assert!(message.contains("negative"), "{message}");
    }

    #[test]
    fn the_encoder_keeps_a_zero_direction_zero_and_mirrors_a_downward_one() {
        // The raw direction's texels: the first is zero, the second points down.
        let direction = [0u8, 0, 0, 0, 200, 0, 0, 0, 0, 0, 0, 0];
        let radiance = [[1.0, 1.0, 1.0]; 4];
        let response =
            encode_bytes(&encode_request(&radiance, &direction, Some((2, 2)), 0.0)).expect("a map");
        let at = 32 + 2 * 2 * 3;
        assert_eq!(&response[at..at + 3], &[0, 0, 0]);
        // A downward direction on a surface whose normal points up is mirrored upward.
        assert_eq!(response[at + 3], 0);
        assert!(response[at + 4] as i8 > 100);
    }

    #[test]
    fn the_tracer_points_each_texel_at_the_light() {
        // A plane at y = 0, with a wall above it, and two point lights.
        let vertices: Vec<f32> = vec![
            -1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, // 0
            1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, // 1
            1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0, // 2
            -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, // 3
        ];
        let indices: [u32; 6] = [0, 1, 2, 0, 2, 3];
        let mut request = Vec::new();
        for word in [4u32, 2, 1, 2, 2, 0] {
            request.extend(word.to_le_bytes());
        }
        for value in vertices {
            request.extend(value.to_le_bytes());
        }
        for index in indices {
            request.extend(index.to_le_bytes());
        }
        // One point light above the middle: every texel points up.
        request.extend(1u32.to_le_bytes());
        for value in [0.0f32, 4.0, 0.0] {
            request.extend(value.to_le_bytes());
        }
        for value in [0.0f32, -1.0, 0.0] {
            request.extend(value.to_le_bytes());
        }
        for value in [1.0f32, 1.0, 1.0] {
            request.extend(value.to_le_bytes());
        }
        for value in [1.0f32, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0] {
            request.extend(value.to_le_bytes());
        }
        let response = direction_bytes(&request).expect("a direction");
        assert_eq!(response.len(), 2 * 2 * 3);
        for texel in 0..4 {
            let axes = [
                response[texel * 3] as i8,
                response[texel * 3 + 1] as i8,
                response[texel * 3 + 2] as i8,
            ];
            // The light is above the plane, so every texel leans upward.
            assert!(axes[1] > 100, "texel {texel}: {axes:?}");
            assert!(
                axes[0].unsigned_abs() < axes[1].unsigned_abs(),
                "texel {texel}: {axes:?}"
            );
        }
    }

    /// A direction request for one light over the test plane.
    #[allow(clippy::too_many_arguments)]
    fn direction_request(
        kind: u32,
        position: [f32; 3],
        direction: [f32; 3],
        intensity: f32,
        range: f32,
        inner: f32,
        outer: f32,
        width: f32,
        height: f32,
        samples: u32,
    ) -> Vec<u8> {
        let vertices: Vec<f32> = vec![
            -1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, //
            1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, //
            1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0, //
            -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, //
        ];
        let indices: [u32; 6] = [0, 1, 2, 0, 2, 3];
        let mut request = Vec::new();
        for word in [4u32, 2, 1, 2, 2, 0] {
            request.extend(word.to_le_bytes());
        }
        for value in vertices {
            request.extend(value.to_le_bytes());
        }
        for index in indices {
            request.extend(index.to_le_bytes());
        }
        request.extend(kind.to_le_bytes());
        for value in [
            position[0],
            position[1],
            position[2],
            direction[0],
            direction[1],
            direction[2],
            1.0,
            1.0,
            1.0,
        ] {
            request.extend(value.to_le_bytes());
        }
        for value in [intensity, range, inner, outer, width, height] {
            request.extend(value.to_le_bytes());
        }
        request.extend(samples.to_le_bytes());
        for _ in 0..3 {
            request.extend(0u32.to_le_bytes());
        }
        request
    }

    /// The four texels of a 2 x 2 direction payload.
    fn axes(response: &[u8]) -> Vec<[i8; 3]> {
        (0..4)
            .map(|texel| {
                [
                    response[texel * 3] as i8,
                    response[texel * 3 + 1] as i8,
                    response[texel * 3 + 2] as i8,
                ]
            })
            .collect()
    }

    #[test]
    fn the_floor_survives_a_high_scale() {
        // A black texel beside a peak of 18, which the default target maps to a scale of 20: the
        // floor's normalised value is then a fraction of an 8-bit step, and the nearest byte alone
        // would round it to zero.
        let radiance = [
            [0.0, 0.0, 0.0],
            [18.0, 18.0, 18.0],
            [18.0, 18.0, 18.0],
            [18.0, 18.0, 18.0],
        ];
        let response = encode_bytes(&encode_request(&radiance, &[], None, 0.0)).expect("a map");
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let bytes = &response[32..32 + 12];
        let table = srgb_table();
        let dark = table[bytes[0] as usize] * scale;
        assert!(
            dark >= floor_linear(),
            "the dark texel decodes to {dark} at scale {scale}, byte {}",
            bytes[0]
        );
    }

    /// A request for the encoder over a full-atlas plane of `width` x `height` texels, with the
    /// given percentile, target and optional explicit scale.
    fn atlas_request(
        width: usize,
        height: usize,
        radiance: &[[f32; 3]],
        percentile: f32,
        target: f32,
        scale: Option<f32>,
    ) -> Vec<u8> {
        assert_eq!(radiance.len(), width * height);
        let channels = ::exr::prelude::SpecificChannels::rgb(|at: ::exr::prelude::Vec2<usize>| {
            let value = radiance[at.y() * width + at.x()];
            (value[0], value[1], value[2])
        });
        let image = ::exr::prelude::Image::from_encoded_channels(
            (width, height),
            ::exr::prelude::Encoding::SMALL_LOSSLESS,
            channels,
        );
        let mut file = std::io::Cursor::new(Vec::new());
        image
            .write()
            .non_parallel()
            .to_buffered(&mut file)
            .expect("a file");
        let radiance = file.into_inner();
        let vertices: Vec<f32> = vec![
            -1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, //
            1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, //
            1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0, //
            -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, //
        ];
        let indices: [u32; 6] = [0, 1, 2, 0, 2, 3];
        let flags = if scale.is_some() { 8 } else { 0 };
        let mut request = Vec::new();
        for word in [
            radiance.len() as u32,
            0,
            4,
            2,
            0,
            flags,
            0,
            0,
            percentile.to_bits(),
            target.to_bits(),
            0u32,
            scale.unwrap_or(0.0).to_bits(),
        ] {
            request.extend(word.to_le_bytes());
        }
        request.extend(radiance);
        for value in vertices {
            request.extend(value.to_le_bytes());
        }
        for index in indices {
            request.extend(index.to_le_bytes());
        }
        request
    }

    /// A 64 x 64 physical map: a linear background of dim light, and a caustic tail of the last
    /// eight texels, which is 0.2% of the atlas.
    fn caustic_atlas() -> (usize, usize, Vec<[f32; 3]>) {
        let (width, height) = (64usize, 64usize);
        let texels = width * height;
        let last = (texels - 8) as f32;
        let mut radiance = vec![[0.0f32; 3]; texels];
        for (at, value) in radiance.iter_mut().enumerate() {
            let light = if at >= texels - 8 {
                100.0
            } else {
                0.004 + 0.020 * at as f32 / last
            };
            *value = [light; 3];
        }
        (width, height, radiance)
    }

    /// The decoded value and byte of one texel of an encoded map, for its file's scale.
    fn decoded(response: &[u8], texel: usize) -> (f32, u8) {
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let byte = response[32 + texel * 3];
        (srgb_table()[byte as usize] * scale, byte)
    }

    /// The step of the sRGB curve at `byte`, after an encoded map's scale.
    fn step_at(response: &[u8], byte: u8) -> f32 {
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let table = srgb_table();
        let above = table[(byte as usize + 1).min(255)];
        (above - table[byte as usize]) * scale
    }

    #[test]
    fn a_caustic_tail_takes_an_explicit_scale() {
        let (width, height, radiance) = caustic_atlas();
        let median = (width * height) / 2;
        let raw = radiance[median][0];
        // With no explicit scale, the atlas's peak bounds the scale, so neither the default nor
        // the robust percentile can keep the median's light: its byte falls below the floor and
        // the lift raises it far above the EXR's value.
        for percentile in [99.9, 99.5] {
            let response = encode_bytes(&atlas_request(
                width, height, &radiance, percentile, 0.9, None,
            ))
            .expect("a map");
            let (lifted, byte) = decoded(&response, median);
            assert!(
                byte < 8,
                "the {percentile} percentile's median byte is {byte}"
            );
            assert!(
                lifted > raw * 1.5,
                "the {percentile} percentile lifts from {raw} to {lifted}"
            );
        }
        // The explicit scale keeps the body of the map, so the median restores within one step.
        // The caustic lies above the scale and clips in an 8-bit map.
        let response = encode_bytes(&atlas_request(
            width,
            height,
            &radiance,
            99.9,
            0.9,
            Some(0.05),
        ))
        .expect("a map");
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        assert_eq!(scale, 0.05);
        let (restored, byte) = decoded(&response, median);
        let step = step_at(&response, byte);
        assert!(byte >= 8, "the median's byte is {byte}");
        assert!(
            (restored - raw).abs() <= step * 0.51 + 1e-6,
            "the median restores from {raw} to {restored}, a step of {step}"
        );
    }

    #[test]
    fn the_encoder_refuses_an_explicit_scale_of_zero() {
        let (width, height, caustic) = caustic_atlas();
        let message = encode_bytes(&atlas_request(
            width,
            height,
            &caustic,
            99.9,
            0.9,
            Some(0.0),
        ))
        .expect_err("a refusal");
        assert!(message.contains("scale"), "{message}");
    }

    #[test]
    fn the_encoder_refuses_a_floor_at_or_above_the_peak() {
        let radiance = [[1.0, 1.0, 1.0]; 4];
        let message =
            encode_bytes(&encode_request(&radiance, &[], None, 2.0)).expect_err("a refusal");
        assert!(
            message.contains("at or above the atlas's brightest"),
            "{message}"
        );
        assert!(message.contains("2"), "{message}");
        assert!(message.contains("1"), "{message}");
        // Equality flattens too, so it is refused as well.
        let equal =
            encode_bytes(&encode_request(&radiance, &[], None, 1.0)).expect_err("a refusal");
        assert!(
            equal.contains("at or above the atlas's brightest"),
            "{equal}"
        );
    }

    #[test]
    fn a_floor_inside_the_peak_keeps_the_bake_variation() {
        // The least texel sets the percentile, and the floor sits above it but below the peak, so
        // the peak, not the floor, sets the scale.
        let radiance = [
            [0.5, 0.5, 0.5],
            [1.0, 1.0, 1.0],
            [2.0, 2.0, 2.0],
            [4.0, 4.0, 4.0],
        ];
        let response =
            encode_bytes(&encode_request_full(&radiance, &[], None, 3.0, 0, 0.0)).expect("a map");
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        assert!(
            (scale - 4.0).abs() < 1e-5,
            "the peak sets the scale: {scale}"
        );
        let bytes = &response[32..32 + 12];
        let table = srgb_table();
        // The dark texel clears the floor without saturating, and the peak stays white.
        let dark = table[bytes[0] as usize] * scale;
        assert!(dark >= 3.0 * 0.99, "the dark texel decodes to {dark}");
        assert!(bytes[0] < 255, "the dark texel is saturated: {}", bytes[0]);
        assert_eq!(bytes[9], 255, "the peak texel is not white");
    }

    #[test]
    fn the_encoder_accepts_a_floor_inside_the_peak() {
        let radiance = [
            [0.0, 0.0, 0.0],
            [1.0, 1.0, 1.0],
            [1.0, 1.0, 1.0],
            [1.0, 1.0, 1.0],
        ];
        let response = encode_bytes(&encode_request(&radiance, &[], None, 0.5)).expect("a map");
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let bytes = &response[32..32 + 12];
        let dark = srgb_table()[bytes[0] as usize] * scale;
        assert!(dark >= 0.5 * 0.99, "the dark texel decodes to {dark}");
    }

    #[test]
    fn a_lit_atlas_with_a_zero_percentile_uses_the_peak() {
        // The least texel is black, but the atlas holds light: the peak sets the scale, so the
        // peak keeps its full value and the black texel keeps the byte-8 floor.
        let radiance = [
            [0.0, 0.0, 0.0],
            [1.0, 1.0, 1.0],
            [1.0, 1.0, 1.0],
            [1.0, 1.0, 1.0],
        ];
        let response =
            encode_bytes(&encode_request_full(&radiance, &[], None, 0.0, 0, 0.0)).expect("a map");
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let peak = f32::from_bits(u32::from_le_bytes(response[28..32].try_into().unwrap()));
        assert!(
            (scale - 1.0).abs() < 1e-6,
            "the peak sets the scale: {scale}"
        );
        assert!(
            (peak - 1.0).abs() < 1e-6,
            "the atlas holds a lit texel: {peak}"
        );
        let bytes = &response[32..32 + 12];
        let table = srgb_table();
        let lit = table[bytes[3] as usize] * scale;
        assert!((lit - 1.0).abs() < 1e-6, "the lit texel decodes to {lit}");
        let dark = table[bytes[0] as usize] * scale;
        assert!(
            dark >= floor_linear() * 0.99,
            "the dark texel decodes to {dark}"
        );
    }

    #[test]
    fn a_black_atlas_decodes_to_the_requested_floor() {
        let radiance = [[0.0, 0.0, 0.0]; 4];
        let response =
            encode_bytes(&encode_request_full(&radiance, &[], None, 5.0, 0, 99.9)).expect("a map");
        let scale = f32::from_bits(u32::from_le_bytes(response[16..20].try_into().unwrap()));
        let floor = f32::from_bits(u32::from_le_bytes(response[24..28].try_into().unwrap()));
        let peak = f32::from_bits(u32::from_le_bytes(response[28..32].try_into().unwrap()));
        assert!(
            (scale - 5.0).abs() < 1e-6,
            "the floor sets the scale: {scale}"
        );
        assert!((floor - 5.0).abs() < 1e-6, "the floor is recorded: {floor}");
        assert_eq!(peak, 0.0, "the atlas holds no lit texel");
        let bytes = &response[32..32 + 12];
        let decoded = srgb_table()[bytes[0] as usize] * scale;
        assert!(
            (decoded - 5.0).abs() < 0.02,
            "the black texel decodes to {decoded}"
        );
    }

    #[test]
    fn a_half_float_texel_is_never_a_zero_hole() {
        // A black texel beside a peak of 100,000 gives a scale above 81,600, where the normalised
        // floor is smaller than the smallest half subnormal and rounds to zero bits.
        let radiance = [
            [0.0, 0.0, 0.0],
            [100_000.0, 100_000.0, 100_000.0],
            [100_000.0, 100_000.0, 100_000.0],
            [100_000.0, 100_000.0, 100_000.0],
        ];
        let response =
            encode_bytes(&encode_request_with(&radiance, &[], None, 0.0, 1)).expect("a map");
        let at = 32;
        let red = u16::from_le_bytes(response[at..at + 2].try_into().unwrap());
        let green = u16::from_le_bytes(response[at + 2..at + 4].try_into().unwrap());
        let blue = u16::from_le_bytes(response[at + 4..at + 6].try_into().unwrap());
        assert!(
            red > 0 || green > 0 || blue > 0,
            "the floored texel wrote the zero half words {red}, {green}, {blue}"
        );
    }

    #[test]
    fn the_tracer_points_a_directional_light_along_its_direction() {
        let request = direction_request(
            0,
            [0.0, 0.0, 0.0],
            [0.0, -1.0, 0.0],
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0,
        );
        let response = direction_bytes(&request).expect("a direction");
        for (texel, axes) in axes(&response).into_iter().enumerate() {
            assert_eq!(axes, [0, 127, 0], "texel {texel}");
        }
    }

    /// A direction request for one point light over a full-atlas plane of `width` x `height`
    /// texels.
    fn point_direction_request(
        width: usize,
        height: usize,
        position: [f32; 3],
        intensity: f32,
    ) -> Vec<u8> {
        let vertices: Vec<f32> = vec![
            -1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, //
            1.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, //
            1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0, //
            -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, //
        ];
        let indices: [u32; 6] = [0, 1, 2, 0, 2, 3];
        let mut request = Vec::new();
        for word in [4u32, 2, 1, width as u32, height as u32, 0] {
            request.extend(word.to_le_bytes());
        }
        for value in vertices {
            request.extend(value.to_le_bytes());
        }
        for index in indices {
            request.extend(index.to_le_bytes());
        }
        // One point light, with its place, a direction it ignores, white light and no range.
        request.extend(1u32.to_le_bytes());
        for value in [
            position[0],
            position[1],
            position[2],
            0.0,
            -1.0,
            0.0,
            1.0,
            1.0,
            1.0,
            intensity,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
        ] {
            request.extend(value.to_le_bytes());
        }
        request.extend(0u32.to_le_bytes());
        for _ in 0..3 {
            request.extend(0u32.to_le_bytes());
        }
        request
    }

    #[test]
    fn the_tracer_stays_within_a_degree_of_a_baker_direction() {
        let (width, height) = (64usize, 64usize);
        let light = [0.0f32, 2.5, 0.0];
        let request = point_direction_request(width, height, light, 10.0);
        let response = direction_bytes(&request).expect("a direction");
        let mut angles = Vec::with_capacity(width * height);
        for y in 0..height {
            for x in 0..width {
                let u = (x as f32 + 0.5) / width as f32;
                let v = (y as f32 + 0.5) / height as f32;
                let place = [2.0 * u - 1.0, 0.0, 2.0 * v - 1.0];
                let to_light = [
                    light[0] - place[0],
                    light[1] - place[1],
                    light[2] - place[2],
                ];
                let length = (to_light[0] * to_light[0]
                    + to_light[1] * to_light[1]
                    + to_light[2] * to_light[2])
                    .sqrt();
                let at = (y * width + x) * 3;
                let stored = [
                    f32::from(response[at] as i8),
                    f32::from(response[at + 1] as i8),
                    f32::from(response[at + 2] as i8),
                ];
                let stored_length =
                    (stored[0] * stored[0] + stored[1] * stored[1] + stored[2] * stored[2]).sqrt();
                let cosine =
                    (stored[0] * to_light[0] + stored[1] * to_light[1] + stored[2] * to_light[2])
                        / (stored_length * length);
                angles.push(cosine.clamp(-1.0, 1.0).acos().to_degrees());
            }
        }
        angles.sort_by(|a, b| a.total_cmp(b));
        let median = angles[angles.len() / 2];
        let p99 = angles[(angles.len() as f32 * 0.99) as usize - 1];
        assert!(median <= 1.0, "the median turn is {median} degrees");
        assert!(p99 <= 5.0, "the 99th percentile turn is {p99} degrees");
    }

    #[test]
    fn the_tracer_cuts_a_spot_off_past_its_range() {
        // A spot 10 m above the plane, pointing down, with a range of 1 m reaches no texel.
        let near = direction_request(
            2,
            [0.0, 10.0, 0.0],
            [0.0, -1.0, 0.0],
            1.0,
            1.0,
            0.0,
            0.5,
            0.0,
            0.0,
            0,
        );
        let response = direction_bytes(&near).expect("a direction");
        assert!(axes(&response).iter().all(|axes| *axes == [0, 0, 0]));
        // The same light with a range past the plane lights every texel from above.
        let far = direction_request(
            2,
            [0.0, 10.0, 0.0],
            [0.0, -1.0, 0.0],
            1.0,
            100.0,
            0.0,
            0.5,
            0.0,
            0.0,
            0,
        );
        let response = direction_bytes(&far).expect("a direction");
        assert!(axes(&response).iter().all(|axes| axes[1] > 100));
    }

    #[test]
    fn the_tracer_samples_an_area_light() {
        let request = direction_request(
            3,
            [0.0, 2.0, 0.0],
            [0.0, -1.0, 0.0],
            1.0,
            0.0,
            0.0,
            0.0,
            1.0,
            1.0,
            2,
        );
        let response = direction_bytes(&request).expect("a direction");
        for axes in axes(&response) {
            assert!(axes[1] > 100, "{axes:?}");
            assert!(axes[0].unsigned_abs() < axes[1].unsigned_abs(), "{axes:?}");
        }
    }
}
