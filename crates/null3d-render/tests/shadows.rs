//! The main directional light's shadows on the WebGPU frame builder, checked through the mock
//! backend, which rejects what a real GPU would, and by decoding the lists it records: the shadow
//! map and its layers, each cascade's culling and depth pass, the casters' layout, and the
//! pipelines of the objects that receive shadows.

mod common;

use std::collections::{HashMap, HashSet};

use common::{World, base_box, count, grid, map_desc};
use null3d_core::handle::Handle;
use null3d_core::layers::DEFAULT_LAYERS;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_core::world::SphereArrays;
use null3d_gpu::drawlist::{
    NO_TARGET, Op, format, layout, permutation, resource_kind, state_flags, template,
    texture_usage, view,
};
use null3d_gpu::mock::MockBackend;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::frame::FrameBuilder;
use null3d_render::gpu_driven::test_ids::MATRICES;
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::materials::{CustomShading, MapSlot, Shading, SwaySpeed, feature, param};
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::pipelines::{DepthBias, DrawKey};
use null3d_render::shadows::ShadowQuality;
use null3d_render::ssr::Ssr;
use null3d_render::view::ViewId;

/// The camera's dispatches in a frame: its culling, its order pass, and the two passes that place
/// the copies of the scene's large bucket through its table.
const CAMERA_DISPATCHES: usize = 4;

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

