//! The map of the highest casters in the sun's shadow map, which soft shadow edges read before their
//! search: a scene with hard edges records nothing of it. With soft edges the cascades that draw their
//! layers draw their parts of the map after the last of them, and no other, in one render pass for
//! each layer that holds parts. Checked through the mock backend,
//! which rejects what a real GPU would, and by decoding the lists that the builders record.

mod common;

use std::collections::{HashMap, HashSet};

use common::World;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, layout, pass_flags, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::materials::param;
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
    /// The bind groups that hold the shared array for the passes that read it, and the bundles that
    /// bind one of them.
    readers: HashSet<u32>,
    bundles: HashSet<u32>,
    /// True once a pass of the last frame, other than a cascade's own, bound one of them.
    read: bool,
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
            readers: HashSet::new(),
            bundles: HashSet::new(),
            read: false,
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
        // The bundle that the commands record, and whether they draw a cascade.
        let (mut flags, mut bundle, mut cascade) = (0, None, false);
        self.read = false;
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
                Op::CreateBindGroup if o[1] == layout::FRAME => {
                    self.readers.insert(o[0]);
                }
                Op::BeginBundle => {
                    self.bundles.remove(&o[0]);
                    bundle = Some(o[0]);
                }
                Op::EndBundle => bundle = None,
                Op::SetBindGroup if self.readers.contains(&o[1]) => match bundle {
                    Some(bundle) => {
                        self.bundles.insert(bundle);
                    }
                    None => self.read |= !cascade,
                },
                Op::ExecuteBundles => {
                    self.read |= !cascade && o[1..].iter().any(|id| self.bundles.contains(id));
                }
                Op::BeginRenderPass => {
                    target = [o[0], o[1], o[2]];
                    (flags, cascade) = (o[8], false);
                    if target[0] == NO_TARGET
                        && let Some(&(_, layer)) = self.views.get(&target[2])
                    {
                        passes.push(Pass::Cascade(layer));
                        cascade = true;
                    }
                    began = true;
                }
                Op::SetViewport => place = [o[0], o[1], o[2], o[3]],
                Op::SetPipeline => ours = Some(o[0]) == self.pipeline,
                Op::Draw if ours => {
                    let (texture, layer) = self.views[&target[0]];
                    assert_eq!(self.formats[&texture], format::RGBA16_FLOAT);
                    assert_eq!((o[0], o[1], o[2] % 3), (3, 1, 0));
                    assert!(!self.read, "a pass read the parts before they drew");
                    // The layer also holds the area lights' tables and the parts of the cascades
                    // that keep their layers.
                    assert_eq!(flags, pass_flags::STORE_COLOR, "the layer keeps the rest");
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
    assert!(reach.read, "the frame's own passes read the parts");
    // The far cascades take turns, and one that keeps its layer keeps its part.
    assert_eq!(reach.step(false), with_parts(&[0, 2]));
    assert_eq!(reach.step(false), with_parts(&[0, 1]));
}

/// The pass reads where the camera's receivers stand from its own block, which the frame writes before
/// it submits, and again only where it changed.
#[test]
fn a_frame_writes_where_the_receivers_stand_before_its_parts_draw() {
    let mut reach = Reach::new(World::new(), 0.0093);
    let block = |commands: &[(Op, Vec<u32>)]| {
        let group = commands
            .iter()
            .find(|(op, o)| *op == Op::CreateBindGroup && o[1] == layout::SUN_REACH);
        group.map(|(_, o)| (o[o.len() - 3], o[o.len() - 1]))
    };
    let first = reach.world.step(&mut reach.mock, true);
    let (buffer, bytes) = block(&first).expect("the first frame binds the pass's block");
    let writes = |commands: &[(Op, Vec<u32>)]| {
        let ours = |(op, o): &&(Op, Vec<u32>)| *op == Op::WriteBuffer && o[0] == buffer;
        commands
            .iter()
            .filter(ours)
            .map(|(_, o)| o[3])
            .collect::<Vec<_>>()
    };
    assert_eq!(writes(&first), [bytes]);
    let still = reach.world.step(&mut reach.mock, false);
    assert_eq!(block(&still), None);
    assert!(
        writes(&still).is_empty(),
        "a still camera moves no receiver"
    );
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

/// The still casters of each cascade draw just before it, so between two cascades. They leave the
/// parts together after the last cascade.
#[test]
fn the_still_casters_of_a_cascade_split_no_pass_of_the_parts() {
    let mut reach = Reach::new(World::new(), 0.0093);
    let quality = ShadowQuality {
        far_interval: 1,
        soft_taps: 24,
        keep_still: true,
        ..ShadowQuality::default()
    };
    let settings = reach.world.renderer.settings_mut();
    settings.set_shadow_quality(quality);
    let live = |pass: &Pass| matches!(pass, Pass::Cascade(_));
    let mut kept = 0;
    for frame in 0..6 {
        let passes = reach.step(frame == 0);
        let cascades = passes.iter().filter(|&pass| live(pass)).count();
        // A pass over the still map counts here as a cascade's, since it draws the same layer.
        assert!(cascades == 3 || cascades == 6, "{passes:?}");
        kept += usize::from(cascades == 6);
        let parts = [Pass::Parts, PARTS[0], PARTS[1], PARTS[2]];
        assert_eq!(passes[cascades..], parts, "frame {frame}: {passes:?}");
    }
    assert!(kept > 0, "a frame draws the still map");
}

/// A tinted caster draws its tint pass right after each cascade. The map of the highest casters
/// still waits for the last cascade and draws in one pass.
#[test]
fn a_sun_with_soft_edges_and_a_tinted_caster_draws_one_pass_after_the_last_cascade() {
    let mut reach = Reach::new(World::new(), 0.0093);
    reach
        .world
        .renderer
        .settings_mut()
        .materials_mut()
        .set(1, param::SHADOW_TRANSMISSION, &[0.8, 0.1, 0.1])
        .unwrap();
    assert_eq!(reach.step(true), with_parts(&[0, 1, 2]));
    assert!(reach.pipeline.is_some());
    assert_eq!(reach.step(false), with_parts(&[0, 2]));
    assert_eq!(reach.step(false), with_parts(&[0, 1]));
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
