//! The fuzz harness's Rust targets: the readers in the crates that take bytes from a user's file,
//! each fed changed copies of its seed files (see the crate's documentation). The TypeScript
//! targets are in `tests/lib/fuzz/targets.ts`, and `.dev/tests.md` lists which readers each side
//! covers.

use std::f32::consts::FRAC_1_SQRT_2;

use null3d_assets_wasm::environment::source_size;
use null3d_assets_wasm::{blocker_bytes, clip_bytes, mesh_bvh_bytes};
use null3d_core::animation::{
    Channel, Interpolation, MAX_CLIP_KEYS, NO_PARENT, REST_FLOATS, Skeleton, TRACK_WORDS, bake,
    resample, staged_tracks,
};
use null3d_core::bvh::mesh::{MeshBvh, Side, TriangleSoup};
use null3d_core::bvh::{Aabb, Ray};
use null3d_fuzz::{BYTE_MUTATORS, BudgetAllocator, Random, TEXT_AND_BYTE_MUTATORS, Target, fuzz};
use null3d_gpu::drawlist::{DrawList, Op, decode};
use null3d_render::patches::PatchTree;

#[global_allocator]
static ALLOCATOR: BudgetAllocator = BudgetAllocator;

/// The little-endian 32-bit words of `bytes`, less any bytes past the last whole word.
fn words(bytes: &[u8]) -> Vec<u32> {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|w| u32::from_le_bytes(*w))
        .collect()
}

/// The bytes of little-endian 32-bit words.
fn bytes_of(words: &[u32]) -> Vec<u8> {
    words.iter().flat_map(|w| w.to_le_bytes()).collect()
}

// --- Stored trees ----------------------------------------------------------------------------

/// The triangles that the stored trees are read against: a fixed soup of 200 triangles.
fn soup() -> Vec<f32> {
    let mut random = Random::new(7);
    let mut unit = || random.below(1 << 16) as f32 / 65536.0;
    let mut positions = Vec::new();
    for _ in 0..200 {
        let centre = [unit() * 10.0, unit() * 10.0, unit() * 10.0];
        for _ in 0..3 {
            for axis in centre {
                positions.push(axis + unit() - 0.5);
            }
        }
    }
    positions
}

/// The trees that a model file stores for meshes, read as the engine reads them
/// (`MeshBvh::from_bytes`). A tree that reads must answer rays as the triangles do.
#[test]
fn bvh() {
    let positions = soup();
    let mesh = TriangleSoup {
        positions: &positions,
    };
    fuzz(
        &Target {
            name: "bvh",
            mutators: BYTE_MUTATORS,
            weight: 1.0,
            floor: 0,
        },
        || {
            vec![(
                "soup.n3bv",
                MeshBvh::build(&mesh).expect("a tree").to_bytes(),
            )]
        },
        |bytes| {
            let tree = MeshBvh::from_bytes(bytes, &mesh).map_err(|e| e.to_string())?;
            for k in 0..8 {
                let at = k as f32;
                let ray = Ray::new([at, -5.0, at], [0.1, 1.0, 0.05]);
                let hit = tree
                    .raycast(&mesh, &ray, Side::Double)
                    .map(|h| h.t.to_bits());
                let want = null3d_core::bvh::mesh::raycast_brute_force(&mesh, &ray, Side::Double)
                    .map(|h| h.t.to_bits());
                assert_eq!(
                    hit, want,
                    "a tree that reads answers a ray otherwise than its triangles"
                );
            }
            let all = Aabb {
                min: [-1e30; 3],
                max: [1e30; 3],
            };
            let mut found = 0;
            tree.overlap(&all, |_| {
                found += 1;
                false
            });
            assert_eq!(
                found, 200,
                "a tree that reads misses triangles in a box around them all"
            );
            Ok(())
        },
    );
}

// --- Draw lists ------------------------------------------------------------------------------

/// The draw lists that the core records and the thread that draws decodes (`drawlist::decode`).
/// No file holds one; the harness covers the decoder because its words cross threads.
#[test]
fn drawlist() {
    fuzz(
        &Target {
            name: "drawlist",
            mutators: BYTE_MUTATORS,
            weight: 1.0,
            floor: 0,
        },
        || {
            let mut list = DrawList::with_capacity(256);
            let commands: &[(Op, &[u32])] = &[
                (Op::CreateBuffer, &[1, 1024, 0x28]),
                (Op::WriteBuffer, &[1, 0, 4096, 256]),
                (Op::CreateTexture, &[2, 64, 64, 1, 23, 6, 1, 7, 1]),
                (
                    Op::CreateSampler,
                    &[3, 0, 0, 0, 1, 1, 1, 0, 0x4f80_0000, 0, 1],
                ),
                (Op::CreateBindGroup, &[4, 0, 1, 0, 0, 1, 0, 256]),
                (Op::DestroyBuffer, &[1]),
                (Op::ResizeCanvas, &[800, 600]),
            ];
            for (op, operands) in commands {
                list.push(*op, operands).expect("room for the command");
            }
            vec![("frame.bin", bytes_of(list.words()))]
        },
        |bytes| {
            for command in decode(&words(bytes)) {
                command.map_err(|e| format!("{e:?}"))?;
            }
            Ok(())
        },
    );
}

