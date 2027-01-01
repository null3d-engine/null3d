//! Particle systems, drawn by both frame builders: a system's object draws its records with one
//! instanced draw of six vertices per record in the transparent pass, with the particle pipeline
//! and the system's own groups. While a system fades softly, the camera's view copies its opaque
//! depth, and the camera's depth group binds the copy; otherwise the frame records none of it.
//! Checked through the mock backend, which rejects what a real GPU would, and by decoding the lists.

mod common;

use common::{World, grid};
use null3d_core::handle::Handle;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{Op, layout, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::materials::{Shading, feature};
use null3d_render::particles::{PARAM_FLOATS, RECORD_BYTES};

/// The place of the soft fade's distance among a system's values.
const SOFTNESS: usize = 15;

/// Adds an object with the particle shading and a system of `capacity` records for it, whose
/// frame draws `drawn` records. Returns the system's id.
fn add_system<B: FrameBuilder>(world: &mut World<B>, capacity: u32, drawn: u32) -> u32 {
    add_shaded(world, Shading::Particle, capacity, drawn)
}

/// Adds a system as [`add_system`] does, whose material shades with `shading`.
fn add_shaded<B: FrameBuilder>(
    world: &mut World<B>,
    shading: Shading,
    capacity: u32,
    drawn: u32,
) -> u32 {
    let settings = world.renderer.settings_mut();
    let mesh = settings.meshes_mut().add(&grid(1, 1)).unwrap() + 1;
    let features = feature::BLEND
        | feature::ADDITIVE
        | feature::NO_DEPTH_WRITE
        | feature::DOUBLE_SIDED
        | feature::SINGLE_PASS;
    let material = settings
        .materials_mut()
        .create(shading, features, [1.0; 4])
        .unwrap()
        + 1;
    let object = world.scene.reserve().unwrap();
    world.scene.set_local_radius(object, 1.0).unwrap();
    let commands = [
        Command::create(object, Handle::NONE, mesh, flags::VISIBLE),
        Command::set_material(object, material),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    let particles = world.renderer.settings_mut().particles_mut();
    let id = particles.create(object.slot(), capacity).unwrap();
    let values = particles.values_mut(id).unwrap();
    values[PARAM_FLOATS] = 1.0;
    values[PARAM_FLOATS + 1] = drawn as f32;
    id
}

/// The templates of the render pipelines that the commands create.
fn templates(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, _)| *op == Op::CreateRenderPipeline)
        .map(|(_, o)| o[1])
        .collect()
}

/// The textures that the commands' groups of the depth layout bind.
fn depth_textures(commands: &[(Op, Vec<u32>)]) -> Vec<u32> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::PARTICLE_SCENE_DEPTH)
        .map(|(_, o)| o[5])
        .collect()
}

fn check<B: FrameBuilder>(mut world: World<B>) {
    let mut mock = MockBackend::default();
    let id = add_system(&mut world, 64, 10);
    let frames: Vec<_> = (0..3).map(|k| world.step(&mut mock, k == 0)).collect();
    let all = frames.concat();
    assert!(templates(&all).contains(&template::PARTICLE));
    assert!(
        !templates(&all)
            .iter()
            .any(|&t| t == template::PARTICLE_DEPTH || t == template::PARTICLE_DEPTH_MS)
    );
    let last = frames.last().unwrap();
    assert!(
        last.iter()
            .any(|(op, o)| *op == Op::Draw && o[..2] == [6, 10]),
        "the system draws its records"
    );
    let blank = depth_textures(&all);
    assert!(
        !blank.is_empty(),
        "the camera's depth group binds the blank texel"
    );
    // A system without a field binds the blank wind texel, which its shader never reads.
    assert!(
        all.iter().any(|(op, _)| *op == Op::CreateSampler),
        "the blank wind texel has a sampler"
    );
    assert!(
        all.iter()
            .any(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::PARTICLE && o[2] == 4),
        "the system group binds its values, its views and its wind texel"
    );

    // A soft system: the camera copies its opaque depth, and its depth group binds the copy.
    let particles = world.renderer.settings_mut().particles_mut();
    particles.values_mut(id).unwrap()[SOFTNESS] = 0.5;
    particles.mark_values(id);
    let soft: Vec<_> = (0..3).map(|_| world.step(&mut mock, false)).collect();
    let all = soft.concat();
    // A multisampled depth's copy reads its first sample.
    assert!(
        templates(&all)
            .iter()
            .any(|&t| t == template::PARTICLE_DEPTH || t == template::PARTICLE_DEPTH_MS)
    );
    assert!(
        depth_textures(&all).iter().any(|t| !blank.contains(t)),
        "the camera binds the depth copy"
    );

    // Once the system is gone, its object draws nothing.
    world.renderer.settings_mut().particles_mut().destroy(id);
    let gone: Vec<_> = (0..2).map(|_| world.step(&mut mock, false)).collect();
    assert!(
        !gone
            .last()
            .unwrap()
            .iter()
            .any(|(op, o)| *op == Op::Draw && o[..2] == [6, 10])
    );
}

