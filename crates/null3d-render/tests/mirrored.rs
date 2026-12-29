//! Objects and batch rows whose transform mirrors their mesh, on both frame builders: each draws
//! with a pipeline that swaps the faces it culls, and a batch that holds rows of both signs draws
//! each row by its own. Checked by decoding the lists: each draw's pipeline state and how many
//! instances it draws.

mod common;

use std::collections::HashMap;

use common::blended::blended_pair;
use common::{BATCH_ROWS, World, base_sphere, grid};
use null3d_core::handle::Handle;
use null3d_core::levels::Switch;
use null3d_core::scene::flags;
use null3d_gpu::drawlist::{Op, state_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::RendererConfig;
use null3d_render::materials::{Shading, feature};

/// The rows of a batch that these tests mirror: every third one.
const MIRRORED_ROWS: u32 = BATCH_ROWS.div_ceil(3);

/// One draw of a list: its pipeline's template and state, and its instances.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Draw {
    template: u32,
    state: u32,
    instances: u32,
}

/// A world with the templates and states of the pipelines that its lists created.
struct Watched<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    pipelines: HashMap<u32, (u32, u32)>,
}

impl<B: FrameBuilder> Watched<B> {
    fn new(world: World<B>) -> Self {
        Self {
            world,
            mock: MockBackend::default(),
            pipelines: HashMap::new(),
        }
    }

    /// Records a frame, replays it, and returns the mesh draws that show an instance, in order.
    fn step(&mut self, structure_changed: bool) -> Vec<Draw> {
        let mut draws = Vec::new();
        let mut set = (0, 0);
        for (op, o) in self.world.step(&mut self.mock, structure_changed) {
            match op {
                Op::CreateRenderPipeline => {
                    self.pipelines.insert(o[0], (o[1], o[6]));
                }
                Op::SetPipeline => set = self.pipelines[&o[0]],
                Op::DrawIndexed if o[1] > 0 => draws.push(Draw {
                    template: set.0,
                    state: set.1,
                    instances: o[1],
                }),
                _ => {}
            }
        }
        draws
    }

    /// Gives every third row of `batch` a negative scale along x, or takes it away.
    fn mirror_rows(&mut self, batch: Handle, mirrored: bool) {
        let rows = self.world.batches.get_mut(batch).unwrap();
        let count = rows.capacity();
        let sign = if mirrored { -1.0 } else { 1.0 };
        for scale in rows.scales_mut().chunks_mut(3).step_by(3) {
            scale[0] = sign;
        }
        rows.mark_dirty(0, count).unwrap();
    }
}

/// The instances that `draws` of `template` show, plain and mirrored.
fn signs(draws: &[Draw], template: u32) -> (u32, u32) {
    let of = |mark: u32| {
        draws
            .iter()
            .filter(|d| d.template == template && d.state & state_flags::MIRRORED == mark)
            .map(|d| d.instances)
            .sum()
    };
    (of(0), of(state_flags::MIRRORED))
}

/// Runs `check` on both frame builders. WebGPU culls on the CPU here, so its draws hold their
/// counts; the culling shader reads the same table of buckets.
macro_rules! on_both_builders {
    ($check:expr) => {
        $check(World::build(CpuCulledRenderer::new(CpuCulledConfig {
            multi_draw: false,
            ..CpuCulledConfig::default()
        })));
        $check(World::with_config(RendererConfig {
            direct_draws: true,
            ..RendererConfig::default()
        }));
    };
}

/// The world's lit objects that show: two boxes and balls.
const LIT_OBJECTS: u32 = 2;