/// The common world with the sun casting `shadow`. The lit box and the lit ball cast shadows and
/// receive them, and the unlit box receives them. The batch does neither.
fn shadowed(shadow: SunShadow) -> World {
    let mut world = World::drawing_all();
    let [lit_box, unlit_box, ball, _] = world.objects[..] else {
        panic!("four objects")
    };
    let both = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    let receives = flags::RECEIVE_SHADOWS;
    let commands = [
        Command::set_flags(lit_box, both, both),
        Command::set_flags(ball, both, both),
        Command::set_flags(unlit_box, receives, receives),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.renderer.settings_mut().set_sun_shadow(Some(shadow));
    world
}

/// A card's custom material: the standard template with the caster builds that its coverage
/// function needs, and no vertex attributes beyond the mesh's own.
fn card_shading() -> Shading {
    Shading::Custom(CustomShading {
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
    })
}

/// The operands of each command of `op`.
fn operands(commands: &[(Op, Vec<u32>)], op: Op) -> Vec<Vec<u32>> {
    commands
        .iter()
        .filter(|(o, _)| *o == op)
        .map(|(_, operands)| operands.clone())
        .collect()
}

/// The shadow maps a list makes: depth textures bound as arrays.
fn shadow_maps(commands: &[(Op, Vec<u32>)]) -> Vec<Vec<u32>> {
    operands(commands, Op::CreateTexture)
        .into_iter()
        .filter(|o| format::is_depth(o[4]) && o[8] == view::D2_ARRAY)
        .collect()
}

/// Each bundle's formats and draw count, by bundle id.
fn bundles(commands: &[(Op, Vec<u32>)]) -> HashMap<u32, ([u32; 3], usize)> {
    let mut bundles = HashMap::new();
    let mut recording = None;
    for (op, o) in commands {
        match op {
            Op::BeginBundle => {
                recording = Some(o[0]);
                bundles.insert(o[0], ([o[1], o[2], o[3]], 0));
            }
            Op::EndBundle => recording = None,
            Op::DrawIndexedIndirect => {
                bundles.get_mut(&recording.unwrap()).unwrap().1 += 1;
            }
            _ => {}
        }
    }
    bundles
}

/// The resources that a bind group created with `layout` binds, by binding.
fn bind_groups(commands: &[(Op, Vec<u32>)], layout: u32) -> Vec<HashMap<u32, (u32, u32)>> {
    operands(commands, Op::CreateBindGroup)
        .into_iter()
        .filter(|o| o[1] == layout)
        .map(|o| {
            o[3..]
                .chunks(5)
                .map(|entry| (entry[0], (entry[1], entry[2])))
                .collect()
        })
        .collect()
}

#[test]
fn each_cascade_culls_the_casters_and_draws_their_depth_into_its_layer() {
    let mut world = shadowed(SUN);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();

    // The shadow map has a layer per cascade, bound as an array, and a view of each layer.
    // The first frame also makes the shadow atlas of point and spot lights: one texel of one
    // layer while none casts shadows.
    let [map, atlas] = &shadow_maps(&commands)[..] else {
        panic!("one shadow map and one shadow atlas")
    };
    assert_eq!(atlas[1..4], [1, 1, 1]);
    assert_eq!(map[1..4], [1024, 1024, 3]);
    assert_eq!(
        [map[4], atlas[4]],
        [format::DEPTH16_UNORM, format::DEPTH32_FLOAT]
    );
    let usage = texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING;
    assert_eq!(map[5], usage);
    let views = operands(&commands, Op::CreateTextureView);
    assert_eq!(views.len(), 3);
    for (layer, view) in views.iter().enumerate() {
        assert_eq!(view[1..], [map[0], 0, layer as u32]);
    }

    // The camera's dispatches, and one culling dispatch per cascade. Each cascade then draws into
    // the view of its layer, with no color, before the camera's pass samples the map.
    assert_eq!(count(&commands, Op::Dispatch), CAMERA_DISPATCHES + 3);
    let passes = operands(&commands, Op::BeginRenderPass);
    let depth_only: Vec<u32> = passes
        .iter()
        .filter(|p| p[0] == NO_TARGET)
        .map(|p| p[2])
        .collect();
    let view_ids: Vec<u32> = views.iter().map(|v| v[0]).collect();
    assert_eq!(depth_only, view_ids);
    assert_ne!(
        passes.last().unwrap()[0],
        NO_TARGET,
        "the camera's pass is last"
    );

    // The camera's frame group binds the shadow map, its comparison sampler and the cascades. The
    // cascades' groups have the depth-only layout, which leaves the map out.
    let [frame] = &bind_groups(&commands, layout::FRAME)[..] else {
        panic!("one camera view")
    };
    assert_eq!(frame[&4], (resource_kind::TEXTURE, map[0]));
    assert_eq!(frame[&5].0, resource_kind::SAMPLER);
    assert_eq!(frame[&6].0, resource_kind::BUFFER);
    let depth_groups = bind_groups(&commands, layout::DEPTH);
    assert_eq!(depth_groups.len(), 3);
    // They bind the frame uniform and the material table, and for the vertex shaders of custom
    // materials' casters the custom values, the row values and the table of object ranges, but
    // never the shadow map.
    for group in &depth_groups {
        assert!(group.values().all(|&(_, id)| id != map[0]));
        let kinds: Vec<u32> = group.values().map(|&(kind, _)| kind).collect();
        let buffers = kinds
            .iter()
            .filter(|&&k| k == resource_kind::BUFFER)
            .count();
        assert_eq!((buffers, kinds.len()), (3, 5));
    }

    // Casters draw their back faces into depth alone. Lit receivers read the shadow maps; the
    // batch, which does not receive, and the unlit box, which reflects no light, do not.
    let pipelines = operands(&commands, Op::CreateRenderPipeline);
    let depth: Vec<_> = pipelines
        .iter()
        .filter(|p| p[1] == template::SHADOW_DEPTH)
        .collect();
    assert_eq!(
        depth.len(),
        1,
        "both casters' meshes have one vertex format"
    );
    let [
        _,
        _,
        bits,
        color,
        depth_format,
        samples,
        state,
        _,
        bias,
        slope,
    ] = depth[0][..]
    else {
        panic!("ten operands")
    };
    // No depth bias: the receivers' biases keep the casters off their own shadows. The casters'
    // back faces move toward the light, so the ground at a box's foot stays in its shadow.
    assert_eq!(
        [bits, color, depth_format, samples, state, bias, slope],
        [
            permutation::CASTER_OFFSET,
            format::NONE,
            format::DEPTH16_UNORM,
            1,
            state_flags::CULL_FRONT,
            0,
            0
        ]
    );
    let receiving = |p: &Vec<u32>| p[2] & permutation::RECEIVE_SHADOWS != 0;
    let lit: Vec<_> = pipelines
        .iter()
        .filter(|p| p[1] == template::INSTANCED_LIT)
        .collect();
    assert_eq!(lit.iter().filter(|p| receiving(p)).count(), 1);
    assert_eq!(lit.len(), 2, "the batch draws without shadows");
    assert!(
        !pipelines
            .iter()
            .filter(|p| p[1] == template::INSTANCED_UNLIT)
            .any(receiving)
    );

    // Each cascade's bundle draws the casters by mesh: the box and the ball.
    let bundles = bundles(&commands);
    let cascades: Vec<_> = bundles
        .values()
        .filter(|(formats, _)| formats[0] == format::NONE)
        .collect();
    assert_eq!(cascades.len(), 3);
    for (formats, draws) in cascades {
        assert_eq!(*formats, [format::NONE, format::DEPTH16_UNORM, 1]);
        assert_eq!(*draws, 2);
    }
}

#[test]
fn each_cascade_culls_its_casters_against_its_own_box() {
    let mut world = shadowed(SUN);
    world.record(true);
    let camera = *world.renderer.view_frame(ViewId::CAMERA).unwrap();
    // A cascade's culling reads its matrix's box: its four sides and its far face, however far
    // toward the light a caster stands. The reference reads the box from the matrix's rows.
    for cascade in 0..3 {
        let frame = world.renderer.view_frame(ViewId::cascade(cascade)).unwrap();
        assert_eq!(
            frame.camera, camera.camera,
            "cascades cull around the camera"
        );
        assert_eq!(frame.layers, SUN.layers);
        let m = frame.uniform.view_proj;
        let row = |r: usize| [m[r], m[4 + r], m[8 + r], m[12 + r]];
        let reference = |p: [f32; 3], radius: f32| {
            let reach = |r: usize| {
                let [x, y, z, w] = row(r);
                let scale = (x * x + y * y + z * z).sqrt();
                (x * p[0] + y * p[1] + z * p[2] + w, radius * scale)
            };
            let ((x, rx), (y, ry), (depth, rz)) = (reach(0), reach(1), reach(2));
            x.abs() <= 1.0 + rx && y.abs() <= 1.0 + ry && depth >= -rz
        };
        for x in (-40..=40).step_by(8) {
            for y in (-40..=200).step_by(12) {
                for z in (-60..=20).step_by(8) {
                    let p = [x as f32, y as f32, z as f32];
                    for radius in [0.5, 3.0] {
                        assert_eq!(
                            frame.frustum.contains_sphere(p[0], p[1], p[2], radius),
                            reference(p, radius),
                            "cascade {cascade}, sphere at {p:?} of radius {radius}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn turning_shadows_off_rebuilds_the_tables_and_leaves_a_map_of_one_texel() {
    let mut world = shadowed(SUN);
    let mut mock = MockBackend::default();
    world.record(true);
    mock.replay(world.renderer.list(1).words()).unwrap();

    world.frame = 2;
    world.renderer.settings_mut().set_sun_shadow(None);
    assert!(world.record(false), "the receivers' pipelines change");
    mock.replay(world.renderer.list(2).words()).unwrap();
    let commands = world.commands();
    let [map] = &shadow_maps(&commands)[..] else {
        panic!("the map is made again")
    };
    assert_eq!(map[1..4], [1, 1, 1]);
    assert_eq!(map[5], texture_usage::TEXTURE_BINDING);
    assert_eq!(
        count(&commands, Op::DestroyTexture),
        3,
        "the views of its layers go"
    );
    assert_eq!(bind_groups(&commands, layout::FRAME).len(), 1);
    // The camera's dispatches alone.
    assert_eq!(count(&commands, Op::Dispatch), CAMERA_DISPATCHES);
    let passes = operands(&commands, Op::BeginRenderPass);
    assert!(passes.iter().all(|p| p[0] != NO_TARGET));
    let pipelines = operands(&commands, Op::CreateRenderPipeline);
    assert!(
        pipelines
            .iter()
            .all(|p| p[2] & permutation::RECEIVE_SHADOWS == 0)
    );

    // Shadows again, with two cascades and a smaller map: the map is made again, with a view of
    // each of its two layers.
    world.frame = 3;
    let fewer = SunShadow {
        cascades: 2,
        map_size: 512,
        ..SUN
    };
    world.renderer.settings_mut().set_sun_shadow(Some(fewer));
    assert!(world.record(false));
    mock.replay(world.renderer.list(3).words()).unwrap();
    let commands = world.commands();
    assert_eq!(shadow_maps(&commands)[0][1..4], [512, 512, 2]);
    assert_eq!(operands(&commands, Op::CreateTextureView).len(), 2);
    // The camera's dispatches, and the culling of each cascade.
    assert_eq!(count(&commands, Op::Dispatch), CAMERA_DISPATCHES + 2);

    // A still frame makes nothing again, and draws both cascades.
    world.frame = 4;
    assert!(!world.record(false));
    mock.replay(world.renderer.list(4).words()).unwrap();
    let commands = world.commands();
    assert!(shadow_maps(&commands).is_empty());
    assert_eq!(count(&commands, Op::CreateBindGroup), 0);
    assert_eq!(count(&commands, Op::Dispatch), CAMERA_DISPATCHES + 2);
    assert_eq!(count(&commands, Op::ExecuteBundles), 3);
}

#[test]
fn a_caster_that_stops_casting_leaves_the_cascades() {
    let mut world = shadowed(SUN);
    world.record(true);
    world.frame = 2;
    let ball = world.objects[2];
    world
        .scene
        .apply_commands(
            &[Command::set_flags(ball, flags::CAST_SHADOWS, 0)],
            world.frame,
        )
        .unwrap();
    assert!(world.scene.take_structure_changed());
    assert!(world.record(true));
    let bundles = bundles(&world.commands());
    let cascades: Vec<_> = bundles
        .values()
        .filter(|(formats, _)| formats[0] == format::NONE)
        .collect();
    assert_eq!(cascades.len(), 3);
    assert!(
        cascades.iter().all(|(_, draws)| *draws == 1),
        "the box alone"
    );
}

/// Every object casts, and every fourth one has a blended lit material: the transparent pass draws
/// it, and the cascades cull it as any caster.
#[test]
fn each_cascade_culls_the_casters_of_the_cells_it_can_see() {
    const OBJECTS: u32 = 400;
    let renderer = GpuDrivenRenderer::new(RendererConfig::default());
    let mut world = World::build_sized(renderer, OBJECTS + 16);
    world.spread(OBJECTS, 2000, 7);
    let glass = world
        .renderer
        .settings_mut()
        .materials_mut()
        .create(Shading::Lit, feature::BLEND, [1.0, 1.0, 1.0, 0.5])
        .unwrap()
        + 1;
    let casts = flags::CAST_SHADOWS;
    let mut commands: Vec<_> = world
        .objects
        .iter()
        .map(|&object| Command::set_flags(object, casts, casts))
        .collect();
    commands.extend(
        world
            .objects
            .iter()
            .step_by(4)
            .map(|&o| Command::set_material(o, glass)),
    );
    world.scene.apply_commands(&commands, world.frame).unwrap();
    let shadow = SunShadow {
        distance: 400.0,
        ..SUN
    };
    world.renderer.settings_mut().set_sun_shadow(Some(shadow));
    world.record(true);
    let sources = world.scene.capacity() + 1 + common::BATCH_ROWS + 2000;
    for k in 0..6 {
        let k = k as f32;
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        let at = [
            (k * 731.0) % 4000.0 - 2000.0,
            10.0,
            (k * 1173.0) % 4000.0 - 2000.0,
        ];
        world.aim(at, k * 0.9, -0.2);
        world.record(false);
        let parity = world.scene.parity();
        let spheres = world.scene.world(parity).spheres();
        let table = world.scene.cell_table();
        for cascade in 0..SUN.cascades as usize {
            let view = ViewId::cascade(cascade);
            let tested: HashSet<u32> = world.renderer.culled_sources(view).into_iter().collect();
            assert!(
                (tested.len() as u32) < sources,
                "pose {k}, cascade {cascade}: every source tested"
            );
            // Every caster whose sphere is in the cascade's box, moved into its cell, is tested.
            let frame = *world.renderer.view_frame(view).unwrap();
            let in_box = |spheres: SphereArrays<'_>, slot: usize, cell: u32| {
                let offset = frame.camera.offset_to(table.coords(cell));
                let [x, y, z, r] =
                    [spheres.xs, spheres.ys, spheres.zs, spheres.radii].map(|v| v[slot]);
                frame.frustum.moved_by(offset).contains_sphere(x, y, z, r)
            };
            for &object in &world.objects {
                let slot = world.scene.resolve(object).unwrap() as usize;
                if in_box(spheres, slot, world.scene.cells()[slot]) {
                    assert!(
                        tested.contains(&(slot as u32)),
                        "pose {k}, cascade {cascade}: caster {slot}"
                    );
                }
            }
        }
    }
}

#[test]
fn a_double_sided_caster_draws_both_faces_in_place_and_no_material_draws_its_depth_bias() {
    let mut world = shadowed(SUN);
    let table = world.renderer.settings_mut().materials_mut();
    let material = table
        .create(Shading::Lit, feature::DOUBLE_SIDED, [1.0; 4])
        .unwrap();
    table
        .set_depth_bias(material, DepthBias::from_polygon_offset(1.0, 1.0))
        .unwrap();
    let ball = world.objects[2];
    world
        .scene
        .apply_commands(&[Command::set_material(ball, material + 1)], world.frame)
        .unwrap();
    world.record(true);
    // Operand 2 is the permutation, 6 the state and 8 and 9 the depth bias. A double-sided caster
    // holds its own lit side, so it keeps its depth; the others move toward the light.
    let mut casters: Vec<[u32; 4]> = operands(&world.commands(), Op::CreateRenderPipeline)
        .iter()
        .filter(|p| p[1] == template::SHADOW_DEPTH)
        .map(|p| [p[6], p[2], p[8], p[9]])
        .collect();
    casters.sort_unstable();
    assert_eq!(
        casters,
        [
            [state_flags::CULL_NONE, 0, 0, 0],
            [state_flags::CULL_FRONT, permutation::CASTER_OFFSET, 0, 0]
        ]
    );
}

#[test]
fn masked_casters_cut_their_holes_and_custom_ones_cast_their_whole_shape() {
    let mut world = shadowed(SUN);
    let table = world.renderer.settings_mut().materials_mut();
    let mask = feature::ALPHA_MASK | feature::ALPHA_TO_COVERAGE;
    let masked = table.create(Shading::Lit, mask, [1.0; 4]).unwrap();
    let hashed = feature::ALPHA_MASK | feature::ALPHA_HASH | feature::DOUBLE_SIDED;
    let hashed = table.create(Shading::Unlit, hashed, [1.0; 4]).unwrap();
    let [lit_box, unlit_box, ball, _] = world.objects[..] else {
        panic!("four objects")
    };
    let cast = flags::CAST_SHADOWS;
    let commands = [
        Command::set_material(lit_box, masked + 1),
        Command::set_material(ball, hashed + 1),
        Command::set_flags(unlit_box, cast, cast),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    // The cutout template tests each masked material's alpha as its shading does, at its cutoff or
    // by the hash; the unlit box keeps the plain depth template.
    let mut casters: Vec<[u32; 3]> = operands(&world.commands(), Op::CreateRenderPipeline)
        .iter()
        .filter(|p| p[1] == template::SHADOW_DEPTH || p[1] == template::SHADOW_CUTOUT)
        .map(|p| [p[1], p[2], p[6]])
        .collect();
    casters.sort_unstable();
    casters.dedup();
    let offset = permutation::CASTER_OFFSET;
    let cut = permutation::ALPHA_MASK;
    let (back, both) = (state_flags::CULL_FRONT, state_flags::CULL_NONE);
    assert_eq!(
        casters,
        [
            [template::SHADOW_DEPTH, offset, back],
            [template::SHADOW_CUTOUT, cut | offset, back],
            [template::SHADOW_CUTOUT, cut | permutation::ALPHA_HASH, both],
        ]
    );
    // A custom material's alpha comes from its own WGSL, so it casts its mesh's whole shape.
    let custom = DrawKey {
        template: template::CUSTOM_FIRST,
        permutation: permutation::ALPHA_MASK,
        vertex_format: 0,
        state: 0,
        bias: DepthBias::NONE,
    };
    let (key, group) = world.renderer.settings().caster_of(custom, masked + 1);
    assert_eq!(
        (key.template, key.permutation, group),
        (template::SHADOW_DEPTH, offset, 0)
    );
}

/// A material that casts both its faces draws them into the shadow maps moved away from the light,
/// whichever faces the camera sees, and its view keeps its own faces and bias.
#[test]
fn a_material_that_casts_both_faces_moves_them_away_from_the_light() {
    let mut world = World::new();
    let table = world.renderer.settings_mut().materials_mut();
    let both = feature::CASTS_BOTH_FACES;
    let mut make = |features| table.create(Shading::Lit, features, [1.0; 4]).unwrap() + 1;
    let (plain, one, two, lines) = (
        make(0),
        make(both),
        make(both | feature::DOUBLE_SIDED),
        make(both | feature::WIREFRAME),
    );
    let view = |state| DrawKey {
        template: template::INSTANCED_LIT,
        permutation: 0,
        vertex_format: 0,
        state,
        bias: DepthBias::NONE,
    };
    let settings = world.renderer.settings();
    let caster = |state, material| settings.caster_of(view(state), material).0;
    assert_eq!(caster(0, plain).bias, DepthBias::NONE);
    let cast = caster(0, one);
    assert_eq!((cast.state, cast.permutation), (state_flags::CULL_NONE, 0));
    // Depth is reversed, so a negative bias moves a face away from the light.
    assert!(cast.bias.constant < 0 && f32::from_bits(cast.bias.slope_bits) < 0.0);
    assert_eq!(caster(state_flags::CULL_NONE, two), cast);
    // A mirrored one-sided pair culls its back faces in the mesh's own terms, so the caster swaps
    // them, and a pair that draws both faces keeps both.
    let mirrored = caster(state_flags::MIRRORED, plain);
    assert_eq!(
        mirrored.state,
        state_flags::CULL_FRONT | state_flags::MIRRORED
    );
    assert_eq!(
        caster(state_flags::MIRRORED, one).state,
        state_flags::CULL_NONE
    );
    assert_eq!(
        caster(state_flags::CULL_NONE | state_flags::MIRRORED, plain).state,
        state_flags::CULL_NONE
    );
    // WebGPU takes no depth bias in a pipeline that draws lines.
    assert_eq!(caster(0, lines).bias, DepthBias::NONE);
}

/// The templates of the pipelines that a frame draws with, where `made` holds the template of each
/// pipeline that an earlier frame made.
fn templates_drawn<B: FrameBuilder>(
    world: &mut World<B>,
    mock: &mut MockBackend,
    made: &mut HashMap<u32, u32>,
) -> HashSet<u32> {
    let commands = world.step(mock, true);
    made.extend(
        operands(&commands, Op::CreateRenderPipeline)
            .iter()
            .map(|o| (o[0], o[1])),
    );
    operands(&commands, Op::SetPipeline)
        .iter()
        .map(|o| made[&o[0]])
        .collect()
}

/// A shadow with a color draws its casters into the tint map, which stands where the reflections
/// read the opaque scene. So the reflections stop in those frames, and come back after.
fn check_tint_and_reflections<B: FrameBuilder>(mut world: World<B>, name: &str) {
    world.cast_sun_shadows(1);
    world.renderer.set_canvas_output(
        SceneColor::from_format(format::RGBA16_FLOAT),
        Antialias::Fxaa,
    );
    let settings = world.renderer.settings_mut();
    settings.set_ssr(Some(Ssr::default()));
    settings.set_ssr_scale(0.5);
    let commands: Vec<Command> = (world.objects.iter())
        .map(|&object| Command::set_flags(object, flags::CAST_SHADOWS, flags::CAST_SHADOWS))
        .collect();
    world.scene.apply_commands(&commands, world.frame).unwrap();
    let mut mock = MockBackend::default();
    let mut made = HashMap::new();
    for (color, tinted) in [
        ([0.0; 3], false),
        ([0.8, 0.1, 0.1], true),
        ([0.0; 3], false),
    ] {
        let materials = world.renderer.settings_mut().materials_mut();
        materials
            .set(1, param::SHADOW_TRANSMISSION, &color)
            .unwrap();
        // The trace reads the frame before, so the first frame after a change may do without it.
        templates_drawn(&mut world, &mut mock, &mut made);
        let drawn = templates_drawn(&mut world, &mut mock, &mut made);
        let when = format!("{name}, a shadow of the color {color:?}");
        assert_eq!(drawn.contains(&template::SHADOW_TINT), tinted, "{when}");
        assert_eq!(drawn.contains(&template::SSR_TRACE), !tinted, "{when}");
    }
}

#[test]
fn a_frame_with_a_tinted_shadow_draws_no_reflections_on_both_paths() {
    check_tint_and_reflections(World::new(), "GPU-driven");
    let config = CpuCulledConfig::default();
    check_tint_and_reflections(World::build(CpuCulledRenderer::new(config)), "CPU-culled");
}

/// A masked material with a base color map casts with the cutout template that reads the map's
/// alpha, from the map's bind group, on both frame builders.
fn check_mapped_caster<B: FrameBuilder>(mut world: World<B>, name: &str) {
    world.renderer.settings_mut().set_sun_shadow(Some(SUN));
    let settings = world.renderer.settings_mut();
    let texture = settings.textures_mut().create(map_desc(16)).unwrap();
    settings
        .textures_mut()
        .set_image(texture, 16, 16, 0)
        .unwrap();
    let mesh = settings.meshes_mut().add(&grid(2, 2)).unwrap() + 1;
    let table = settings.materials_mut();
    let material = table
        .create(Shading::Unlit, feature::ALPHA_MASK, [1.0; 4])
        .unwrap();
    table
        .set_map(material, MapSlot::BaseColor, texture, false)
        .unwrap();
    let object = world.scene.reserve().unwrap();
    world.scene.set_local_radius(object, 1.0).unwrap();
    let cast = flags::VISIBLE | flags::CAST_SHADOWS;
    let commands = [
        Command::create(object, Handle::NONE, mesh, cast),
        Command::set_material(object, material + 1),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let mapped: Vec<u32> = operands(&world.commands(), Op::CreateRenderPipeline)
        .iter()
        .filter(|p| p[1] == template::SHADOW_CUTOUT_MAP)
        .map(|p| p[2] & !permutation::DRAW_INDEX)
        .collect();
    assert_eq!(
        mapped,
        [permutation::ALPHA_MASK | permutation::CASTER_OFFSET],
        "{name}"
    );
    // The shadow passes draw with it, with the map's group bound.
    let commands = world.commands();
    let templates: HashMap<u32, u32> = operands(&commands, Op::CreateRenderPipeline)
        .iter()
        .map(|p| (p[0], p[1]))
        .collect();
    let drawn: HashSet<u32> = operands(&commands, Op::SetPipeline)
        .iter()
        .map(|p| templates[&p[0]])
        .collect();
    assert!(
        drawn.contains(&template::SHADOW_CUTOUT_MAP),
        "{name}: {drawn:?}"
    );
}

#[test]
fn a_masked_caster_with_a_map_reads_its_alpha_on_both_paths() {
    check_mapped_caster(World::new(), "WebGPU");
    let webgl2 = World::build(CpuCulledRenderer::new(CpuCulledConfig::default()));
    check_mapped_caster(webgl2, "WebGL2");
}

#[test]
fn standard_and_custom_materials_receive_shadows_and_unlit_ones_do_not() {
    let mut world = shadowed(SUN);
    world.record(true);
    let key = |template: u32| DrawKey {
        template,
        permutation: permutation::VERTEX_COLOR,
        vertex_format: 0,
        state: 0,
        bias: DepthBias::NONE,
    };
    let settings = world.renderer.settings();
    for lit in [
        template::INSTANCED_LIT,
        template::INSTANCED_STANDARD_MAPS,
        template::CUSTOM_FIRST,
    ] {
        let receiving = settings.receiving(key(lit), true);
        assert_eq!(
            receiving.permutation,
            permutation::VERTEX_COLOR | permutation::RECEIVE_SHADOWS
        );
    }
    for unlit in [template::INSTANCED_UNLIT, template::INSTANCED_UNLIT_MAP] {
        assert_eq!(settings.receiving(key(unlit), true), key(unlit));
    }
}

#[test]
fn a_blended_object_casts_shadows_and_receives_them_in_the_transparent_pass() {
    let mut world = shadowed(SUN);
    let glass = world
        .renderer
        .settings_mut()
        .materials_mut()
        .create(Shading::Lit, feature::BLEND, [1.0, 1.0, 1.0, 0.5])
        .unwrap()
        + 1;
    let lit_box = world.objects[0];
    let commands = [Command::set_material(lit_box, glass)];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();

    // The box draws in the transparent pass with a lit pipeline that blends and reads the map.
    let pipelines = operands(&commands, Op::CreateRenderPipeline);
    assert!(pipelines.iter().any(|p| {
        p[1] == template::INSTANCED_LIT
            && p[2] & permutation::RECEIVE_SHADOWS != 0
            && p[6] & state_flags::BLEND != 0
    }));
    // It still casts: each cascade's bundle draws the box's mesh and the ball's.
    let bundles = bundles(&commands);
    let cascades: Vec<_> = bundles
        .values()
        .filter(|(formats, _)| formats[0] == format::NONE)
        .collect();
    assert_eq!(cascades.len(), 3);
    assert!(cascades.iter().all(|(_, draws)| *draws == 2));
}

/// The draws of the camera's bundles, and those of each cascade's, once the lit box has a material
/// with `features`.
fn camera_and_cascade_draws(features: u32) -> (usize, Vec<usize>) {
    let mut world = shadowed(SUN);
    let table = world.renderer.settings_mut().materials_mut();
    let material = table.create(Shading::Unlit, features, [1.0; 4]).unwrap() + 1;
    let commands = [Command::set_material(world.objects[0], material)];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let (cascades, camera): (Vec<_>, Vec<_>) = bundles(&world.commands())
        .into_values()
        .partition(|(formats, _)| formats[0] == format::NONE);
    (
        camera.iter().map(|(_, draws)| draws).sum(),
        cascades.iter().map(|(_, draws)| *draws).collect(),
    )
}

#[test]
fn a_surface_that_only_casts_shadows_costs_the_camera_no_draw() {
    let (plain, casts) = camera_and_cascade_draws(feature::CASTS_BOTH_FACES);
    let (hidden, still_casts) = camera_and_cascade_draws(feature::ONLY_CASTS);
    assert_eq!(hidden, plain - 1, "the camera leaves out the box");
    assert_eq!(casts, [2; 3]);
    assert_eq!(
        still_casts, casts,
        "each cascade draws the box and the ball"
    );
}

#[test]
fn an_object_that_no_opaque_pass_draws_uploads_its_matrix_when_it_moves_or_arrives() {
    // The frame of a move uploads the changed rows alone, or every row at once. A new object changes
    // the scene's structure, so its frame uploads every row.
    let cases = [feature::ONLY_CASTS, feature::BLEND]
        .into_iter()
        .flat_map(|features| {
            [(false, false), (true, false), (true, true)]
                .map(|(everything, late)| (features, everything, late))
        });
    for (features, everything, late) in cases {
        let mut world = shadowed(SUN);
        let table = world.renderer.settings_mut().materials_mut();
        let material = table.create(Shading::Unlit, features, [1.0; 4]).unwrap() + 1;
        let mut object = world.objects[0];
        let commands = [Command::set_material(object, material)];
        world.scene.apply_commands(&commands, world.frame).unwrap();
        world.record(true);
        world.frame += 1;
        world.scene.begin_frame(world.frame);
        if late {
            object = world.add_object_at(&grid(1, 1), Shading::Unlit, features, [0.0, 1.0, 0.0]);
            let casts = [Command::set_flags(
                object,
                flags::CAST_SHADOWS,
                flags::CAST_SHADOWS,
            )];
            world.scene.apply_commands(&casts, world.frame).unwrap();
        } else {
            world.scene.set_position(object, [0.0, 1.0, 0.0]).unwrap();
        }
        world.record(everything);
        let slot = world.scene.resolve(object).unwrap();
        // The scene's matrices, 48 bytes each: the write must cover the object's own.
        let matrix = slot * 48;
        assert!(
            operands(&world.commands(), Op::WriteBuffer)
                .iter()
                .any(|o| o[0] == MATRICES && o[1] <= matrix && matrix + 48 <= o[1] + o[3]),
            "the frame uploads the caster's matrix: {features:#x}, {everything}, {late}"
        );
    }
}

#[test]
fn far_cascades_cull_and_draw_in_turn_and_keep_their_layers_in_between() {
    let mut world = shadowed(SUN);
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 2,
        follow_movers: true,
        ..ShadowQuality::default()
    };
    world.renderer.settings_mut().set_shadow_quality(quality);
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let layers: Vec<u32> = operands(&first, Op::CreateTextureView)
        .iter()
        .map(|v| v[0])
        .collect();
    // Each frame's cascades that draw depth into their layers, and its culling dispatches.
    let drawn = |commands: &[(Op, Vec<u32>)]| -> (Vec<usize>, usize) {
        let cascades = operands(commands, Op::BeginRenderPass)
            .iter()
            .filter(|p| p[0] == NO_TARGET)
            .map(|p| layers.iter().position(|&l| l == p[2]).unwrap())
            .collect();
        (cascades, count(commands, Op::Dispatch))
    };
    let mut turns = vec![drawn(&first)];
    for _ in 0..4 {
        turns.push(drawn(&world.step(&mut mock, false)));
    }
    // The first frame draws every cascade. Then the near one culls and draws in every frame, and
    // the far ones take turns: the camera's dispatches, and one culling per cascade that draws.
    assert_eq!(
        turns,
        [
            (vec![0, 1, 2], CAMERA_DISPATCHES + 3),
            (vec![0, 2], CAMERA_DISPATCHES + 2),
            (vec![0, 1], CAMERA_DISPATCHES + 2),
            (vec![0, 2], CAMERA_DISPATCHES + 2),
            (vec![0, 1], CAMERA_DISPATCHES + 2)
        ]
    );
    // New GPU objects draw every cascade again.
    world.renderer.reset_gpu();
    let mut mock = MockBackend::default();
    let (cascades, _) = drawn(&world.step(&mut mock, false));
    assert_eq!(cascades, [0, 1, 2]);

    // A dynamic caster that moves far in every box keeps every cascade drawing, so its shadow
    // follows it. One that rests, or creeps, leaves the far cascades to their turns.
    let ball = world.objects[2];
    let dynamic = [Command::set_dynamic(ball, true)];
    world.scene.apply_commands(&dynamic, world.frame).unwrap();
    world.step(&mut mock, true);
    let place = world.scene.world_matrix(ball).unwrap();
    let mut walk = |world: &mut World, step: f32| -> Vec<usize> {
        (1..5)
            .map(|frame| {
                let x = place[3] + step * frame as f32;
                let to = [x, place[7], place[11]];
                world.scene.set_position(ball, to).unwrap();
                drawn(&world.step(&mut mock, false)).0.len()
            })
            .collect()
    };
    assert_eq!(walk(&mut world, 0.5), [3; 4]);
    walk(&mut world, 0.0);
    assert_eq!(walk(&mut world, 0.0), [2; 4]);
    assert_eq!(walk(&mut world, 0.001), [2; 4]);
    // Without following movers, the far cascades keep their turns around the moving caster.
    let turned = ShadowQuality {
        follow_movers: false,
        ..quality
    };
    world.renderer.settings_mut().set_shadow_quality(turned);
    assert_eq!(walk(&mut world, 0.5), [2; 4]);
    world.renderer.settings_mut().set_shadow_quality(quality);
    walk(&mut world, 0.0);
    // A hidden caster draws nowhere, and a still one again: the far cascades take turns.
    let hidden = [Command::set_visible(ball, false)];
    world.scene.apply_commands(&hidden, world.frame).unwrap();
    // The layers that held the caster draw at once without it.
    assert_eq!(drawn(&world.step(&mut mock, false)).0, [0, 1, 2]);
    assert_eq!(drawn(&world.step(&mut mock, false)).0.len(), 2);
    let still = [
        Command::set_visible(ball, true),
        Command::set_dynamic(ball, false),
    ];
    world.scene.apply_commands(&still, world.frame).unwrap();
    world.step(&mut mock, true);
    assert_eq!(drawn(&world.step(&mut mock, false)).0.len(), 2);
}

/// The cascades that draw depth in a frame's list, given the layers from the first frame.
fn cascade_draws(commands: &[(Op, Vec<u32>)], layers: &[u32]) -> Vec<usize> {
    operands(commands, Op::BeginRenderPass)
        .iter()
        .filter(|pass| pass[0] == NO_TARGET)
        .map(|pass| layers.iter().position(|&layer| layer == pass[2]).unwrap())
        .collect()
}

#[test]
fn a_caster_hidden_or_shown_through_its_parent_draws_every_cascade() {
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 2,
        follow_movers: true,
        ..ShadowQuality::default()
    };
    let mut world = shadowed(SUN);
    world.renderer.settings_mut().set_shadow_quality(quality);
    let ball = world.objects[2];
    let parent = world.scene.reserve().unwrap();
    world
        .scene
        .apply_commands(
            &[
                Command::create(
                    parent,
                    Handle::NONE,
                    null3d_render::frame::NO_MESH,
                    flags::VISIBLE,
                ),
                Command::set_parent_keeping_world(ball, parent),
                Command::set_dynamic(ball, true),
            ],
            world.frame,
        )
        .unwrap();
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let layers: Vec<u32> = operands(&first, Op::CreateTextureView)
        .iter()
        .map(|view| view[0])
        .collect();
    assert_eq!(cascade_draws(&first, &layers), vec![0, 1, 2]);
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::set_visible(parent, false)], world.frame)
        .unwrap();
    let hidden = world.step(&mut mock, false);
    assert_eq!(
        cascade_draws(&hidden, &layers),
        vec![0, 1, 2],
        "hiding a child's parent draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::set_visible(parent, true)], world.frame)
        .unwrap();
    let shown = world.step(&mut mock, false);
    assert_eq!(
        cascade_draws(&shown, &layers),
        vec![0, 1, 2],
        "showing a child's parent draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );
}

#[test]
fn a_static_caster_that_appears_or_vanishes_draws_every_cascade() {
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 2,
        follow_movers: true,
        ..ShadowQuality::default()
    };
    let mut world = shadowed(SUN);
    world.renderer.settings_mut().set_shadow_quality(quality);
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let layers: Vec<u32> = operands(&first, Op::CreateTextureView)
        .iter()
        .map(|view| view[0])
        .collect();
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    let caster = world.add_object_at(&base_box(), Shading::Lit, 0, [1.0, 0.0, 0.0]);
    world
        .scene
        .apply_commands(
            &[Command::set_flags(
                caster,
                flags::CAST_SHADOWS,
                flags::CAST_SHADOWS,
            )],
            world.frame,
        )
        .unwrap();
    let created = world.step(&mut mock, true);
    assert_eq!(
        cascade_draws(&created, &layers),
        vec![0, 1, 2],
        "a new static caster draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::set_visible(caster, false)], world.frame)
        .unwrap();
    let hidden = world.step(&mut mock, false);
    assert_eq!(
        cascade_draws(&hidden, &layers),
        vec![0, 1, 2],
        "hiding a static caster draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::set_visible(caster, true)], world.frame)
        .unwrap();
    let shown = world.step(&mut mock, false);
    assert_eq!(
        cascade_draws(&shown, &layers),
        vec![0, 1, 2],
        "showing a static caster draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::set_layers(caster, 0)], world.frame)
        .unwrap();
    let left = world.step(&mut mock, false);
    assert_eq!(
        cascade_draws(&left, &layers),
        vec![0, 1, 2],
        "a caster that leaves the light's layers draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::set_layers(caster, DEFAULT_LAYERS)], world.frame)
        .unwrap();
    let back = world.step(&mut mock, false);
    assert_eq!(
        cascade_draws(&back, &layers),
        vec![0, 1, 2],
        "a caster that joins the light's layers draws every cascade at once"
    );
    assert_eq!(
        cascade_draws(&world.step(&mut mock, false), &layers).len(),
        2
    );

    world
        .scene
        .apply_commands(&[Command::destroy(caster)], world.frame)
        .unwrap();
    let gone = world.step(&mut mock, true);
    assert_eq!(
        cascade_draws(&gone, &layers),
        vec![0, 1, 2],
        "a destroyed static caster draws every cascade at once"
    );
}

#[test]
fn batch_rows_that_leave_or_join_a_far_cascade_draw_it_at_once() {
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 4,
        follow_movers: true,
        ..ShadowQuality::default()
    };
    let mut world = World::build_still(GpuDrivenRenderer::new(RendererConfig::default()));
    let [lit_box, unlit_box, ball, _] = world.objects[..] else {
        panic!("four objects")
    };
    let both = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    world
        .scene
        .apply_commands(
            &[
                Command::set_flags(lit_box, both, both),
                Command::set_flags(ball, both, both),
                Command::set_flags(unlit_box, flags::RECEIVE_SHADOWS, flags::RECEIVE_SHADOWS),
            ],
            world.frame,
        )
        .unwrap();
    world.renderer.settings_mut().set_sun_shadow(Some(SUN));
    world.renderer.settings_mut().set_shadow_quality(quality);
    let batch = world.batches.get_mut(world.batch).unwrap();
    batch.set_shadows(flags::CAST_SHADOWS);
    batch.scales_mut().fill(1.0);
    for (row, at) in batch
        .positions_mut()
        .as_chunks_mut::<3>()
        .0
        .iter_mut()
        .enumerate()
        .take(8)
    {
        at.copy_from_slice(&[FAR_CARD[0] + row as f32 * 0.1, FAR_CARD[1], FAR_CARD[2]]);
    }
    batch.set_active_count(8).unwrap();
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let layers: Vec<u32> = operands(&first, Op::CreateTextureView)
        .iter()
        .map(|view| view[0])
        .collect();
    // The far cascade is cascade 2, due when the frame number is 1 modulo 4.
    let advance_off_turn = |world: &mut World, mock: &mut MockBackend| {
        while world.frame % 4 == 1 {
            let _ = world.step(mock, false);
        }
    };
    advance_off_turn(&mut world, &mut mock);
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_active_count(4)
        .unwrap();
    let removed = world.step(&mut mock, false);
    assert!(
        cascade_draws(&removed, &layers).contains(&2),
        "rows that leave the far cascade draw it at once: {:?}",
        cascade_draws(&removed, &layers)
    );
    advance_off_turn(&mut world, &mut mock);
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_active_count(8)
        .unwrap();
    let added = world.step(&mut mock, false);
    assert!(
        cascade_draws(&added, &layers).contains(&2),
        "rows that join the far cascade draw it at once: {:?}",
        cascade_draws(&added, &layers)
    );
}

#[test]
fn batch_rows_that_change_while_the_light_ignores_them_leave_far_cascades_alone() {
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 4,
        follow_movers: true,
        ..ShadowQuality::default()
    };
    let mut world = World::build_still(GpuDrivenRenderer::new(RendererConfig::default()));
    let [lit_box, unlit_box, ball, _] = world.objects[..] else {
        panic!("four objects")
    };
    let both = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    world
        .scene
        .apply_commands(
            &[
                Command::set_flags(lit_box, both, both),
                Command::set_flags(ball, both, both),
                Command::set_flags(unlit_box, flags::RECEIVE_SHADOWS, flags::RECEIVE_SHADOWS),
            ],
            world.frame,
        )
        .unwrap();
    world.renderer.settings_mut().set_sun_shadow(Some(SUN));
    world.renderer.settings_mut().set_shadow_quality(quality);
    let batch = world.batches.get_mut(world.batch).unwrap();
    batch.set_shadows(flags::CAST_SHADOWS);
    batch.scales_mut().fill(1.0);
    for (row, at) in batch
        .positions_mut()
        .as_chunks_mut::<3>()
        .0
        .iter_mut()
        .enumerate()
        .take(8)
    {
        at.copy_from_slice(&[FAR_CARD[0] + row as f32 * 0.1, FAR_CARD[1], FAR_CARD[2]]);
    }
    batch.set_active_count(8).unwrap();
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let layers: Vec<u32> = operands(&first, Op::CreateTextureView)
        .iter()
        .map(|view| view[0])
        .collect();
    let advance_off_turn = |world: &mut World, mock: &mut MockBackend| {
        while world.frame % 4 == 1 {
            let _ = world.step(mock, false);
        }
    };
    advance_off_turn(&mut world, &mut mock);
    world.batches.get_mut(world.batch).unwrap().set_layers(0);
    let hidden = world.step(&mut mock, false);
    assert!(
        cascade_draws(&hidden, &layers).contains(&2),
        "a batch that leaves the light's layers draws the far cascade at once"
    );
    advance_off_turn(&mut world, &mut mock);
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_active_count(4)
        .unwrap();
    let changed = world.step(&mut mock, false);
    assert!(
        !cascade_draws(&changed, &layers).contains(&2),
        "rows that change in a batch the light ignores leave the far cascade to its turns: {:?}",
        cascade_draws(&changed, &layers)
    );
    advance_off_turn(&mut world, &mut mock);
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_layers(DEFAULT_LAYERS);
    let back = world.step(&mut mock, false);
    assert!(
        cascade_draws(&back, &layers).contains(&2),
        "a batch that rejoins the light's layers draws the far cascade at once"
    );
}

/// A frame's count of the far cascade's depth passes over a run, with a card of `features` at
/// `position`, whose vertex offset sways out to `sway` meters, or at every distance for 0.
fn far_cascade_draws(features: u32, position: [f32; 3], sway: f32) -> usize {
    far_cascade_draws_at(features, position, sway, SwaySpeed::UNKNOWN)
}

/// As [`far_cascade_draws`], for a card whose vertices move by at most `speed`.
fn far_cascade_draws_at(features: u32, position: [f32; 3], sway: f32, speed: SwaySpeed) -> usize {
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 2,
        follow_movers: true,
        ..ShadowQuality::default()
    };
    let mut world = shadowed(SUN);
    world.renderer.settings_mut().set_shadow_quality(quality);
    let card = world.add_object_at(&base_box(), card_shading(), features, position);
    let material = world.scene.materials()[card.slot() as usize];
    world
        .renderer
        .settings_mut()
        .materials_mut()
        .set_sway(material - 1, sway)
        .unwrap();
    world
        .renderer
        .settings_mut()
        .materials_mut()
        .set_sway_speed(material - 1, speed)
        .unwrap();
    world
        .scene
        .apply_commands(
            &[Command::set_flags(
                card,
                flags::CAST_SHADOWS,
                flags::CAST_SHADOWS,
            )],
            world.frame,
        )
        .unwrap();
    far_cascade_passes(&mut world, |_, _| ())
}

/// A frame's count of the far cascade's depth passes over a run of `world`, which `change` changes
/// before each frame but the first.
fn far_cascade_passes(world: &mut World, mut change: impl FnMut(&mut World, u32)) -> usize {
    let mut mock = MockBackend::default();
    let first = world.step(&mut mock, true);
    let layers: Vec<u32> = operands(&first, Op::CreateTextureView)
        .iter()
        .map(|view| view[0])
        .collect();
    let far = |commands: &[(Op, Vec<u32>)]| {
        operands(commands, Op::BeginRenderPass)
            .iter()
            .any(|pass| pass[0] == NO_TARGET && pass[2] == layers[2])
    };
    let mut count = usize::from(far(&first));
    for frame in 1..8 {
        change(world, frame);
        world
            .renderer
            .settings_mut()
            .set_clock(frame as f32 / 60.0, 1.0 / 60.0, frame);
        count += usize::from(far(&world.step(&mut mock, false)));
    }
    count
}

#[test]
fn a_still_card_in_a_far_cascade_leaves_its_layer_cached() {
    let still = far_cascade_draws(
        feature::MOVING_VERTICES | feature::STILL_CASTER,
        FAR_CARD,
        0.0,
    );
    let fixed = far_cascade_draws(0, FAR_CARD, 0.0);
    let moving = far_cascade_draws(feature::MOVING_VERTICES, FAR_CARD, 0.0);
    assert_eq!(
        still, fixed,
        "a still card redraws the far cascade as often as a caster that never moves"
    );
    assert_eq!(
        moving, 8,
        "a moving card redraws the far cascade in every frame"
    );
}

#[test]
fn a_card_that_sways_by_less_than_a_texel_leaves_a_far_cascade_to_its_turns() {
    let sways = |flat, scaled| {
        let speed = SwaySpeed { flat, scaled };
        far_cascade_draws_at(feature::MOVING_VERTICES, FAR_CARD, 0.0, speed)
    };
    let fixed = far_cascade_draws(0, FAR_CARD, 0.0);
    assert_eq!(sways(0.01, 0.0), fixed, "a breeze keeps the turns");
    assert_eq!(
        sways(0.0, 0.01),
        fixed,
        "and so does one by the copy's scale"
    );
    assert_eq!(sways(1000.0, 0.0), 8, "a storm draws every frame");
    assert_eq!(sways(0.0, 1000.0), 8, "and so does one by the copy's scale");
}

/// The far cascade's passes over a run with a dynamic batch, whose rows stand around [`FAR_CARD`]
/// with the scale `scale` and whose material gives `speed`. `moves` moves a row in each frame.
fn far_cascade_draws_around_a_batch(scale: f32, speed: SwaySpeed, moves: bool) -> usize {
    far_cascade_draws_with(true, scale, speed, moves)
}

/// As [`far_cascade_draws_around_a_batch`], with far cascades that follow their movers or keep to
/// their turns.
fn far_cascade_draws_with(follow_movers: bool, scale: f32, speed: SwaySpeed, moves: bool) -> usize {
    let quality = ShadowQuality {
        filter: 3,
        far_interval: 2,
        follow_movers,
        ..ShadowQuality::default()
    };
    let mut world = shadowed(SUN);
    world.renderer.settings_mut().set_shadow_quality(quality);
    let batch = world.batches.get_mut(world.batch).unwrap();
    batch.set_shadows(flags::CAST_SHADOWS);
    let material = batch.material();
    batch.scales_mut().fill(scale);
    for (row, at) in batch
        .positions_mut()
        .as_chunks_mut::<3>()
        .0
        .iter_mut()
        .enumerate()
    {
        at.copy_from_slice(&[FAR_CARD[0] + row as f32 * 0.1, FAR_CARD[1], FAR_CARD[2]]);
    }
    world
        .renderer
        .settings_mut()
        .materials_mut()
        .set_sway_speed(material - 1, speed)
        .unwrap();
    far_cascade_passes(&mut world, |world, frame| {
        if moves {
            let batch = world.batches.get_mut(world.batch).unwrap();
            batch.positions_mut()[1] = FAR_CARD[1] + frame as f32 * 0.5;
        }
    })
}

#[test]
fn far_cascades_that_follow_no_mover_keep_their_turns() {
    let speed = SwaySpeed {
        flat: 0.0,
        scaled: 0.0,
    };
    let fixed = far_cascade_draws(0, FAR_CARD, 0.0);
    assert!(fixed < 8, "the far cascade takes turns: {fixed} of 8");
    let draws = |follows| far_cascade_draws_with(follows, 1.0, speed, true);
    assert_eq!(draws(true), 8, "a row that moves is followed");
    assert_eq!(draws(false), fixed, "and left alone where nothing follows");
}

#[test]
fn a_dynamic_batch_is_followed_while_its_rows_move() {
    let still = SwaySpeed {
        flat: 0.0,
        scaled: 0.0,
    };
    let fixed = far_cascade_draws(0, FAR_CARD, 0.0);
    let draws = far_cascade_draws_around_a_batch;
    assert_eq!(
        draws(1.0, still, false),
        fixed,
        "no row and no vertex moves"
    );
    assert_eq!(draws(1.0, still, true), 8, "a row that moves is followed");
    assert_eq!(
        draws(1.0, SwaySpeed::UNKNOWN, false),
        fixed,
        "the speed of a material with no vertex offset does not count"
    );
}

#[test]
fn a_caster_of_a_few_texels_leaves_a_far_cascade_to_its_turns() {
    let fixed = far_cascade_draws(0, FAR_CARD, 0.0);
    let draws = |scale| far_cascade_draws_around_a_batch(scale, SwaySpeed::UNKNOWN, true);
    assert_eq!(draws(0.01), fixed, "a speck keeps the turns");
    assert_eq!(draws(1.0), 8, "a box is followed");
}

/// How often the far cascade draws in eight frames of a dynamic caster that stands in it, with a sun
/// map of `map_size` texels on each side. `add` adds the caster at a position.
fn far_cascade_draws_of_a_figure(
    map_size: u32,
    add: impl Fn(&mut World, [f32; 3]) -> Handle,
) -> usize {
    let mut world = shadowed(SunShadow { map_size, ..SUN });
    world
        .renderer
        .settings_mut()
        .set_shadow_quality(ShadowQuality {
            filter: 3,
            far_interval: 2,
            follow_movers: true,
            ..ShadowQuality::default()
        });
    let figure = add(&mut world, FAR_CARD);
    let commands = [
        Command::set_dynamic(figure, true),
        Command::set_flags(figure, flags::CAST_SHADOWS, flags::CAST_SHADOWS),
    ];
    world.scene.apply_commands(&commands, world.frame).unwrap();
    far_cascade_passes(&mut world, |_, _| ())
}

/// The limbs' bound passes a fine map's texel in each frame, and not a coarse map's.
#[test]
fn a_figure_that_stands_draws_a_far_cascade_once_its_limbs_can_pass_a_texel() {
    let (coarse, fine) = (512, 4096);
    let statue = |world: &mut World, at| world.add_object_at(&base_box(), Shading::Lit, 0, at);
    let skinned = |world: &mut World, at| world.add_skinned(at);
    let morphed = |world: &mut World, at| world.add_morphed(at, [0.0, 0.0]).0;
    let turns = far_cascade_draws_of_a_figure(coarse, statue);
    assert!(turns < 8, "a far cascade takes turns");
    assert_eq!(far_cascade_draws_of_a_figure(fine, statue), turns);
    assert_eq!(far_cascade_draws_of_a_figure(coarse, skinned), turns);
    assert_eq!(far_cascade_draws_of_a_figure(coarse, morphed), turns);
    assert_eq!(far_cascade_draws_of_a_figure(fine, skinned), 8);
    assert_eq!(far_cascade_draws_of_a_figure(fine, morphed), 8);
}

/// The card stands about 50 m from the camera. A sway distance short of that leaves it still,
/// and one that reaches past it keeps the card moving.
const SHORT_SWAY: f32 = 40.0;
const LONG_SWAY: f32 = 60.0;

#[test]
fn a_card_past_its_sway_distance_leaves_a_far_cascade_cached() {
    let fixed = far_cascade_draws(0, FAR_CARD, 0.0);
    let past = far_cascade_draws(feature::MOVING_VERTICES, FAR_CARD, SHORT_SWAY);
    let within = far_cascade_draws(feature::MOVING_VERTICES, FAR_CARD, LONG_SWAY);
    assert!(
        fixed < 8,
        "a caster that never moves leaves the far cascade to its turns"
    );
    assert_eq!(
        past, fixed,
        "a card past its sway distance redraws the far cascade as often as a still one"
    );
    assert_eq!(
        within, 8,
        "a card within its sway distance redraws the far cascade in every frame"
    );
}

/// Where the card stands: in the far cascade's box, about 50 m from the camera.
const FAR_CARD: [f32; 3] = [0.0, 0.0, -30.0];

#[test]
fn a_batch_that_casts_draws_into_each_cascade_and_one_that_receives_reads_the_map() {
    let mut world = World::new();
    world.renderer.settings_mut().set_sun_shadow(Some(SUN));
    let both = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS;
    world
        .batches
        .get_mut(world.batch)
        .unwrap()
        .set_shadows(both);
    world.record(true);
    MockBackend::default()
        .replay(world.renderer.list(1).words())
        .unwrap();
    let commands = world.commands();

    // No scene object casts, so each cascade's bundle draws the batch alone.
    let bundles = bundles(&commands);
    let cascades: Vec<_> = bundles
        .values()
        .filter(|(formats, _)| formats[0] == format::NONE)
        .collect();
    assert_eq!(cascades.len(), 3);
    for (_, draws) in cascades {
        assert_eq!(*draws, 1, "the batch's draw");
    }
    let pipelines = operands(&commands, Op::CreateRenderPipeline);
    assert!(pipelines.iter().any(|p| p[1] == template::SHADOW_DEPTH));
    let receiving = |p: &&Vec<u32>| p[2] & permutation::RECEIVE_SHADOWS != 0;
    assert!(
        pipelines
            .iter()
            .filter(|p| p[1] == template::INSTANCED_LIT)
            .any(|p| receiving(&p)),
        "the batch reads the shadow map"
    );
}