#[test]
fn particle_systems_draw_and_copy_depth_while_soft_on_webgpu() {
    check(World::new());
}

#[test]
fn particle_systems_draw_and_copy_depth_while_soft_on_webgl2() {
    for multi_draw in [true, false] {
        let config = CpuCulledConfig {
            multi_draw,
            ..CpuCulledConfig::default()
        };
        check(World::build(CpuCulledRenderer::new(config)));
    }
}

/// The frame groups of lit systems that the commands make, as the bindings that each holds.
fn lit_frames(commands: &[(Op, Vec<u32>)]) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::PARTICLE_FRAME)
        .map(|(_, o)| o[3..].chunks(5).map(|entry| entry[0]).collect())
        .collect()
}

/// A scene with a plain system makes nothing of the lit ones. A lit system draws with its own
/// template and its own frame group, which the frames after keep, and the plain system beside it
/// draws with the surfaces' frame group again.
fn check_lit<B: FrameBuilder>(mut world: World<B>, bindings: &[u32]) {
    let mut mock = MockBackend::default();
    add_system(&mut world, 64, 10);
    let plain: Vec<_> = (0..3).map(|k| world.step(&mut mock, k == 0)).collect();
    let plain = plain.concat();
    assert!(!templates(&plain).contains(&template::PARTICLE_LIT));
    assert!(lit_frames(&plain).is_empty(), "a plain system pays nothing");

    add_shaded(&mut world, Shading::ParticleLit, 64, 20);
    let lit: Vec<_> = (0..3).map(|k| world.step(&mut mock, k == 0)).collect();
    let all = lit.concat();
    assert!(templates(&all).contains(&template::PARTICLE_LIT));
    let groups = lit_frames(&all);
    assert!(!groups.is_empty());
    for group in &groups {
        assert_eq!(group, bindings);
    }
    let last = lit.last().unwrap();
    for drawn in [10, 20] {
        assert!(
            last.iter()
                .any(|(op, o)| *op == Op::Draw && o[..2] == [6, drawn]),
            "the system of {drawn} records draws"
        );
    }
    let still = world.step(&mut mock, false);
    assert!(lit_frames(&still).is_empty(), "the frames after keep it");
}

#[test]
fn lit_systems_bind_a_frame_group_of_their_own_on_webgpu() {
    check_lit(World::new(), &[0, 3, 4, 6, 10, 13, 14]);
}

#[test]
fn lit_systems_bind_a_frame_group_of_their_own_on_webgl2() {
    let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
    check_lit(World::build(renderer), &[0, 3, 4, 6, 10, 13]);
}

/// The commands of one frame's draw of `drawn` records, from its pipeline to the next draw's start:
/// what the system's draw binds, and what stands bound at group 0 after it.
fn groups_around(commands: &[(Op, Vec<u32>)], drawn: u32) -> (Vec<Vec<u32>>, Option<Vec<u32>>) {
    let at = commands
        .iter()
        .position(|(op, o)| *op == Op::Draw && o[..2] == [6, drawn])
        .expect("the system draws");
    let first = commands[..at]
        .iter()
        .rposition(|(op, _)| *op == Op::SetPipeline)
        .unwrap();
    let binds = |c: &[(Op, Vec<u32>)]| -> Vec<Vec<u32>> {
        c.iter()
            .filter(|(op, _)| *op == Op::SetBindGroup)
            .map(|(_, o)| o.clone())
            .collect()
    };
    let after = commands[at..]
        .iter()
        .take_while(|(op, _)| *op != Op::EndRenderPass)
        .cloned()
        .collect::<Vec<_>>();
    let next = binds(&after).into_iter().find(|o| o[0] == 0);
    (binds(&commands[first..at]), next)
}

