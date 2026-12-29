//! The kept maps of still casters on the WebGPU frame builder, read from the lists it records and
//! checked through the mock backend, which rejects what a real GPU would: a cascade that draws
//! copies the depth of the casters that never move, and draws only the others over it. WebGL2
//! cannot copy depth, so its frame builder draws every caster as without the setting.

mod common;

use std::collections::HashMap;

use common::{World, count};
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, pass_flags, texture_usage, view};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::RendererConfig;
use null3d_render::materials::{MapSlot, MaterialTable, Shading, feature, param};
use null3d_render::shadows::ShadowQuality;

/// Three cascades of 1,024 texels on each side, out to 60 m, on the default layer.
const SUN: SunShadow = SunShadow {
    cascades: 3,
    map_size: 1024,
    bias: 0.5,
    angular_size: 0.0,
    normal_bias: 1.0,
    intensity: 1.0,
    distance: 60.0,
    auto: false,
    contact: 0.0,
    layers: DEFAULT_LAYERS,
    hero: None,
    hero_size: 0,
};

/// Every cascade draws in every frame, and keeps its still casters when `keep_still`.
fn quality(keep_still: bool) -> ShadowQuality {
    ShadowQuality {
        far_interval: 1,
        keep_still,
        ..ShadowQuality::default()
    }
}

/// The common world, whose lit box and lit ball cast the sun's shadows, with the ball dynamic.
fn shadowed<B: FrameBuilder>(mut world: World<B>, keep_still: bool) -> World<B> {
    let [lit_box, _, ball, _] = world.objects[..] else {
        panic!("four objects")
    };
    let casts = flags::CAST_SHADOWS;
    let commands = [
        Command::set_flags(lit_box, casts, casts),
        Command::set_flags(ball, casts, casts),
        Command::set_dynamic(ball, true),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    let settings = world.renderer.settings_mut();
    settings.set_sun_shadow(Some(SUN));
    settings.set_shadow_quality(quality(keep_still));
    world
}

/// One step of a frame's shadow maps, of the cascade that it names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    /// The still casters' depth goes into the still map: the bucket draws of the pass.
    Still { cascade: u32, draws: usize },
    /// The still map's layer goes into the shadow map's.
    Copy { cascade: u32 },
    /// The cascade's pass over the shadow map: whether it clears its layer first, and its draws.
    Live {
        cascade: u32,
        clears: bool,
        draws: usize,
    },
}

/// What the lists replayed so far made: the maps, their layers' views and the bundles.
#[derive(Default)]
struct Watch {
    /// The shadow map's texture and the still map's, by the usage that a copy needs of each.
    live: u32,
    still: Option<u32>,
    /// The texture and the layer of each view.
    views: HashMap<u32, (u32, u32)>,
    /// The indirect draws of each bundle.
    bundles: HashMap<u32, usize>,
}

impl Watch {
    /// Steps `world` by one frame, and lists what the frame did to the shadow maps.
    fn step<B: FrameBuilder>(
        &mut self,
        world: &mut World<B>,
        mock: &mut MockBackend,
        structure_changed: bool,
    ) -> Vec<Step> {
        let commands = world.step(mock, structure_changed);
        self.read(&commands)
    }

    fn read(&mut self, commands: &[(Op, Vec<u32>)]) -> Vec<Step> {
        let mut steps = Vec::new();
        let mut bundle = 0;
        let mut pass = false;
        for (op, o) in commands {
            match op {
                Op::CreateTexture
                    if format::is_depth(o[4]) && o[8] == view::D2_ARRAY && o[1] == SUN.map_size =>
                {
                    if o[5] & texture_usage::COPY_SRC != 0 {
                        self.still = Some(o[0]);
                    } else {
                        self.live = o[0];
                        if o[5] & texture_usage::COPY_DST == 0 {
                            self.still = None;
                        }
                    }
                }
                Op::CreateTextureView => {
                    self.views.insert(o[0], (o[1], o[3]));
                }
                Op::BeginBundle => {
                    bundle = o[0];
                    self.bundles.insert(bundle, 0);
                }
                Op::DrawIndexedIndirect => {
                    if let Some(draws) = self.bundles.get_mut(&bundle) {
                        *draws += 1;
                    }
                }
                Op::EndBundle => bundle = 0,
                Op::BeginRenderPass => {
                    pass = false;
                    let Some(&(texture, cascade)) = self.views.get(&o[2]) else {
                        continue;
                    };
                    if o[0] != NO_TARGET || o[1] != 0 && o[1] != NO_TARGET {
                        continue;
                    }
                    let clears = o[8] & pass_flags::CLEAR_DEPTH != 0;
                    assert_ne!(o[8] & pass_flags::STORE_DEPTH, 0);
                    let role = if Some(texture) == self.still {
                        assert!(clears, "a still layer starts empty");
                        steps.push(Step::Still { cascade, draws: 0 });
                        PassRole::StillCascade
                    } else if texture == self.live {
                        steps.push(Step::Live {
                            cascade,
                            clears,
                            draws: 0,
                        });
                        PassRole::ShadowCascade
                    } else {
                        continue;
                    };
                    assert_eq!(o[o.len() - 2], pass_role::label(role, cascade));
                    pass = true;
                }
                Op::ExecuteBundles if pass => {
                    let drawn: usize = o[1..=o[0] as usize].iter().map(|b| self.bundles[b]).sum();
                    if let Some(Step::Still { draws, .. } | Step::Live { draws, .. }) =
                        steps.last_mut()
                    {
                        *draws += drawn;
                    }
                }
                Op::EndRenderPass => pass = false,
                Op::CopyTextureToTexture if Some(o[0]) == self.still => {
                    let [cascade, side] = [o[4], SUN.map_size];
                    let whole = [self.live, 0, 0, 0, cascade, side, side, 1];
                    assert_eq!(o[1..5], [0, 0, 0, cascade]);
                    assert_eq!(o[5..], whole, "a whole layer into the same cascade's");
                    steps.push(Step::Copy { cascade });
                }
                _ => {}
            }
        }
        steps
    }
}

