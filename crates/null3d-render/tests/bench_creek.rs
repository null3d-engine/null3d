//! Creek's steady frame on the native Rust core: 26 drawable objects, 41 static instance
//! batches with 5,990 active rows, a sun with two shadow cascades and three hemisphere lights,
//! and only the camera moving. Run it with:
//!
//! ```text
//! cargo test -p null3d-render --release --test bench_creek -- --ignored --nocapture
//! ```
//!
//! It times the core's per-frame work: transform and batch updates, culling and draw-list
//! recording. It does not time GPU work or the native WebGPU binding.
#![allow(clippy::disallowed_methods)] // Benchmarks read the clock.

mod common;

use std::time::{Duration, Instant};

use common::{World, base_box};
use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::lights::{kind, value};
use null3d_core::scene::{Command, flags};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, FrameInput, NO_MESH};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::Shading;
use null3d_render::skinning;

/// Creek's instanced batches at High: allocated rows, then the active rows that cull sees. The
/// order and counts are the scene profile's, `bench/native-h2/notes/h2-creek-profile.md`.
const CREEK_BATCHES: [(u32, u32); 41] = [
    (1000, 800),
    (1000, 800),
    (1000, 800),
    (1000, 800),
    (1000, 800),
    (1000, 800),
    (52, 52),
    (52, 52),
    (31, 31),
    (31, 31),
    (30, 30),
    (108, 108),
    (148, 148),
    (59, 59),
    (59, 59),
    (31, 31),
    (31, 31),
    (2, 2),
    (2, 2),
    (2, 2),
    (2, 2),
    (1, 1),
    (3, 3),
    (3, 3),
    (2, 2),
    (2, 2),
    (5, 5),
    (5, 5),
    (19, 19),
    (17, 17),
    (16, 16),
    (16, 16),
    (11, 11),
    (11, 11),
    (22, 22),
    (22, 22),
    (40, 40),
    (40, 40),
    (21, 21),
    (102, 102),
    (192, 192),
];

fn micros(d: Duration) -> f64 {
    d.as_secs_f64() * 1e6
}

/// Places every row of a batch once, as Creek places its instances, and marks it for its one
/// upload.
fn place_rows<B: FrameBuilder>(world: &mut World<B>, id: Handle, index: usize, allocated: u32) {
    let batch = world.batches.get_mut(id).unwrap();
    for r in 0..allocated as usize {
        let angle = (r as f32 * 2.399963 + index as f32 * 1.7) % (std::f32::consts::PI * 2.0);
        let radius = 4.0 + ((r * 37 + index * 11) % 90) as f32;
        batch.positions_mut()[r * 3] = angle.cos() * radius;
        batch.positions_mut()[r * 3 + 1] = ((r * 13 + index) % 7) as f32 * 0.25;
        batch.positions_mut()[r * 3 + 2] = angle.sin() * radius;
        let half = angle * 0.5;
        batch.rotations_mut()[r * 4] = 0.0;
        batch.rotations_mut()[r * 4 + 1] = half.sin();
        batch.rotations_mut()[r * 4 + 2] = 0.0;
        batch.rotations_mut()[r * 4 + 3] = half.cos();
        let scale = 0.7 + ((r * 7 + index) % 5) as f32 * 0.1;
        batch.scales_mut()[r * 3] = scale;
        batch.scales_mut()[r * 3 + 1] = scale;
        batch.scales_mut()[r * 3 + 2] = scale;
    }
    batch.mark_dirty(0, allocated).unwrap();
}

/// Runs the core's part of the frame, then culls and records. Returns the cull and record times.
fn record_frame<B: FrameBuilder>(
    world: &mut World<B>,
    structure_changed: bool,
) -> (Duration, Duration) {
    let frame = world.frame;
    let jobs = world.workers.unwrap_or(&world.jobs);
    if frame > 1 {
        world.scene.begin_frame(frame);
    }
    {
        let settings = world.renderer.settings();
        skinning::update_bounds(
            &mut world.scene,
            world.animations.as_ref(),
            &world.morphs,
            settings.meshes(),
            settings.materials(),
            settings.override_material(),
        );
    }
    world.scene.update_transforms(jobs);
    world
        .batches
        .update(jobs, frame, world.scene.cell_table_mut());
    world.snapshot.record(frame, &world.scene, &world.batches);
    if let Some(table) = world.light_table.as_mut() {
        let parity = world.scene.parity();
        let settings = world.renderer.settings_mut();
        settings.gather_lights(table, &world.scene, parity, world.canvas, frame);
        world.lights.clear();
        world.lights.extend_from_slice(table.visible());
        world.shadow_lights.clear();
        world.shadow_lights.extend_from_slice(table.shadows());
    }
    let input = FrameInput {
        frame,
        scene: &world.scene,
        batches: &world.batches,
        snapshot: &world.snapshot,
        canvas: world.canvas,
        render_scale: world.render_scale,
        structure_changed,
        jobs,
        lines: world.lines.lines(),
        capsules: null3d_render::capsule::Capsules::NONE,
        lights: &world.lights,
        shadow_lights: &world.shadow_lights,
        light_table: world.light_table.as_ref(),
        pipelines_built: frame,
        pipelines_replaced: false,
        joins_built: frame,
        draws: true,
        animations: world.animations.as_ref(),
        morphs: &world.morphs,
    };
    let cull_start = Instant::now();
    world.renderer.cull(&input).unwrap();
    let cull = cull_start.elapsed();
    let record_start = Instant::now();
    world.renderer.record(&input).unwrap();
    let record = record_start.elapsed();
    world.lines.clear();
    (cull, record)
}