/// A lit system that takes the id of a destroyed plain one gets buffers of its own size, and a second
/// view reads its own block of them.
fn check_reused<B: FrameBuilder>(mut world: World<B>) {
    /// The bytes that a lit view's block holds, and the bytes from one block to the next.
    const WRITTEN: u32 = 64 + 8 * 48 + 32;
    const STRIDE: u32 = 512;
    let mut mock = MockBackend::default();
    let plain = add_system(&mut world, 64, 10);
    world.add_view([0.5, 0.0, 10.0]);
    for k in 0..3 {
        world.step(&mut mock, k == 0);
    }
    world.renderer.settings_mut().particles_mut().destroy(plain);
    let lit = add_shaded(&mut world, Shading::ParticleLit, 64, 20);
    assert_eq!(lit, plain, "the new system takes the id");
    let frames: Vec<_> = (0..3).map(|k| world.step(&mut mock, k == 0)).collect();
    let last = frames.last().unwrap();
    let mut blocks: Vec<_> = last
        .iter()
        .filter(|(op, o)| *op == Op::WriteBuffer && o[3] == WRITTEN)
        .map(|(_, o)| o[1])
        .collect();
    blocks.sort_unstable();
    assert_eq!(blocks, [0, STRIDE], "a block for each view");
    let mut offsets: Vec<_> = last
        .iter()
        .enumerate()
        .filter(|(_, (op, o))| *op == Op::Draw && o[..2] == [6, 20])
        .map(|(k, _)| {
            let bind = last[..k]
                .iter()
                .rfind(|(op, o)| *op == Op::SetBindGroup && o[0] == 1);
            bind.unwrap().1[3]
        })
        .collect();
    offsets.sort_unstable();
    assert_eq!(offsets, [0, STRIDE], "each view reads its own");
}

#[test]
fn a_lit_system_that_takes_a_destroyed_ones_id_gets_its_own_buffers() {
    check_reused(World::new());
    check_reused(World::build(CpuCulledRenderer::new(
        CpuCulledConfig::default(),
    )));
}

/// The lit systems' frame groups are made again when the shadow map is, also when no lit system drew
/// in the frame that made it, and after a lost GPU.
fn check_rebound<B: FrameBuilder>(mut world: World<B>, away: bool) {
    let mut mock = MockBackend::default();
    // A plain system keeps the first id, so the lit one's buffers stay its own.
    add_system(&mut world, 64, 10);
    let lit = add_shaded(&mut world, Shading::ParticleLit, 64, 20);
    for k in 0..3 {
        world.step(&mut mock, k == 0);
    }
    if away {
        world.renderer.settings_mut().particles_mut().destroy(lit);
    }
    world.step(&mut mock, false);
    world.cast_sun_shadows(4);
    let mut after: Vec<_> = (0..3).flat_map(|k| world.step(&mut mock, k == 0)).collect();
    if away {
        assert!(lit_frames(&after).is_empty());
        add_shaded(&mut world, Shading::ParticleLit, 64, 20);
        after = (0..3).flat_map(|k| world.step(&mut mock, k == 0)).collect();
    }
    assert!(!lit_frames(&after).is_empty(), "the groups are made again");
    world.renderer.reset_gpu();
    let mut fresh = MockBackend::default();
    let lost: Vec<_> = (0..3)
        .flat_map(|k| world.step(&mut fresh, k == 0))
        .collect();
    assert!(!lit_frames(&lost).is_empty(), "a new GPU has none");
}

#[test]
fn lit_frame_groups_follow_the_textures_that_they_bind() {
    for away in [false, true] {
        check_rebound(World::new(), away);
        let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
        check_rebound(World::build(renderer), away);
    }
}