/// The steps of a frame whose cascades all copy kept layers, with `draws` moving casters' buckets.
fn kept(draws: usize) -> Vec<Step> {
    (0..SUN.cascades)
        .flat_map(|cascade| {
            let live = Step::Live {
                cascade,
                clears: false,
                draws,
            };
            [Step::Copy { cascade }, live]
        })
        .collect()
}

/// The cascades whose still casters a frame drew into the still map.
fn redrawn(steps: &[Step]) -> Vec<u32> {
    let still = |step: &Step| match step {
        Step::Still { cascade, .. } => Some(*cascade),
        _ => None,
    };
    steps.iter().filter_map(still).collect()
}

/// Steps until every cascade copies a kept layer, which takes the draws of a cascade's rest.
fn settle(world: &mut World, mock: &mut MockBackend, watch: &mut Watch) {
    for _ in 0..12 {
        watch.step(world, mock, false);
    }
    assert_eq!(watch.step(world, mock, false), kept(1));
}

/// A world that keeps its still casters, after its first frames.
fn settled() -> (World, MockBackend, Watch) {
    let mut world = shadowed(World::new(), true);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(&mut world, &mut mock, true);
    settle(&mut world, &mut mock, &mut watch);
    (world, mock, watch)
}

#[test]
fn a_cascade_copies_its_still_casters_and_draws_only_the_ones_that_move() {
    let mut world = shadowed(World::new(), true);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    // The first frame draws the still box into the still map, then copies it, then draws the ball.
    let first = watch.step(&mut world, &mut mock, true);
    let mut order = Vec::new();
    for cascade in 0..SUN.cascades {
        order.push(Step::Still { cascade, draws: 1 });
        order.push(Step::Copy { cascade });
        order.push(Step::Live {
            cascade,
            clears: false,
            draws: 1,
        });
    }
    for cascade in 0..SUN.cascades {
        let of = |steps: &[Step]| -> Vec<Step> {
            let mut steps = steps.to_vec();
            steps.retain(|step| match *step {
                Step::Still { cascade: c, .. }
                | Step::Copy { cascade: c }
                | Step::Live { cascade: c, .. } => c == cascade,
            });
            steps
        };
        assert_eq!(of(&first), of(&order));
    }
    // From then on the box costs a copy, while the ball moves in every frame.
    let ball = world.objects[2];
    for frame in 0..8 {
        let at = [frame as f32 * 0.1, 0.0, 0.0];
        world.scene.set_position(ball, at).unwrap();
        assert_eq!(watch.step(&mut world, &mut mock, false), kept(1));
    }
}

#[test]
fn without_the_setting_or_on_webgl2_every_caster_draws_in_each_cascade() {
    let every: Vec<Step> = (0..SUN.cascades)
        .map(|cascade| Step::Live {
            cascade,
            clears: true,
            draws: 2,
        })
        .collect();
    let mut world = shadowed(World::new(), false);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    assert_eq!(watch.step(&mut world, &mut mock, true), every);
    assert_eq!(watch.still, None);
    // The setting changes during play: the still map comes, and goes again.
    let set = |world: &mut World, keep: bool| {
        let settings = world.renderer.settings_mut();
        settings.set_shadow_quality(quality(keep));
    };
    set(&mut world, true);
    let first = watch.step(&mut world, &mut mock, false);
    assert_eq!(redrawn(&first), [0, 1, 2]);
    assert!(watch.still.is_some());
    set(&mut world, false);
    assert_eq!(watch.step(&mut world, &mut mock, false), every);
    assert_eq!(watch.still, None);

    // The direct path counts its draws as it records them, and WebGL2 cannot copy depth.
    let direct = RendererConfig {
        direct_draws: true,
        ..RendererConfig::default()
    };
    let mut world = shadowed(World::with_config(direct), true);
    let mut watch = Watch::default();
    let mut mock = MockBackend::default();
    let steps = watch.step(&mut world, &mut mock, true);
    assert_eq!((steps.len(), watch.still), (3, None));
    let config = CpuCulledConfig::default();
    let mut world = shadowed(World::build(CpuCulledRenderer::new(config)), true);
    let commands = {
        world.record(true);
        world.commands()
    };
    assert_eq!(count(&commands, Op::CopyTextureToTexture), 0);
}

