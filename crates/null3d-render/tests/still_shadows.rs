//! The kept maps of still casters on the WebGPU frame builder, read from the lists it records and
//! checked through the mock backend, which rejects what a real GPU would: a cascade that draws
//! copies the depth of the casters that never move, and draws only the others over it. WebGL2
//! cannot copy depth, so its frame builder draws every caster as without the setting.

mod common;

use std::collections::HashMap;

use common::{World, base_box, count};
use null3d_core::cells::CELL_SIZE;
use null3d_core::handle::Handle;
use null3d_core::instances::InstanceBatch;
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::levels::Switch;
use null3d_core::lights::{SunShadow, value};
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, pass_flags, template, texture_usage, view};
use null3d_gpu::mock::MockBackend;
use null3d_gpu::pass_role::{self, PassRole};
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::{FrameBuilder, LevelQuality};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::materials::{CustomShading, MapSlot, MaterialTable, Shading, feature, param};
use null3d_render::shadows::ShadowQuality;
use null3d_render::taa::{Taa, Upscale};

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
struct Watch {
    /// The shadow map's texture and the still map's, by the usage that a copy needs of each.
    live: u32,
    still: Option<u32>,
    /// The cascades that have a layer in the still map, one bit each. Its layers follow one another.
    kept: u32,
    /// How often the shadow map was made.
    made: u32,
    /// The texture and the layer of each view.
    views: HashMap<u32, (u32, u32)>,
    /// The indirect draws of each bundle.
    bundles: HashMap<u32, usize>,
}

impl Default for Watch {
    fn default() -> Self {
        Self::keeping(0b111)
    }
}

impl Watch {
    /// The watch of a world whose cascades `kept` have a layer in the still map.
    fn keeping(kept: u32) -> Self {
        Self {
            live: 0,
            still: None,
            kept,
            made: 0,
            views: HashMap::new(),
            bundles: HashMap::new(),
        }
    }