/// A lit draw binds its own group at index 0, and the next draw of the pass finds the surfaces'
/// again. `offsets` is the count of dynamic offsets of that group.
fn check_restored<B: FrameBuilder>(mut world: World<B>, offsets: u32) {
    let mut mock = MockBackend::default();
    // The nearer system draws after the lit one.
    add_shaded(&mut world, Shading::ParticleLit, 64, 20);
    add_system(&mut world, 64, 10);
    let frames: Vec<_> = (0..4).map(|k| world.step(&mut mock, k == 0)).collect();
    let mut bound = Vec::new();
    for commands in &frames[2..] {
        let made: Vec<u32> = frames
            .concat()
            .iter()
            .filter(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::PARTICLE_FRAME)
            .map(|(_, o)| o[0])
            .collect();
        let (own, after) = groups_around(commands, 20);
        let frame = own.iter().find(|o| o[0] == 0).expect("a group of its own");
        assert!(made.contains(&frame[1]));
        assert_eq!(frame[2], offsets);
        let next = after.expect("the pass sets group 0 again");
        assert!(!made.contains(&next[1]));
        // The surfaces' group reads the same slot of the ring of frame values.
        assert_eq!(frame[3..], next[3..3 + offsets as usize]);
        bound.push(frame[3..].to_vec());
    }
    let (plain, _) = groups_around(frames.last().unwrap(), 10);
    assert!(plain.iter().all(|o| o[0] != 0), "a plain draw binds none");
}

#[test]
fn a_lit_draw_leaves_the_surfaces_frame_group_bound() {
    check_restored(World::new(), 0);
    let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
    check_restored(World::build(renderer), 1);
}

/// The place of a joined system's ring size among its values.
const STRIP: usize = 152;

/// A strip's ring on the GPU holds its last record again before its first, and its first two again
/// after its last, so each stretch reads its neighbors across the seam. WebGPU binds the four
/// records in four slots, and WebGL2 reads them through one.
fn check_strip<B: FrameBuilder>(mut world: World<B>, slots: u32) {
    const CAPACITY: u32 = 64;
    let mut mock = MockBackend::default();
    let id = add_shaded(&mut world, Shading::ParticleStrip, CAPACITY, CAPACITY);
    let table = world.renderer.settings_mut().particles_mut();
    table.values_mut(id).unwrap()[STRIP] = CAPACITY as f32;
    let frames: Vec<_> = (0..3).map(|k| world.step(&mut mock, k == 0)).collect();
    let all = frames.concat();
    assert!(templates(&all).contains(&template::PARTICLE_STRIP));
    let last = frames.last().unwrap();
    let at = last
        .iter()
        .position(|(op, o)| *op == Op::Draw && o[..2] == [6, CAPACITY])
        .expect("the strip draws");
    let bound: Vec<_> = last[..at]
        .iter()
        .rev()
        .take_while(|(op, _)| *op == Op::SetVertexBuffer)
        .map(|(_, o)| (o[0], o[2]))
        .collect();
    let expected: Vec<_> = (0..slots).rev().map(|k| (k, k * RECORD_BYTES)).collect();
    assert_eq!(bound, expected);
    let records = last[at - 1].1[1];
    let writes = |commands: &[(Op, Vec<u32>)]| -> Vec<(u32, u32)> {
        commands
            .iter()
            .filter(|(op, o)| *op == Op::WriteBuffer && o[0] == records)
            .map(|(_, o)| (o[1] / RECORD_BYTES, o[3] / RECORD_BYTES))
            .collect()
    };
    assert_eq!(writes(&all), [(1, CAPACITY), (0, 1), (CAPACITY + 1, 2)]);
    // A few new records: they move one place on, and the copies of the ring's ends follow.
    let table = world.renderer.settings_mut().particles_mut();
    table.mark_records(id, 5, 3);
    let next = world.step(&mut mock, false);
    assert_eq!(writes(&next), [(6, 3), (0, 1), (CAPACITY + 1, 2)]);
}

#[test]
fn a_strip_reads_its_ring_across_the_seam_on_webgpu() {
    check_strip(World::new(), 4);
}

#[test]
fn a_strip_reads_its_ring_across_the_seam_on_webgl2() {
    let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
    check_strip(World::build(renderer), 1);
}