/// Builds Creek's shape over `renderer`: 26 drawable objects, 41 static batches, a sun in two
/// cascades and three hemisphere lights.
fn build_creek<B: FrameBuilder>(renderer: B) -> World<B> {
    let mut world = World::build_with(renderer, 128, false);
    world.canvas = (1280, 720);
    // The base world's mesh and material stand for every Creek batch; the batches themselves are
    // built in a table with room for all of them.
    let (mesh, material) = {
        let batch = world.batches.get(world.batch).unwrap();
        (batch.mesh(), batch.material())
    };
    world.batches = BatchTable::with_capacity(64);
    for (index, &(allocated, active)) in CREEK_BATCHES.iter().enumerate() {
        let id = world
            .batches
            .create(allocated, false, false, mesh, material, 0.9)
            .unwrap();
        world
            .batches
            .get_mut(id)
            .unwrap()
            .set_active_count(active)
            .unwrap();
        place_rows(&mut world, id, index, allocated);
    }
    // The base world has four drawables; the profile has twenty-one besides the batches.
    for i in 0..17 {
        let angle = i as f32 * 2.399963;
        let radius = 12.0 + i as f32 * 3.5;
        world.add_object_at(
            &base_box(),
            Shading::Lit,
            0,
            [angle.cos() * radius, (i % 5) as f32, angle.sin() * radius],
        );
    }
    // A sun in two cascades and three hemisphere lights, as Creek's High preset builds.
    world.add_sun(2);
    for _ in 0..3 {
        let object = world.scene.reserve().unwrap();
        world.scene.set_position(object, [0.0, 5.0, 0.0]).unwrap();
        world
            .scene
            .apply_commands(
                &[Command::create(
                    object,
                    Handle::NONE,
                    NO_MESH,
                    flags::VISIBLE,
                )],
                world.frame,
            )
            .unwrap();
        let table = world.light_table.as_mut().unwrap();
        let row = table.create(object, kind::HEMISPHERE).unwrap();
        table.set_value(row, value::INTENSITY, 1.0).unwrap();
    }
    world
}

/// Runs the warm-up and measured frames and prints the frame's core, cull and record times.
fn run_creek<B: FrameBuilder>(label: &str, mut world: World<B>) {
    let warmup = 60u32;
    let measured = 180u32;
    let mut core = Vec::with_capacity(measured as usize);
    let mut cull = Vec::with_capacity(measured as usize);
    let mut record = Vec::with_capacity(measured as usize);
    let mut words = 0usize;
    let mut histogram = String::new();
    for frame in 1..=warmup + measured {
        let t = frame as f32 * 0.01;
        world.aim(
            [t.sin() * 20.0, 4.0, 20.0 - t.cos() * 20.0],
            t.sin() * 0.5,
            0.0,
        );
        let start = Instant::now();
        let (cull_time, record_time) = record_frame(&mut world, frame == 1);
        let total = start.elapsed();
        if frame > warmup {
            core.push(total);
            cull.push(cull_time);
            record.push(record_time);
        }
        if frame == warmup + measured {
            let list = world.renderer.list(frame).words();
            words = list.len();
            let mut ops = std::collections::BTreeMap::new();
            for command in null3d_gpu::drawlist::decode(list) {
                let command = command.unwrap();
                *ops.entry(format!("{:?}", command.op)).or_insert(0usize) += 1;
            }
            histogram = format!("{ops:?}");
        }
        world.frame += 1;
    }
    core.sort();
    cull.sort();
    record.sort();
    let median = |values: &[Duration]| values[values.len() / 2];
    println!("\nCreek core frame, {label}, one thread, native Rust:");
    println!("  objects 26 (21 drawables, 4 lights, camera), batches 41, active rows 5,990");
    println!(
        "  total median {:>7.1} µs, p95 {:>7.1} µs, fastest {:>7.1} µs; cull {:>6.1} µs, record {:>6.1} µs",
        micros(median(&core)),
        micros(core[core.len() * 95 / 100]),
        micros(core[0]),
        micros(median(&cull)),
        micros(median(&record)),
    );
    println!("  draw list {words} words: {histogram}");
}

#[test]
#[ignore = "benchmark: run with --release --ignored"]
fn bench_creek_core() {
    run_creek(
        "GPU-driven culling, indirect path",
        build_creek(GpuDrivenRenderer::new(RendererConfig::default())),
    );
    run_creek(
        "CPU culling, direct path",
        build_creek(CpuCulledRenderer::new(CpuCulledConfig::default())),
    );
}