    /// The cascade whose still casters layer `layer` of the still map holds.
    fn cascade_of(&self, layer: u32) -> u32 {
        let mut cascades = (0..32).filter(|k| self.kept & (1 << k) != 0);
        cascades.nth(layer as usize).expect("a layer for a cascade")
    }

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
            if *op == Op::CreateTexture && Some(o[0]) == self.still {
                // Another texture takes the handle of a still map that is gone.
                self.still = None;
            }
            match op {
                Op::CreateTexture
                    if o[4] == format::DEPTH16_UNORM
                        && o[8] == view::D2_ARRAY
                        && o[1] == SUN.map_size =>
                {
                    if o[5] & texture_usage::COPY_SRC != 0 {
                        assert_eq!(o[3], self.kept.count_ones(), "a layer for each cascade");
                        self.still = Some(o[0]);
                    } else {
                        self.live = o[0];
                        self.made += 1;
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
                    let Some(&(texture, layer)) = self.views.get(&o[2]) else {
                        continue;
                    };
                    let mut cascade = layer;
                    if o[0] != NO_TARGET || o[1] != 0 && o[1] != NO_TARGET {
                        continue;
                    }
                    let clears = o[8] & pass_flags::CLEAR_DEPTH != 0;
                    assert_ne!(o[8] & pass_flags::STORE_DEPTH, 0);
                    let role = if Some(texture) == self.still {
                        assert!(clears, "a still layer starts empty");
                        cascade = self.cascade_of(layer);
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
                    let [layer, side] = [o[4], SUN.map_size];
                    let cascade = self.cascade_of(layer);
                    let whole = [self.live, 0, 0, 0, cascade, side, side, 1];
                    assert_eq!(o[1..5], [0, 0, 0, layer]);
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
    let mut world = shadowed(World::new(), false);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    // Every cascade clears its layer and draws the casters that its view sees; the near cascade,
    // whose view holds neither caster, draws none of its buckets.
    let every = watch.step(&mut world, &mut mock, true);
    assert_eq!(every.len(), SUN.cascades as usize, "{every:?}");
    assert!(
        every
            .iter()
            .all(|step| matches!(step, Step::Live { clears: true, .. })),
        "{every:?}"
    );
    assert!(
        every
            .iter()
            .filter(|step| matches!(step, Step::Live { cascade, .. } if *cascade != 0))
            .all(|step| matches!(step, Step::Live { draws: 2, .. })),
        "{every:?}"
    );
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
        let way = frame as f32 / 60.0 * 3.0;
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
    assert!(draws[0] > 0, "the nearest box cannot hold a flight of 6 m");
}

/// The casters pick their levels by the pixels of the frame. The temporal upscale rebuilds the whole
/// canvas, so its casters pick by the canvas at every render scale, and their layers stay.
#[test]
fn a_new_render_scale_draws_the_still_casters_again_but_not_under_the_upscale() {
    for (upscale, drawn) in [(None, vec![0, 1, 2]), (Some(Upscale::default()), vec![])] {
        let mut world = shadowed(World::new(), true);
        let taa = upscale.map(|upscale| Taa {
            upscale: Some(upscale),
            ..Taa::default()
        });
        world.renderer.settings_mut().set_taa(taa);
        let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
        watch.step(&mut world, &mut mock, true);
        settle(&mut world, &mut mock, &mut watch);
        let half = RenderScale::from_thousandths(500);
        world.render_scale = half;
        world.renderer.settings_mut().set_level_scale(half);
        let steps = watch.step(&mut world, &mut mock, false);
        assert_eq!(redrawn(&steps), drawn, "{upscale:?}");
    }
}

/// The browser's zoom changes the device pixels per CSS pixel alone, and the leaf cards count them.
#[test]
fn a_new_pixel_ratio_draws_the_still_casters_again() {
    let mut world = shadowed(World::new(), true);
    let settings = world.renderer.settings_mut();
    settings.set_level_quality(LevelQuality {
        card_pixels: 12.0,
        card_ratio: 2.0,
        ..LevelQuality::default()
    });
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(&mut world, &mut mock, true);
    settle(&mut world, &mut mock, &mut watch);
    let mut zoom = |ratio: f32| {
        world.renderer.settings_mut().set_pixel_ratio(ratio);
        redrawn(&watch.step(&mut world, &mut mock, false))
    };
    assert_eq!(zoom(2.0), [0, 1, 2]);
    // The quality counts no more than two device pixels, so a closer zoom picks the same cards.
    assert_eq!(zoom(3.0), []);
}

#[test]
fn a_sun_without_shadows_keeps_no_shadow_memory() {
    let (mut world, mut mock, mut watch) = settled();
    let memory = |world: &World| world.renderer.settings().shadow_memory().0;
    let kept = memory(&world);
    assert!(kept > 0);
    let sun = |world: &mut World, cascades: Option<u32>| match cascades {
        Some(cascades) => world.cast_sun_shadows(cascades),
        None => world.renderer.settings_mut().set_sun_shadow(None),
    };
    sun(&mut world, None);
    watch.step(&mut world, &mut mock, false);
    assert_eq!(memory(&world), 0);
    // The sun casts again: the cascades keep their layers as before.
    sun(&mut world, Some(3));
    watch.step(&mut world, &mut mock, false);
    settle(&mut world, &mut mock, &mut watch);
    assert_eq!(memory(&world), kept);
}

#[test]
fn a_mask_that_changes_draws_the_still_casters_again_and_a_color_does_not() {
    let mut world = shadowed(World::new(), true);
    let lit_box = world.objects[0];
    let masked = feature::ALPHA_MASK;
    // The box's map arrives before the first frame, and the other later.
    let (texture, mesh, _) = world.add_mapped(64);
    let (other, ..) = world.add_mapped(64);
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
    // The other texture's texels shape no caster, so their arrival changes no shadow.
    world.arrive(&mut mock, 2, 64);
    for _ in 0..4 {
        assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), []);
    }
    let ready = |world: &World, map| world.renderer.settings().textures().ready_layer(map);
    assert!(ready(&world, other).is_some());
    // New texels of the mask do, once while it waits for them and once more when they are there.
    let textures = world.renderer.settings_mut().textures_mut();
    textures.set_image(texture, 64, 64, 0).unwrap();
    for ready_then in [false, true] {
        if ready_then {
            world.arrive(&mut mock, 3, 64);
        }
        let mut seen = Vec::new();
        for _ in 0..3 {
            seen.extend(redrawn(&watch.step(&mut world, &mut mock, false)));
        }
        assert_eq!(seen, all, "ready: {ready_then}");
        assert_eq!(ready(&world, texture).is_some(), ready_then);
        settle(&mut world, &mut mock, &mut watch);
    }
}

/// The steps of a cascade that draws `draws` buckets into its cleared layer.
fn whole(cascade: u32, draws: usize) -> Step {
    Step::Live {
        cascade,
        clears: true,
        draws,
    }
}

#[test]
fn the_still_map_takes_only_the_memory_that_the_shadow_maps_leave_of_their_limit() {
    const MIB: u64 = 1 << 20;
    let mut world = shadowed(World::new(), true);
    // A sun of the light table, as the spot light that follows makes the table choose the sun.
    let (_, sun) = world.add_sun(SUN.cascades);
    let table = world.light_table.as_mut().unwrap();
    let size = SUN.map_size as f32;
    table.set_value(sun, value::SHADOW_MAP_SIZE, size).unwrap();
    // The sun's three layers take 6 MiB and a kept layer 2, so 10 MiB leave room for two.
    let limited = ShadowQuality {
        still_limit: 10 * MIB,
        ..quality(true)
    };
    world.renderer.settings_mut().set_shadow_quality(limited);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::keeping(0b110));
    let first = watch.step(&mut world, &mut mock, true);
    assert_eq!(redrawn(&first), [1, 2]);
    for _ in 0..12 {
        watch.step(&mut world, &mut mock, false);
    }
    let mut steps = vec![whole(0, 2)];
    steps.extend_from_slice(&kept(1)[2..]);
    assert_eq!(watch.step(&mut world, &mut mock, false), steps);
    // A spot light's tile takes 1 MiB, so one layer has to go in the same frame, and the nearest
    // of the kept cascades keeps its own. The shadow map stays the texture that it is.
    world.add_spot([0.0, 5.0, 0.0], 10.0);
    watch.kept = 0b010;
    let steps = watch.step(&mut world, &mut mock, true);
    assert_eq!(redrawn(&steps), [1]);
    assert!(steps.contains(&whole(0, 2)) && steps.contains(&whole(2, 2)));
    // A limit without room for a layer takes the still map away, and every caster draws again.
    let full = ShadowQuality {
        still_limit: 8 * MIB,
        ..limited
    };
    world.renderer.settings_mut().set_shadow_quality(full);
    for _ in 0..4 {
        let steps = watch.step(&mut world, &mut mock, false);
        // The near cascade's view holds neither caster, so its bundle draws none of its buckets.
        let live = |step: &Step| {
            matches!(
                step,
                Step::Live {
                    clears: true,
                    draws,
                    cascade,
                    ..
                } if *draws == if *cascade == 0 { 0 } else { 2 }
            )
        };
        assert!(!steps.is_empty() && steps.iter().all(live), "{steps:?}");
    }
    assert_eq!(watch.made, 1);
}

#[test]
fn turning_the_setting_on_or_off_draws_every_cascade_in_that_frame() {
    // The far cascades keep their layers for a few frames, up to the most that the governor asks.
    for far_interval in [3, 8] {
        let mut world = shadowed(World::new(), false);
        let set = |world: &mut World, keep: bool| {
            let quality = ShadowQuality {
                far_interval,
                ..quality(keep)
            };
            world.renderer.settings_mut().set_shadow_quality(quality);
        };
        set(&mut world, false);
        let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
        let drawn = |steps: &[Step]| -> Vec<u32> {
            let live = |step: &Step| match step {
                Step::Live { cascade, .. } => Some(*cascade),
                _ => None,
            };
            steps.iter().filter_map(live).collect()
        };
        let mut step = |world: &mut World, frame: u32| {
            world.aim([0.0, 2.0, 20.0 - 0.01 * frame as f32], 0.0, 0.0);
            drawn(&watch.step(world, &mut mock, frame == 1))
        };
        for frame in 1..=100 {
            let turns = frame > 1 && frame % 10 == 0;
            if turns {
                set(&mut world, frame % 20 == 10);
            }
            let cascades = step(&mut world, frame);
            // The map is a new texture then, so a cascade that waited for its turn would hold nothing.
            if frame == 1 || turns {
                assert_eq!(
                    cascades,
                    [0, 1, 2],
                    "interval {far_interval}, frame {frame}"
                );
            } else {
                assert!(cascades.len() < 3, "interval {far_interval}, frame {frame}");
            }
        }
        assert_eq!(watch.made, 11);
    }
}

/// A material that cuts and moves its casters in WGSL of its own and holds them still, by table id.
fn still_custom(world: &mut World, row_values: bool) -> u32 {
    let features = feature::ALPHA_MASK | feature::CASTER_COVERAGE | feature::STILL_CASTER;
    custom(world, row_values, features)
}

/// A material with a caster in WGSL of its own and the features `features`, by table id.
fn custom(world: &mut World, row_values: bool, features: u32) -> u32 {
    let shading = Shading::Custom(CustomShading {
        template: template::CUSTOM_FIRST,
        attributes: 0,
        base_color: true,
        textures: 0,
        transmission: false,
        row_values,
        caster: true,
        object_ids: false,
        shapes_depth: false,
        unlit: false,
        reads_clock: true,
    });
    let materials = world.renderer.settings_mut().materials_mut();
    materials.create(shading, features, [1.0; 4]).unwrap()
}

#[test]
fn a_uniform_of_a_custom_still_caster_draws_the_still_casters_again() {
    let mut world = shadowed(World::new(), true);
    let id = still_custom(&mut world, false);
    let plain = still_custom(&mut world, false);
    let paint = [Command::set_material(world.objects[0], id + 1)];
    world.scene.apply_commands(&paint, world.frame).unwrap();
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(&mut world, &mut mock, true);
    settle(&mut world, &mut mock, &mut watch);
    let mut set = |world: &mut World, id: u32, value: f32| {
        let materials = world.renderer.settings_mut().materials_mut();
        materials.set_values(id, 2, &[value]).unwrap();
        redrawn(&watch.step(world, &mut mock, false))
    };
    assert_eq!(set(&mut world, id, 0.5), [0, 1, 2]);
    // The same value again changes nothing, and neither does a material that no caster has.
    for _ in 0..12 {
        assert!(set(&mut world, id, 0.5).is_empty());
    }
    assert!(set(&mut world, plain, 0.5).is_empty());
    assert_eq!(set(&mut world, id, 0.6), [0, 1, 2]);
}

#[test]
fn a_row_of_a_still_batch_draws_the_still_casters_again_by_its_range_color_and_values() {
    let mut world = shadowed(World::new(), true);
    let id = still_custom(&mut world, true);
    let mesh = world.scene.meshes()[world.objects[0].slot() as usize];
    let batch = world.batches.create(8, false, true, mesh, id + 1, 0.9);
    let batch = batch.unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(8).unwrap();
    rows.set_shadows(flags::CAST_SHADOWS);
    rows.colors_mut().fill(1.0);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(&mut world, &mut mock, true);
    let mut change = |world: &mut World, change: &dyn Fn(&mut InstanceBatch)| {
        for _ in 0..12 {
            watch.step(world, &mut mock, false);
        }
        assert_eq!(redrawn(&watch.step(world, &mut mock, false)), []);
        change(world.batches.get_mut(batch).unwrap());
        redrawn(&watch.step(world, &mut mock, false))
    };
    let row = |rows: &mut InstanceBatch| rows.mark_dirty(3, 1).unwrap();
    assert_eq!(
        change(&mut world, &|rows| {
            rows.colors_mut()[3 * 4 + 3] = 0.25;
            row(rows);
        }),
        [0, 1, 2]
    );
    assert_eq!(
        change(&mut world, &|rows| {
            rows.values_mut()[3 * 4] = 7.0;
            row(rows);
        }),
        [0, 1, 2]
    );
    assert_eq!(
        change(&mut world, &|rows| {
            rows.try_row_ranges_mut().unwrap()[3 * 2 + 1] = 2.0;
            row(rows);
        }),
        [0, 1, 2]
    );
}

/// Places a kilometer or more away: by whole cells, where a caster's row stays the same relative to
/// its cell, and across the edge of a cell by a small step.
const FAR_PLACES: [[f32; 3]; 5] = [
    [0.0, -1000.0, 0.0],
    [0.0, -1024.0, 0.0],
    [1024.0, 0.0, 0.0],
    [1324.0, 0.0, 0.0],
    [-10_240.0, 0.0, 2048.0],
];

#[test]
fn a_still_caster_that_leaves_its_cell_takes_its_shadow_along() {
    let (mut world, mut mock, mut watch) = settled();
    let lit_box = world.objects[0];
    for far in FAR_PLACES {
        for at in [far, [0.0; 3]] {
            world.scene.set_position(lit_box, at).unwrap();
            let steps = watch.step(&mut world, &mut mock, false);
            assert_eq!(redrawn(&steps), [0, 1, 2], "{far:?} to {at:?}");
            settle(&mut world, &mut mock, &mut watch);
        }
    }
    // The edge between two cells lies 512 m out, where the camera follows the box.
    world
        .scene
        .set_position(lit_box, [511.9, 0.0, 0.0])
        .unwrap();
    world.aim([512.0, 2.0, 20.0], 0.0, 0.0);
    watch.step(&mut world, &mut mock, false);
    settle(&mut world, &mut mock, &mut watch);
    for x in [512.1, 511.9] {
        world.scene.set_position(lit_box, [x, 0.0, 0.0]).unwrap();
        let steps = watch.step(&mut world, &mut mock, false);
        assert_eq!(redrawn(&steps), [0, 1, 2], "{x}");
        settle(&mut world, &mut mock, &mut watch);
    }
}

#[test]
fn a_hidden_caster_that_changes_cells_draws_no_layer_again() {
    let (mut world, mut mock, mut watch) = settled();
    let lit_box = world.objects[0];
    let hide = [Command::set_visible(lit_box, false)];
    world.scene.apply_commands(&hide, world.frame).unwrap();
    watch.step(&mut world, &mut mock, false);
    settle(&mut world, &mut mock, &mut watch);
    for far in FAR_PLACES {
        world.scene.set_position(lit_box, far).unwrap();
        assert_eq!(watch.step(&mut world, &mut mock, false), kept(1), "{far:?}");
    }
}

#[test]
fn a_caster_that_leaves_its_cell_as_it_hides_or_shows_takes_its_shadow_along() {
    let (mut world, mut mock, mut watch) = settled();
    let lit_box = world.objects[0];
    let mut go = |to: [f32; 3], shown: bool| {
        world.scene.set_position(lit_box, to).unwrap();
        let show = [Command::set_visible(lit_box, shown)];
        world.scene.apply_commands(&show, world.frame).unwrap();
        let steps = watch.step(&mut world, &mut mock, false);
        settle(&mut world, &mut mock, &mut watch);
        redrawn(&steps)
    };
    for far in FAR_PLACES {
        assert_eq!(go(far, false), [0, 1, 2], "it hides on its way to {far:?}");
        assert_eq!(go([0.0; 3], true), [0, 1, 2], "it shows back from {far:?}");
        assert_eq!(go([0.0; 3], false), [0, 1, 2]);
        let none: [u32; 0] = [];
        assert_eq!(go(far, true), none, "it shows out at {far:?}");
        assert_eq!(go([0.0; 3], true), [0, 1, 2]);
    }
}

/// The frames of a flight toward the light after `change`, where every box holds the view, up to the
/// one in which the last cascade draws its still casters again. The flight starts from where the
/// layers drew. `rebuilt` tells that the change made a new structure.
fn flight(
    world: &mut World,
    mock: &mut MockBackend,
    watch: &mut Watch,
    change: &dyn Fn(&mut World),
    rebuilt: bool,
) -> i32 {
    let from = [0.0, 2.0, 20.0];
    world.aim(from, 0.0, 0.0);
    watch.step(world, mock, false);
    settle(world, mock, watch);
    change(world);
    for frame in 0..60 {
        let way = frame as f32 * 0.05;
        world.aim(
            [from[0] + way, from[1] + 2.0 * way, from[2] + way],
            0.0,
            0.0,
        );
        let steps = watch.step(world, mock, rebuilt && frame == 0);
        if frame > 0 && redrawn(&steps).contains(&2) {
            return frame;
        }
    }
    panic!("the last layer never drew again");
}

/// The frames that [`flight`] takes where the last cascade, or a caster's shorter range, ends
/// `reach` meters out: until the camera went a twenty-fifth of that.
fn after(reach: f32) -> i32 {
    let step = 0.05 * 6.0_f32.sqrt();
    (reach / 25.0 / step) as i32 + 1
}

/// Turns the kept maps, or what they need, on or off.
type Turn<'a> = &'a dyn Fn(&mut World, bool);

#[test]
fn a_range_that_changes_while_nothing_is_kept_counts_once_the_layers_are_back() {
    let keep = |world: &mut World, on: bool| {
        world
            .renderer
            .settings_mut()
            .set_shadow_quality(quality(on));
    };
    let shine = |world: &mut World, on: bool| {
        let sun = on.then_some(SUN);
        world.renderer.settings_mut().set_sun_shadow(sun);
    };
    let ways: [(&str, Turn); 2] = [("the setting", &keep), ("the sun", &shine)];
    for (name, turn) in ways {
        let (mut world, mut mock, mut watch) = settled();
        let lit_box = world.objects[0];
        // The last cascade ends 60 m out.
        for (range, reach) in [(f32::INFINITY, 60.0), (40.0, 40.0), (f32::INFINITY, 60.0)] {
            turn(&mut world, false);
            watch.step(&mut world, &mut mock, false);
            let range = [Command::set_draw_range(lit_box, 0.0, range)];
            world.scene.apply_commands(&range, world.frame).unwrap();
            watch.step(&mut world, &mut mock, true);
            turn(&mut world, true);
            watch.step(&mut world, &mut mock, false);
            let frames = flight(&mut world, &mut mock, &mut watch, &|_| {}, false);
            assert_eq!(frames, after(reach), "{name} went off, reach {reach}");
        }
    }
}

#[test]
fn a_short_range_of_a_still_caster_draws_the_far_layers_after_a_shorter_way() {
    let mut world = shadowed(World::new(), true);
    let lit_box = world.objects[0];
    let slot = lit_box.slot() as usize;
    let (mesh, material) = (world.scene.meshes()[slot], world.scene.materials()[slot]);
    let batch = world.batches.create(8, false, false, mesh, material, 0.9);
    let batch = batch.unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(8).unwrap();
    rows.set_shadows(flags::CAST_SHADOWS);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(&mut world, &mut mock, true);
    let mut frames = |world: &mut World, change: &dyn Fn(&mut World), rebuilt: bool| {
        flight(world, &mut mock, &mut watch, change, rebuilt)
    };
    assert_eq!(frames(&mut world, &|_| {}, false), after(60.0));
    let object = |world: &mut World, end: f32| {
        let range = [Command::set_draw_range(lit_box, 0.0, end)];
        world.scene.apply_commands(&range, world.frame).unwrap();
    };
    assert_eq!(frames(&mut world, &|w| object(w, 40.0), true), after(40.0));
    let whole = f32::INFINITY;
    assert_eq!(frames(&mut world, &|w| object(w, whole), true), after(60.0));
    let every = |world: &mut World, end: f32| {
        let rows = world.batches.get_mut(batch).unwrap();
        rows.set_draw_range(0.0, end);
    };
    assert_eq!(frames(&mut world, &|w| every(w, 40.0), true), after(40.0));
    // A row that the page marks takes a range of its own without a new structure.
    let ranges = |world: &mut World| {
        every(world, whole);
        let rows = world.batches.get_mut(batch).unwrap();
        rows.try_row_ranges_mut().unwrap();
    };
    assert_eq!(frames(&mut world, &ranges, true), after(60.0));
    let row = |world: &mut World| {
        let rows = world.batches.get_mut(batch).unwrap();
        rows.try_row_ranges_mut().unwrap()[3 * 2 + 1] = 40.0;
        rows.mark_dirty(3, 1).unwrap();
    };
    assert_eq!(frames(&mut world, &row, false), after(40.0));
}

#[test]
fn a_row_of_a_still_batch_that_leaves_its_cell_takes_its_shadow_along() {
    let mut world = shadowed(World::new(), true);
    let slot = world.objects[0].slot() as usize;
    let (mesh, material) = (world.scene.meshes()[slot], world.scene.materials()[slot]);
    let batch = world.batches.create(8, false, false, mesh, material, 0.9);
    let batch = batch.unwrap();
    let rows = world.batches.get_mut(batch).unwrap();
    rows.set_active_count(8).unwrap();
    rows.set_shadows(flags::CAST_SHADOWS);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(&mut world, &mut mock, true);
    settle(&mut world, &mut mock, &mut watch);
    let mut place = |at: [f32; 3]| {
        let rows = world.batches.get_mut(batch).unwrap();
        rows.positions_mut()[3 * 3..][..3].copy_from_slice(&at);
        rows.mark_dirty(3, 1).unwrap();
        let steps = watch.step(&mut world, &mut mock, false);
        assert_eq!(redrawn(&steps), [0, 1, 2], "{at:?}");
        settle(&mut world, &mut mock, &mut watch);
    };
    for far in FAR_PLACES {
        place(far);
        place([0.0; 3]);
    }
}

/// What gives a mesh or one of its levels a shadow that changes while its object stands still.
#[derive(Clone, Copy, Debug)]
enum Moves {
    BaseVertices,
    LevelVertices,
    BaseMaterial,
    LevelMaterial,
}

#[test]
fn an_object_moves_with_all_its_levels_when_one_of_them_changes_its_shadow() {
    use Moves::{BaseMaterial, BaseVertices, LevelMaterial, LevelVertices};
    for moves in [BaseVertices, LevelVertices, BaseMaterial, LevelMaterial] {
        // An object with bounds of its own draws from buckets of its own.
        for own_bounds in [false, true] {
            let mut world = shadowed(World::new(), true);
            let lit_box = world.objects[0];
            let base = world.scene.meshes()[lit_box.slot() as usize];
            let settings = world.renderer.settings_mut();
            let coarse = settings.meshes_mut().add(&base_box()).unwrap() + 1;
            let levels = |world: &mut World, material: u32| {
                let settings = world.renderer.settings_mut();
                settings
                    .set_mesh_levels(base, &[coarse], &[0.5], &[Switch::Error], &[material], 0)
                    .unwrap();
            };
            levels(&mut world, 0);
            let bounds = if own_bounds { flags::CUSTOM_BOUNDS } else { 0 };
            let own = [Command::set_flags(lit_box, flags::CUSTOM_BOUNDS, bounds)];
            world.scene.apply_commands(&own, world.frame).unwrap();
            let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
            let still = |steps: &[Step]| {
                let draws = |step: &Step| match step {
                    Step::Still { cascade: 2, draws } => *draws,
                    _ => 0,
                };
                steps.iter().map(draws).sum::<usize>()
            };
            assert_eq!(still(&watch.step(&mut world, &mut mock, true)), 2);
            let own = world.scene.materials()[lit_box.slot() as usize];
            let write = |world: &mut World, mesh: u32| {
                let meshes = world.renderer.settings_mut().meshes_mut();
                meshes
                    .update_vertices(mesh - 1, 0, 3, 0, 1, &[0; 12])
                    .unwrap();
            };
            match moves {
                BaseVertices => write(&mut world, base),
                LevelVertices => write(&mut world, coarse),
                BaseMaterial => {
                    let sways = custom(&mut world, false, feature::MOVING_VERTICES) + 1;
                    levels(&mut world, own);
                    let paint = [Command::set_material(lit_box, sways)];
                    world.scene.apply_commands(&paint, world.frame).unwrap();
                }
                LevelMaterial => {
                    let sways = custom(&mut world, false, feature::MOVING_VERTICES) + 1;
                    levels(&mut world, sways);
                }
            }
            watch.step(&mut world, &mut mock, true);
            // Every layer draws again after the setting was off, now without the object's levels.
            for keep_still in [false, true] {
                let settings = world.renderer.settings_mut();
                settings.set_shadow_quality(quality(keep_still));
                let steps = watch.step(&mut world, &mut mock, false);
                assert_eq!(redrawn(&steps).len(), if keep_still { 3 } else { 0 });
                assert_eq!(still(&steps), 0, "{moves:?} {own_bounds}: {steps:?}");
            }
        }
    }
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

/// A still batch of `rows` rows of the lit box's mesh about the box, with the material `id`.
fn still_batch(world: &mut World, rows: u32, id: u32) -> Handle {
    let mesh = world.scene.meshes()[world.objects[0].slot() as usize];
    let batch = world.batches.create(rows, false, false, mesh, id + 1, 0.9);
    let batch = batch.unwrap();
    let held = world.batches.get_mut(batch).unwrap();
    held.set_active_count(rows).unwrap();
    held.set_shadows(flags::CAST_SHADOWS);
    batch
}

/// The backend and the watch of `world` after its first frames, once every cascade copies.
fn started(world: &mut World) -> (MockBackend, Watch) {
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    watch.step(world, &mut mock, true);
    for _ in 0..13 {
        watch.step(world, &mut mock, false);
    }
    assert_eq!(redrawn(&watch.step(world, &mut mock, false)), []);
    (mock, watch)
}

#[test]
fn a_value_of_a_still_batch_draws_its_casters_again_however_many_rows_it_has() {
    // A frame tests up to 4,096 rows one by one.
    for rows in [8, 5000] {
        let mut world = shadowed(World::new(), true);
        let id = still_custom(&mut world, false);
        still_batch(&mut world, rows, id);
        let (mut mock, mut watch) = started(&mut world);
        let materials = world.renderer.settings_mut().materials_mut();
        materials.set_values(id, 2, &[0.5]).unwrap();
        let steps = watch.step(&mut world, &mut mock, false);
        assert_eq!(redrawn(&steps), [0, 1, 2], "{rows} rows");
        assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), []);
    }
}