// --- Patch trees -----------------------------------------------------------------------------

/// The trees of cluster patches that a model file stores, which the engine checks before it draws
/// them (`PatchTree::new`). The input frames the tree's arrays as the staging words do: the root,
/// the vertex count, the patch count and the index count, then eight words per patch, four floats
/// of its sphere and four integers of its run, its parent and its error, then the indices.
#[test]
fn patch_tree() {
    fuzz(
        &Target {
            name: "patch-tree",
            mutators: BYTE_MUTATORS,
            weight: 1.0,
            floor: 0,
        },
        || {
            let bits = |value: f32| value.to_bits();
            let sphere = |x: f32, r: f32| [bits(x), 0, 0, bits(r)];
            let indices = [0, 1, 2, 3, 4, 5, 0, 1, 2, 6, 7, 8, 2, 3, 4, 6, 7, 8];
            let patches: [([u32; 4], [u32; 4]); 4] = [
                (sphere(0.0, 4.0), [0, 3, 0, bits(0.1)]),
                (sphere(0.0, 1.0), [3, 3, 1, bits(0.0)]),
                (sphere(0.0, 2.0), [9, 3, 1, bits(0.01)]),
                (sphere(0.0, 1.0), [12, 6, 3, bits(0.0)]),
            ];
            let mut words = vec![0, 9, patches.len() as u32, indices.len() as u32];
            for (sphere, record) in patches {
                words.extend(sphere);
                words.extend(record);
            }
            words.extend(indices);
            vec![("four-patches.bin", bytes_of(&words))]
        },
        |bytes| {
            let words = words(bytes);
            let [root, vertices, patches, count] = *words.first_chunk::<4>().ok_or("no header")?;
            let (patches, count) = (patches as usize, count as usize);
            let end = patches
                .checked_mul(8)
                .and_then(|n| n.checked_add(4 + count))
                .filter(|&end| end <= words.len())
                .ok_or("the arrays run past the input")?;
            let records = &words[4..4 + patches * 8];
            let records = records.as_chunks::<8>().0;
            let bounds = records
                .iter()
                .map(|r| [r[0], r[1], r[2], r[3]].map(f32::from_bits))
                .collect();
            let runs = records.iter().map(|r| [r[4], r[5], r[6], r[7]]).collect();
            let indices = words[4 + patches * 8..end].to_vec();
            PatchTree::new(indices, bounds, runs, root, vertices).map_err(|e| format!("{e:?}"))?;
            Ok(())
        },
    );
}

// --- Clips -----------------------------------------------------------------------------------

/// The bytes that resampling a clip may hold, whatever its file's size: the engine's limit on a
/// clip's keys, which holds about 28 bytes per key at its peak (`MAX_CLIP_KEYS`), with room.
const CLIP_FLOOR: u64 = MAX_CLIP_KEYS * 32;

/// One track of a clip, as its staging words give it: its joint, channel and interpolation, then
/// its key times and its values.
type StagedTrack = (u32, Channel, Interpolation, &'static [f32], &'static [f32]);

/// A clip's staging words for two joints: a linear rotation track, a step translation track and
/// a cubic spline scale track, after the request's header of the track count, the joint count
/// and the rate.
fn clip_words() -> Vec<u8> {
    let tracks: [StagedTrack; 3] = [
        (
            0,
            Channel::Rotation,
            Interpolation::Linear,
            &[0.0, 0.5, 1.0],
            &[
                0.0,
                0.0,
                0.0,
                1.0,
                0.0,
                FRAC_1_SQRT_2,
                0.0,
                FRAC_1_SQRT_2,
                0.0,
                1.0,
                0.0,
                0.0,
            ],
        ),
        (
            1,
            Channel::Translation,
            Interpolation::Step,
            &[0.0, 1.0],
            &[0.0, 1.0, 0.0, 0.0, 2.0, 0.0],
        ),
        (
            1,
            Channel::Scale,
            Interpolation::CubicSpline,
            &[0.0, 1.0],
            &[
                0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2.0, 2.0, 2.0, 0.0,
                0.0, 0.0,
            ],
        ),
    ];
    let mut words = vec![tracks.len() as u32, 2, 30.0f32.to_bits()];
    for (joint, channel, interpolation, times, _) in &tracks {
        words.extend([
            *joint,
            *channel as u32,
            *interpolation as u32,
            times.len() as u32,
        ]);
    }
    for (_, _, _, times, values) in &tracks {
        words.extend(times.iter().map(|t| t.to_bits()));
        words.extend(values.iter().map(|v| v.to_bits()));
    }
    debug_assert_eq!(TRACK_WORDS, 4);
    bytes_of(&words)
}