fn each_row_draws_by_its_own_sign<B: FrameBuilder>(world: World<B>) {
    let mut watched = Watched::new(world);
    let batch = watched.world.batch;
    let object = watched.world.objects[0];
    let lit = template::INSTANCED_LIT;
    let whole = BATCH_ROWS + LIT_OBJECTS;
    assert_eq!(signs(&watched.step(true), lit), (whole, 0));

    watched.mirror_rows(batch, true);
    let mixed = (whole - MIRRORED_ROWS, MIRRORED_ROWS);
    assert_eq!(signs(&watched.step(true), lit), mixed);
    // The tables that the rebuild made serve the frames after it, and an active count that leaves
    // half of the rows out.
    assert_eq!(signs(&watched.step(false), lit), mixed);
    let rows = watched.world.batches.get_mut(batch).unwrap();
    rows.set_active_count(BATCH_ROWS / 2).unwrap();
    let half = (BATCH_ROWS / 2).div_ceil(3);
    let expected = (BATCH_ROWS / 2 + LIT_OBJECTS - half, half);
    assert_eq!(signs(&watched.step(false), lit), expected);
    let rows = watched.world.batches.get_mut(batch).unwrap();
    rows.set_active_count(BATCH_ROWS).unwrap();
    assert_eq!(signs(&watched.step(false), lit), mixed);

    // An object of the scene swaps its faces too, and takes them back.
    watched
        .world
        .scene
        .set_scale(object, [1.0, -1.0, 1.0])
        .unwrap();
    let expected = (whole - MIRRORED_ROWS - 1, MIRRORED_ROWS + 1);
    assert_eq!(signs(&watched.step(true), lit), expected);
    watched.world.scene.set_scale(object, [1.0; 3]).unwrap();
    watched.mirror_rows(batch, false);
    assert_eq!(signs(&watched.step(true), lit), (whole, 0));

    // A batch whose rows all mirror draws as one, with no draw for the other sign.
    let rows = watched.world.batches.get_mut(batch).unwrap();
    rows.scales_mut().fill(-1.0);
    let draws = watched.step(true);
    assert_eq!(signs(&draws, lit), (LIT_OBJECTS, BATCH_ROWS));
}

#[test]
fn each_row_of_a_batch_draws_by_its_own_sign() {
    on_both_builders!(each_row_draws_by_its_own_sign);
}

fn a_resting_batch_keeps_its_signs<B: FrameBuilder>(world: World<B>) {
    let mut watched = Watched::new(world);
    let batch = watched
        .world
        .batches
        .create(300, false, false, 2, 1, 0.9)
        .unwrap();
    let rows = watched.world.batches.get_mut(batch).unwrap();
    rows.set_active_count(300).unwrap();
    let spare = watched.world.batch;
    let rows = watched.world.batches.get_mut(spare).unwrap();
    rows.set_active_count(0).unwrap();
    watched.mirror_rows(batch, true);
    // The third frame finds the batch at rest, where a batch of one sign culls in clusters.
    for frame in 0..4 {
        let draws = watched.step(frame == 0);
        let expected = (200 + LIT_OBJECTS, 100);
        assert_eq!(signs(&draws, template::INSTANCED_LIT), expected, "{frame}");
    }
}

#[test]
fn a_static_batch_of_both_signs_draws_each_row_once_at_rest() {
    on_both_builders!(a_resting_batch_keeps_its_signs);
}

fn levels_keep_the_sign<B: FrameBuilder>(mut world: World<B>) {
    // The batch's mesh gets a coarser level, which every row takes from this far away.
    let settings = world.renderer.settings_mut();
    let level = settings
        .meshes_mut()
        .add(&base_sphere(0.5, [6, 4]))
        .unwrap()
        + 1;
    settings
        .set_mesh_levels(1, &[level], &[1e-6], &[Switch::Error], &[0], 0b10)
        .unwrap();
    let mut watched = Watched::new(world);
    let batch = watched.world.batch;
    watched.mirror_rows(batch, true);
    let draws = watched.step(true);
    let mixed = (BATCH_ROWS + LIT_OBJECTS - MIRRORED_ROWS, MIRRORED_ROWS);
    assert_eq!(signs(&draws, template::INSTANCED_LIT), mixed);
}

#[test]
fn a_level_of_detail_keeps_the_sign_of_its_row() {
    on_both_builders!(levels_keep_the_sign);
}