#[test]
fn a_new_displacement_scale_draws_the_still_casters_again_once() {
    let mut world = shadowed(World::new(), true);
    let id = world.add_displaced(64, 0) - 1;
    let paint = [Command::set_material(world.objects[0], id + 1)];
    world.scene.apply_commands(&paint, world.frame).unwrap();
    let mesh = *world
        .scene
        .meshes()
        .iter()
        .rfind(|&&mesh| mesh != 0)
        .unwrap();
    let shape = [Command::set_mesh(world.objects[0], mesh)];
    world.scene.apply_commands(&shape, world.frame).unwrap();
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    world.arrive(&mut mock, 1, 64);
    watch.step(&mut world, &mut mock, true);
    for _ in 0..13 {
        watch.step(&mut world, &mut mock, false);
    }
    for (scale, drawn) in [(0.7, vec![0, 1, 2]), (0.7, vec![])] {
        let materials = world.renderer.settings_mut().materials_mut();
        materials.set_displacement(id, scale, 0.0).unwrap();
        let steps = watch.step(&mut world, &mut mock, false);
        assert_eq!(redrawn(&steps), drawn, "{scale}");
    }
}

#[test]
fn a_still_row_that_jumps_by_whole_cells_takes_its_shadow_along() {
    let mut world = shadowed(World::new(), true);
    let id = still_custom(&mut world, false);
    let batch = still_batch(&mut world, 8, id);
    let (mut mock, mut watch) = started(&mut world);
    // Its place in the cell stays the same, there and back.
    for way in [CELL_SIZE, -CELL_SIZE] {
        let rows = world.batches.get_mut(batch).unwrap();
        rows.positions_mut()[3 * 3] += way;
        rows.mark_dirty(3, 1).unwrap();
        let steps = watch.step(&mut world, &mut mock, false);
        assert_eq!(redrawn(&steps), [0, 1, 2], "{way} m");
        for _ in 0..4 {
            assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), []);
        }
    }
}

