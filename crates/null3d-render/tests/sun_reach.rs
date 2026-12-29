//! The map of the highest casters in the sun's shadow map, which soft shadow edges read before their
//! search: a scene with hard edges records nothing of it. With soft edges the cascades that draw their
//! layers draw their parts of the map after the last of them, and no other, in one render pass for
//! each layer that holds parts. Checked through the mock backend,
//! which rejects what a real GPU would, and by decoding the lists that the builders record.

mod common;

use std::collections::HashMap;

use common::World;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::shadows::ShadowQuality;

/// A cascade's own pass, the start of a pass that draws parts, or a draw of a cascade's part: its cascade, the layer of the target, and the
/// viewport's first texel and size.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Pass {
    Cascade(u32),
    Parts,
    Part(u32, u32, [u32; 4]),
}

/// A world whose sun casts in `cascades` cascades with an angular size of `angle`.
struct Reach<B: FrameBuilder> {
    world: World<B>,
    mock: MockBackend,
    pipeline: Option<u32>,
    cascades: u32,
    /// The format of each texture, and the texture and the layer that each view shows.
    formats: HashMap<u32, u32>,
    views: HashMap<u32, (u32, u32)>,
}

impl<B: FrameBuilder> Reach<B> {
    fn new(mut world: World<B>, angle: f32) -> Self {
        let both = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
        let commands: Vec<_> = world
            .objects
            .iter()
            .map(|&object| Command::set_flags(object, both, both))
            .collect();
        world.scene.apply_commands(&commands, world.frame).unwrap();
        let mut reach = Self {
            world,
            mock: MockBackend::default(),
            pipeline: None,
            cascades: 3,
            formats: HashMap::new(),
            views: HashMap::new(),
        };
        reach
            .world
            .renderer
            .settings_mut()
            .set_sun([0.0, -1.0, 0.0], [3.0; 3]);
        reach.sun(angle);
        reach.taps(24);
        reach
    }

    fn sun(&mut self, angle: f32) {
        self.world
            .renderer
            .settings_mut()
            .set_sun_shadow(Some(SunShadow {
                angular_size: angle,
                ..common::sun_shadow(self.cascades)
            }));
    }

    /// Sets the taps of the soft edges, with far cascades that take turns.
    fn taps(&mut self, soft_taps: u32) {
        self.world
            .renderer
            .settings_mut()
            .set_shadow_quality(ShadowQuality {
                far_interval: 2,
                soft_taps,
                ..ShadowQuality::default()
            });
    }

    /// Records a frame and returns the passes of its cascades and of their parts, in order.
    fn step(&mut self, structure_changed: bool) -> Vec<Pass> {
        let commands = self.world.step(&mut self.mock, structure_changed);
        let mut passes = Vec::new();
        let (mut target, mut place) = ([0; 3], [0; 4]);
        let (mut ours, mut began) = (false, false);
        for (op, o) in &commands {
            match op {
                Op::CreateRenderPipeline if o[1] == template::SUN_REACH => {
                    assert_eq!(self.pipeline, None, "one pipeline draws the parts");
                    self.pipeline = Some(o[0]);
                }
                Op::CreateTexture => {
                    self.formats.insert(o[0], o[4]);
                }
                Op::CreateTextureView => {
                    self.views.insert(o[0], (o[1], o[3]));
                }
                Op::BeginRenderPass => {
                    target = [o[0], o[1], o[2]];
                    if target[0] == NO_TARGET
                        && let Some(&(_, layer)) = self.views.get(&target[2])
                    {
                        passes.push(Pass::Cascade(layer));
                    }
                    began = true;
                }
                Op::SetViewport => place = [o[0], o[1], o[2], o[3]],
                Op::SetPipeline => ours = Some(o[0]) == self.pipeline,
                Op::Draw if ours => {
                    let (texture, layer) = self.views[&target[0]];
                    assert_eq!(self.formats[&texture], format::RGBA16_FLOAT);
                    assert_eq!((o[0], o[1], o[2] % 3), (3, 1, 0));
                    if std::mem::take(&mut began) {
                        passes.push(Pass::Parts);
                    }
                    passes.push(Pass::Part(o[2] / 3, layer, place));
                }
                _ => {}
            }
        }
        passes
    }
}