#[test]
fn a_still_caster_that_moves_hides_or_goes_draws_the_still_casters_again() {
    let (mut world, mut mock, mut watch) = settled();
    let lit_box = world.objects[0];
    let all = [0, 1, 2];
    world.scene.set_position(lit_box, [0.0, 1.0, 0.0]).unwrap();
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), all);
    settle(&mut world, &mut mock, &mut watch);
    let hide = [Command::set_visible(lit_box, false)];
    world.scene.apply_commands(&hide, world.frame).unwrap();
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), all);
    settle(&mut world, &mut mock, &mut watch);
    // A caster that starts to move by itself leaves the still map for the moving ones.
    let start = [
        Command::set_visible(lit_box, true),
        Command::set_dynamic(lit_box, true),
    ];
    world.scene.apply_commands(&start, world.frame).unwrap();
    let moved = watch.step(&mut world, &mut mock, true);
    assert_eq!(redrawn(&moved), all);
    let draws = |step: &Step| match step {
        Step::Still { draws, .. } | Step::Live { draws, .. } => *draws,
        Step::Copy { .. } => 0,
    };
    assert_eq!(moved.iter().map(draws).max(), Some(2));
}

#[test]
fn a_flying_camera_draws_the_still_casters_in_few_of_its_frames() {
    let (mut world, mut mock, mut watch) = settled();
    let mut draws = [0; 3];
    for frame in 1..=120 {
        let way = frame as f32 / 60.0 * 10.0;
        world.aim([way * 0.5, 2.0, 20.0 - way], way * 0.01, 0.0);
        let steps = watch.step(&mut world, &mut mock, false);
        for cascade in redrawn(&steps) {
            draws[cascade as usize] += 1;
        }
        let copies = steps.iter().filter(|s| matches!(s, Step::Copy { .. }));
        assert_eq!(copies.count(), 3, "frame {frame}: {steps:?}");
    }
    assert!(
        draws[0] <= 60 && draws[1] <= 30 && draws[2] <= 20,
        "{draws:?}"
    );
    assert!(draws[0] > 0, "the nearest box cannot hold a flight of 20 m");
}

#[test]
fn a_mask_that_changes_draws_the_still_casters_again_and_a_color_does_not() {
    let mut world = shadowed(World::new(), true);
    let lit_box = world.objects[0];
    let masked = feature::ALPHA_MASK;
    // The box's map arrives before the first frame, and the other later.
    let (texture, mesh, _) = world.add_mapped(64);
    world.add_mapped(64);
    let materials = world.renderer.settings_mut().materials_mut();
    let id = materials
        .create(Shading::StandardMaps, masked, [1.0, 1.0, 1.0, 0.8])
        .unwrap();
    materials
        .set_map(id, MapSlot::BaseColor, texture, false)
        .unwrap();
    let paint = [
        Command::set_mesh(lit_box, mesh),
        Command::set_material(lit_box, id + 1),
    ];
    world.scene.apply_commands(&paint, world.frame).unwrap();
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    world.arrive(&mut mock, 1, 64);
    watch.step(&mut world, &mut mock, true);
    settle(&mut world, &mut mock, &mut watch);
    let set = |world: &mut World, change: &dyn Fn(&mut MaterialTable)| {
        change(world.renderer.settings_mut().materials_mut());
    };
    set(&mut world, &|m| {
        m.set(id, param::COLOR, &[0.2, 0.4, 0.6]).unwrap()
    });
    assert_eq!(watch.step(&mut world, &mut mock, false), kept(1));
    set(&mut world, &|m| m.set(id, param::OPACITY, &[0.3]).unwrap());
    let all = [0, 1, 2];
    let steps = watch.step(&mut world, &mut mock, false);
    assert_eq!(redrawn(&steps), all);
    let drawn = |step: &Step| matches!(step, Step::Still { draws: 1, .. });
    assert_eq!(steps.iter().filter(|step| drawn(step)).count(), 3);
    settle(&mut world, &mut mock, &mut watch);
    // Texels that arrive may be those of a mask.
    world.arrive(&mut mock, 2, 64);
    let mut seen = Vec::new();
    for _ in 0..3 {
        seen.extend(redrawn(&watch.step(&mut world, &mut mock, false)));
    }
    assert_eq!(seen, all);
}

#[test]
fn layers_drawn_while_a_pipeline_builds_draw_again_once_it_is_built() {
    let mut world = shadowed(World::new(), true);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    world.pipelines_built = 0;
    let all = [0, 1, 2];
    for frame in 0..3 {
        let steps = watch.step(&mut world, &mut mock, frame == 0);
        assert_eq!(redrawn(&steps), all, "frame {frame}");
    }
    world.pipelines_built = u32::MAX;
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), all);
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), []);
}