#[test]
fn a_frame_that_draws_nothing_or_a_lost_gpu_leaves_no_kept_layer() {
    let mut world = shadowed(World::new(), true);
    let (mut mock, mut watch) = started(&mut world);
    world.draws = false;
    watch.step(&mut world, &mut mock, false);
    world.draws = true;
    let all = [0, 1, 2];
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), all);
    world.renderer.reset_gpu();
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), all);
    // The sun casts nothing for a frame.
    let settings = world.renderer.settings_mut();
    settings.set_sun_shadow(None);
    watch.step(&mut world, &mut mock, false);
    world.renderer.settings_mut().set_sun_shadow(Some(SUN));
    assert_eq!(redrawn(&watch.step(&mut world, &mut mock, false)), all);
}

/// The draws into the still map and the moving casters' draws of a frame in which the lit box has a
/// far level with the material that `of` makes.
fn draws_with_a_level(of: impl Fn(&mut MaterialTable) -> u32) -> (usize, usize) {
    let mut world = shadowed(World::new(), true);
    let base = world.scene.meshes()[world.objects[0].slot() as usize];
    let settings = world.renderer.settings_mut();
    let level = of(settings.materials_mut()) + 1;
    let coarse = settings.meshes_mut().add(&base_box()).unwrap() + 1;
    settings
        .set_mesh_levels(base, &[coarse], &[0.5], &[Switch::Error], &[level], 0)
        .unwrap();
    let (mut mock, mut watch) = (MockBackend::default(), Watch::default());
    let steps = watch.step(&mut world, &mut mock, true);
    let of = |step: &Step| match *step {
        Step::Still { cascade: 2, draws } => (draws, 0),
        Step::Live {
            cascade: 2, draws, ..
        } => (0, draws),
        _ => (0, 0),
    };
    let draws = steps.iter().map(of);
    draws.fold((0, 0), |(a, b), (c, d)| (a + c, b + d))
}