/// Each cascade's part of the map for a shadow map of 1024 texels.
const PARTS: [Pass; 4] = [
    Pass::Part(0, 1, [128, 0, 32, 32]),
    Pass::Part(1, 1, [0, 128, 32, 32]),
    Pass::Part(2, 1, [128, 128, 32, 32]),
    Pass::Part(3, 2, [128, 0, 32, 32]),
];

fn with_parts(cascades: &[u32]) -> Vec<Pass> {
    let mut passes: Vec<_> = cascades.iter().map(|&k| Pass::Cascade(k)).collect();
    // The fourth cascade's part lies in a layer of its own, so in a pass of its own.
    for layer in [0..3, 3..4] {
        let parts = cascades.iter().filter(|&k| layer.contains(k));
        let mut parts = parts.map(|&k| PARTS[k as usize]).peekable();
        passes.extend(parts.peek().map(|_| Pass::Parts));
        passes.extend(parts);
    }
    passes
}

#[test]
fn a_sun_with_hard_edges_draws_no_map_of_its_highest_casters() {
    let mut reach = Reach::new(World::new(), 0.0);
    let cascades = [0, 1, 2].map(Pass::Cascade);
    assert_eq!(reach.step(true), cascades);
    assert_eq!(reach.pipeline, None);
}

#[test]
fn the_cascades_that_draw_draw_their_parts_in_one_pass_after_the_last() {
    let mut reach = Reach::new(World::new(), 0.0093);
    assert_eq!(reach.step(true), with_parts(&[0, 1, 2]));
    assert!(reach.pipeline.is_some());
    // The far cascades take turns, and one that keeps its layer keeps its part.
    assert_eq!(reach.step(false), with_parts(&[0, 2]));
    assert_eq!(reach.step(false), with_parts(&[0, 1]));
}

#[test]
fn the_fourth_cascade_draws_its_part_in_its_own_layer() {
    let mut reach = Reach::new(World::new(), 0.0093);
    reach.cascades = 4;
    reach.sun(0.0093);
    assert_eq!(reach.step(true), with_parts(&[0, 1, 2, 3]));
}

#[test]
fn the_parts_stop_with_the_soft_edges_and_all_draw_when_they_come_back() {
    let mut reach = Reach::new(World::new(), 0.0093);
    reach.step(true);
    reach.step(false);
    reach.taps(0);
    assert_eq!(reach.step(false), [0, 1].map(Pass::Cascade));
    assert_eq!(reach.step(false), [0, 2].map(Pass::Cascade));
    // The parts of the cascades that drew are old now, so none may wait for its cascade's turn.
    reach.taps(24);
    assert_eq!(reach.step(false), with_parts(&[0, 1, 2]));
    assert_eq!(reach.step(false), with_parts(&[0, 2]));
}

/// A light too narrow for the texels leaves out no place, so no part draws. A wider one then wants
/// the parts of cascades that keep their layers too, and those draw at once.
#[test]
fn a_part_that_no_search_read_draws_once_one_does() {
    let mut reach = Reach::new(World::new(), 0.0002);
    assert_eq!(reach.step(true), [0, 1, 2].map(Pass::Cascade));
    assert_eq!(reach.step(false), [0, 2].map(Pass::Cascade));
    reach.sun(0.0093);
    let mut passes = vec![Pass::Parts, PARTS[2]];
    passes.extend(with_parts(&[0, 1]));
    assert_eq!(reach.step(false), passes);
    assert_eq!(reach.step(false), with_parts(&[0, 2]));
}

#[test]
fn a_new_gpu_draws_the_map_again() {
    let mut reach = Reach::new(World::new(), 0.0093);
    reach.step(true);
    reach.world.renderer.reset_gpu();
    reach.mock = MockBackend::default();
    reach.pipeline = None;
    assert_eq!(reach.step(false), with_parts(&[0, 1, 2]));
}

#[test]
fn webgl2_draws_no_map_of_the_highest_casters() {
    let renderer = CpuCulledRenderer::new(CpuCulledConfig::default());
    let mut reach = Reach::new(World::build(renderer), 0.0093);
    reach.step(true);
    assert!(
        reach
            .step(false)
            .iter()
            .all(|pass| matches!(pass, Pass::Cascade(_)))
    );
    assert_eq!(reach.pipeline, None);
}