fn casters_keep_the_sign<B: FrameBuilder>(mut world: World<B>) {
    world.cast_sun_shadows(1);
    let batch = world.batch;
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_shadows(flags::CAST_SHADOWS);
    let mut watched = Watched::new(world);
    watched.mirror_rows(batch, true);
    let draws = watched.step(true);
    let shadows = template::SHADOW_DEPTH;
    assert_eq!(
        signs(&draws, shadows),
        (BATCH_ROWS - MIRRORED_ROWS, MIRRORED_ROWS)
    );
    // A caster draws the faces that look away from the light, by the mesh's own sides.
    for draw in draws.iter().filter(|d| d.template == shadows) {
        assert_ne!(draw.state & state_flags::CULL_FRONT, 0, "{draw:?}");
    }
}

#[test]
fn a_mirrored_row_casts_the_shadow_of_its_own_back_faces() {
    on_both_builders!(casters_keep_the_sign);
}

/// Adds a batch of three blended rows one behind the other, whose middle row mirrors its mesh, with
/// a double-sided material of `features`, and returns the culling states of its draws in order.
fn blended_states<B: FrameBuilder>(mut world: World<B>, features: u32) -> Vec<u32> {
    let two_sided = feature::DOUBLE_SIDED | features;
    let (mesh, material) = blended_pair(&mut world, &grid(1, 1), two_sided);
    let batch = world
        .batches
        .create(3, false, false, mesh, material, 1.5)
        .unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.positions_mut()
        .copy_from_slice(&[0.0, 0.0, -7.0, 0.0, 0.0, 2.0, 0.0, 0.0, 3.0]);
    rows.scales_mut()[3] = -1.0;
    rows.set_active_count(3).unwrap();
    let faces = state_flags::CULL_NONE | state_flags::CULL_FRONT | state_flags::MIRRORED;
    Watched::new(world)
        .step(true)
        .iter()
        .filter(|d| d.state & state_flags::BLEND != 0)
        .flat_map(|d| std::iter::repeat_n(d.state & faces, d.instances as usize))
        .collect()
}

fn blended_rows_draw_their_own_back_first<B: FrameBuilder>(world: World<B>) {
    let mirrored = state_flags::MIRRORED;
    let back = state_flags::CULL_FRONT;
    let expected = [back, 0, back | mirrored, mirrored, back, 0];
    assert_eq!(blended_states(world, 0), expected);
}

fn a_single_pass_takes_no_mark<B: FrameBuilder>(world: World<B>) {
    let states = blended_states(world, feature::SINGLE_PASS);
    assert_eq!(states, [state_flags::CULL_NONE; 3]);
}

#[test]
fn a_blended_row_that_is_mirrored_draws_its_own_back_faces_first() {
    on_both_builders!(blended_rows_draw_their_own_back_first);
}

#[test]
fn a_blended_batch_of_one_pass_draws_its_rows_with_one_pipeline() {
    on_both_builders!(a_single_pass_takes_no_mark);
}

fn both_faces_take_one_pipeline<B: FrameBuilder>(mut world: World<B>) {
    let material = world
        .renderer
        .settings_mut()
        .materials_mut()
        .create(Shading::Lit, feature::DOUBLE_SIDED, [1.0; 4])
        .unwrap()
        + 1;
    let batch = world
        .batches
        .create(300, true, false, 1, material, 0.9)
        .unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(300).unwrap();
    let mut watched = Watched::new(world);
    watched.mirror_rows(batch, true);
    let both: Vec<Draw> = watched
        .step(true)
        .into_iter()
        .filter(|d| d.state & state_flags::CULL_NONE != 0 && d.template == template::INSTANCED_LIT)
        .collect();
    assert_eq!(both.len(), 1, "{both:?}");
    assert_eq!(both[0].instances, 300);
    assert_eq!(both[0].state & state_flags::MIRRORED, 0);
}

#[test]
fn an_opaque_batch_that_shows_both_faces_draws_both_signs_together() {
    on_both_builders!(both_faces_take_one_pipeline);
}