#[test]
fn a_far_level_that_sways_draws_every_level_among_the_moving_casters() {
    let lit = |features| {
        move |materials: &mut MaterialTable| {
            let shading = Shading::Custom(CustomShading {
                template: template::CUSTOM_FIRST,
                attributes: 0,
                base_color: true,
                textures: 0,
                transmission: false,
                row_values: false,
                caster: true,
                object_ids: false,
                shapes_depth: false,
                unlit: false,
                reads_clock: true,
            });
            materials.create(shading, features, [1.0; 4]).unwrap()
        }
    };
    let still = draws_with_a_level(lit(feature::MOVING_VERTICES | feature::STILL_CASTER));
    let sways = draws_with_a_level(lit(feature::MOVING_VERTICES));
    // The mesh's two levels leave the still map together, or the box would lose its shadow where it
    // changes from one to the other.
    assert_eq!(sways, (still.0 - 2, still.1 + 2));
}

/// The cascades that draw in each of eight frames, with the bucket draws of each, where the memory
/// limit leaves no room for a kept layer. `rests` lets the view settle.
fn refused(
    keep_still: bool,
    follow_movers: bool,
    speed: f32,
    rests: bool,
) -> Vec<Vec<(u32, usize)>> {
    let renderer = GpuDrivenRenderer::new(RendererConfig::default());
    let mut world = shadowed(World::build_still(renderer), keep_still);
    let limited = ShadowQuality {
        far_interval: 2,
        follow_movers,
        still_limit: 1,
        ..quality(keep_still)
    };
    let settings = world.renderer.settings_mut();
    settings.set_shadow_quality(limited);
    settings.set_still_enabled(rests);
    let (mut mock, mut watch) = (MockBackend::default(), Watch::keeping(0));
    let frames = (1..=8).map(|frame| {
        if speed > 0.0 {
            world.aim([0.0, 2.0, 20.0 - speed * frame as f32], 0.0, 0.0);
        }
        let steps = watch.step(&mut world, &mut mock, frame == 1);
        let live = |step: &Step| match *step {
            Step::Live { cascade, draws, .. } => Some((cascade, draws)),
            _ => None,
        };
        steps.iter().filter_map(live).collect()
    });
    frames.collect()
}

/// A setting that the memory limit refuses costs what the setting off costs: the far cascades keep
/// to their turns in flight, in a held view, and in one at rest that nothing sways in.
#[test]
fn a_refused_still_map_leaves_the_far_cascades_to_their_turns() {
    for follow in [true, false] {
        for (speed, rests) in [(0.0, false), (0.0, true), (0.01, false), (0.1, false)] {
            let frames = refused(true, follow, speed, rests);
            let case = format!("follow {follow}, {speed} m a frame, rests {rests}: {frames:?}");
            println!("{case}");
            assert_eq!(frames, refused(false, follow, speed, rests), "{case}");
            for far in [1, 2] {
                let drawn = |frame: &&Vec<(u32, usize)>| frame.iter().any(|&(k, _)| k == far);
                assert_eq!(frames[2..].iter().filter(drawn).count(), 3, "{case}");
            }
        }
    }
}