/// A clip that the asset tool bakes on its frames, from the request that the tool sends with the
/// tracks of a model's animation (`clip_bytes`).
#[test]
fn clip_request() {
    fuzz(
        &Target {
            name: "clip-request",
            mutators: BYTE_MUTATORS,
            weight: 1.0,
            floor: CLIP_FLOOR,
        },
        || vec![("three-tracks.bin", clip_words())],
        |bytes| clip_bytes(bytes).map(drop),
    );
}

/// A clip that the engine puts on a skeleton's frames as a model loads, from the same staging
/// words (`staged_tracks`, then `resample` and `bake`).
#[test]
fn clip_staging() {
    fuzz(
        &Target {
            name: "clip-staging",
            mutators: BYTE_MUTATORS,
            weight: 1.0,
            floor: CLIP_FLOOR,
        },
        || vec![("three-tracks.bin", clip_words())],
        |bytes| {
            let words = words(bytes);
            let [tracks, joints, rate] = *words.first_chunk::<3>().ok_or("no header")?;
            let rate = f32::from_bits(rate);
            let sources =
                staged_tracks(&words[3..], tracks as usize).map_err(|e| format!("{e:?}"))?;
            // The engine's skeletons hold up to its joint limit; the skeleton checks it.
            let joints = joints.min(4096) as usize;
            let parents: Vec<u32> = (0..joints)
                .map(|j| if j == 0 { NO_PARENT } else { j as u32 - 1 })
                .collect();
            let rest: Vec<f32> = (0..joints)
                .flat_map(|_| [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0])
                .collect();
            debug_assert_eq!(REST_FLOATS, 10);
            let bind: Vec<f32> = (0..joints)
                .flat_map(|_| [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0])
                .collect();
            let skeleton = Skeleton::new(&parents, &rest, &bind).map_err(|e| format!("{e:?}"))?;
            resample(&skeleton, &sources, rate).map_err(|e| format!("{e:?}"))?;
            bake(&sources, joints as u32, rate).map_err(|e| format!("{e:?}"))?;
            Ok(())
        },
    );
}

// --- The asset tool's requests ---------------------------------------------------------------

/// A request of a mesh: its counts after `head`, then its positions and indices. The mesh is a
/// box of twelve triangles.
fn mesh_request(head: &[u32]) -> Vec<u8> {
    let corners: [[f32; 3]; 8] =
        std::array::from_fn(|k| [(k & 1) as f32, ((k >> 1) & 1) as f32, ((k >> 2) & 1) as f32]);
    let indices: [u32; 36] = [
        0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6,
        1, 3, 5, 3, 7, 5,
    ];
    let mut words = vec![8, 36];
    words.extend(head);
    words.extend(corners.iter().flatten().map(|v| v.to_bits()));
    words.extend(indices);
    bytes_of(&words)
}

/// The tree of a model's mesh that the asset tool builds, from the request of the mesh's
/// positions and indices (`mesh_bvh_bytes`).
#[test]
fn mesh_bvh_request() {
    fuzz(
        &Target {
            name: "mesh-bvh-request",
            mutators: BYTE_MUTATORS,
            weight: 1.0,
            floor: 0,
        },
        || vec![("box.bin", mesh_request(&[]))],
        |bytes| mesh_bvh_bytes(bytes).map(drop),
    );
}

/// The occlusion blocker of a model's mesh that the asset tool makes, from the request of the
/// mesh (`blocker_bytes`). The tool sends the module's default grid and box count, so only the
/// counts, the flag and the mesh come from the model file.
#[test]
fn blocker_request() {
    fuzz(
        &Target {
            name: "blocker-request",
            mutators: BYTE_MUTATORS,
            // A case samples the default grid, which takes a test build about a quarter second.
            weight: 0.004,
            floor: 0,
        },
        || vec![("box.bin", mesh_request(&[1, 0, 0]))],
        |bytes| {
            let mut request = bytes.to_vec();
            if request.len() >= 20 {
                request[12..20].fill(0);
            }
            blocker_bytes(&request).map(drop)
        },
    );
}

// --- Environment images ----------------------------------------------------------------------

/// The Radiance and OpenEXR images that the asset tool's environment command reads
/// (`environment::source_size`, through the module's own readers).
#[test]
fn environment_source() {
    fuzz(
        &Target {
            name: "environment-source",
            mutators: TEXT_AND_BYTE_MUTATORS,
            weight: 0.5,
            floor: 0,
        },
        Vec::new,
        |bytes| source_size(bytes).map(drop),
    );
}
