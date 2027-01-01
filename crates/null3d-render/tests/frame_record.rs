//! The frames of a scene stay the same while the renderer's code moves. Each case plays one feature
//! in the same scene, on both frame builders, and turns it on, resizes the canvas and turns it off.
//! A text file keeps one line for each case: how many commands its frames record and a hash of them,
//! or the earlier case whose commands it shares. The ids of GPU objects count by the order in which
//! the frames first use them, so a change of numbers alone passes.
//!
//! A change that means to alter the frames rewrites the files: run
//! `NULL3D_UPDATE_GENERATED=1 cargo test -p null3d-render --test frame_record`. To see what changed,
//! run the test with `NULL3D_FRAMES_DIR=<directory>` before and after the change. It writes each
//! case's commands there as text, which `diff -r` compares.
//!
//! The record holds the commands and the sizes of the uploads, and not the uploaded bytes: the
//! sine of one angle can differ in its last bit from one computer to the next.

mod common;

use std::collections::HashMap;
use std::fmt::Write;

use common::features::{FEATURES, Play};
use common::{World, base_sphere, grid};
use null3d_core::handle::Handle;
use null3d_core::lights::{POINT_CONE, VisibleLight, kind};
use null3d_core::scene::{Command, flags};
use null3d_gpu::drawlist::{NO_TARGET, Op, format, resource_kind, template};
use null3d_render::background::{Background, BackgroundSource, Sky};
use null3d_render::cloud_shadow::CloudShadows;
use null3d_render::cpu_culled::{CpuCulledConfig, CpuCulledRenderer};
use null3d_render::debug_view::DebugView;
use null3d_render::effects::{EFFECT_FLOATS, EffectMaps};
use null3d_render::frame::{CanvasOutput, FrameBuilder};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::materials::{Shading, feature};
use null3d_render::mirror::Mirror;
use null3d_render::output::{Antialias, SceneColor};
use null3d_render::particles::PARAM_FLOATS;
use null3d_render::physical_sky::Atmosphere;
use null3d_render::pick::PickRequest;
use null3d_render::view::{Fullscreen, PassSource, View, ViewNames, ViewTarget};

/// What an id names. Each kind of object counts on its own.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
enum Kind {
    Buffer,
    Texture,
    Sampler,
    Group,
    Pipeline,
    Compute,
    Bundle,
}

/// What an operand of a command holds.
#[derive(Clone, Copy)]
enum Word {
    /// A number that the frame must keep.
    Same,
    /// The id of a GPU object.
    Id(Kind),
    /// A place in the engine's memory, which differs from run to run.
    Address,
    /// A float that the renderer works out, which can differ in its last bits.
    Near,
}

/// What each operand of a command holds. A new command adds its arm here.
fn operand(op: Op, o: &[u32], at: usize) -> Word {
    use Kind::{Buffer, Bundle, Compute, Group, Pipeline, Sampler, Texture};
    use Word::{Address, Id, Near, Same};
    match (op, at) {
        (
            Op::CreateBuffer
            | Op::WriteBuffer
            | Op::DestroyBuffer
            | Op::ClearBuffer
            | Op::SetIndexBuffer
            | Op::DrawIndexedIndirect
            | Op::CopyBufferToBuffer
            | Op::ReadBuffer,
            0,
        )
        | (Op::SetVertexBuffer, 1)
        | (Op::CopyBufferToBuffer, 2)
        | (Op::CopyTextureToBuffer, 5) => Id(Buffer),
        (
            Op::CreateTexture
            | Op::DestroyTexture
            | Op::WriteTexture
            | Op::UploadImage
            | Op::GenerateMipmaps
            | Op::CopyTextureToTexture
            | Op::CopyTextureToBuffer
            | Op::GenerateTexture
            | Op::SkyMapStep
            | Op::ClearTexture
            | Op::CopyIntoImage,
            0,
        )
        | (Op::CreateTextureView | Op::CreateBindView | Op::ProbeFilter, 0 | 1)
        | (Op::ProbeFilter, 4..=9)
        | (Op::CopyTextureToTexture, 5)
        | (Op::CopyIntoImage, 2)
        | (Op::SkyMapStep, 3)
        | (Op::BeginRenderPass, 0..=2) => Id(Texture),
        (Op::BeginRenderPass, 9) if o.len() == 12 => Id(Texture),
        (Op::CreateSampler, 0) => Id(Sampler),
        (Op::CreateBindGroup, 0) | (Op::SetBindGroup, 1) => Id(Group),
        // Each entry: its binding, the kind of its resource, the resource, its offset and its size.
        (Op::CreateBindGroup, 5..) if (at - 3) % 5 == 2 => match o[at - 1] {
            resource_kind::BUFFER => Id(Buffer),
            resource_kind::TEXTURE => Id(Texture),
            resource_kind::SAMPLER => Id(Sampler),
            other => panic!("a bind group entry of the unknown kind {other}"),
        },
        (Op::CreateRenderPipeline | Op::DestroyPipeline, 0) | (Op::SetPipeline, _) => Id(Pipeline),
        (Op::CreateComputePipeline | Op::SetComputePipeline, 0) => Id(Compute),
        (Op::BeginBundle, 0) | (Op::ExecuteBundles, 1..) => Id(Bundle),
        (Op::WriteBuffer, 2)
        | (Op::WriteTexture, 8)
        | (Op::MultiDrawIndexed, 1..)
        | (Op::ReadBuffer, 3) => Address,
        (Op::BeginRenderPass, 3..=7) | (Op::SkyMapStep, 4..=19) => Near,
        (
            Op::CreateBuffer
            | Op::WriteBuffer
            | Op::DestroyBuffer
            | Op::CreateTexture
            | Op::DestroyTexture
            | Op::ResizeCanvas
            | Op::CreateRenderPipeline
            | Op::CreateComputePipeline
            | Op::CreateBindGroup
            | Op::ClearBuffer
            | Op::WriteTexture
            | Op::CreateSampler
            | Op::CreateTextureView
            | Op::UploadImage
            | Op::GenerateMipmaps
            | Op::BeginRenderPass
            | Op::SetBindGroup
            | Op::SetVertexBuffer
            | Op::SetIndexBuffer
            | Op::Draw
            | Op::DrawIndexed
            | Op::DrawIndexedIndirect
            | Op::ExecuteBundles
            | Op::EndRenderPass
            | Op::MultiDrawIndexed
            | Op::SetViewport
            | Op::SetScissor
            | Op::BeginBundle
            | Op::EndBundle
            | Op::BeginComputePass
            | Op::SetComputePipeline
            | Op::Dispatch
            | Op::EndComputePass
            | Op::CopyBufferToBuffer
            | Op::CopyTextureToTexture
            | Op::CopyTextureToBuffer
            | Op::ReleaseImage
            | Op::DestroyPipeline
            | Op::ReadBuffer
            | Op::GenerateTexture
            | Op::SkyMapStep
            | Op::ProbeFilter
            | Op::CreateBindView
            | Op::ClearTexture
            | Op::CopyIntoImage
            | Op::Submit,
            _,
        ) => Same,
    }
}

/// The commands of a case's frames as text, one line each.
#[derive(Default)]
struct Record {
    text: String,
    commands: u32,
    ids: HashMap<(Kind, u32), usize>,
    counts: HashMap<Kind, usize>,
}

impl Record {
    fn add(&mut self, op: Op, o: &[u32]) {
        write!(self.text, "{op:?}").unwrap();
        for (at, &word) in o.iter().enumerate() {
            match operand(op, o, at) {
                Word::Same => write!(self.text, " {word}"),
                Word::Address => write!(self.text, " @"),
                Word::Near => write!(self.text, " {:.3}", f32::from_bits(word)),
                Word::Id(Kind::Texture) if word == 0 => write!(self.text, " canvas"),
                Word::Id(Kind::Texture) if word == NO_TARGET => write!(self.text, " none"),
                Word::Id(kind) => {
                    let count = self.counts.entry(kind).or_default();
                    let place = *self.ids.entry((kind, word)).or_insert_with(|| {
                        *count += 1;
                        *count
                    });
                    write!(self.text, " {kind:?}{place}")
                }
            }
            .unwrap();
        }
        self.text.push('\n');
        self.commands += 1;
    }

    /// The 64-bit FNV-1a hash of the text, which every version of Rust works out alike.
    fn hash(&self) -> u64 {
        self.text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        })
    }
}

/// Turns a case's feature on or off.
type Act<B> = Box<dyn Fn(&mut Play<B>, bool)>;

/// Shows a feature's objects, which stand in the scene from the start, or hides them.
fn show<B: FrameBuilder>(play: &mut Play<B>, object: Handle, on: bool) {
    let shown = if on { flags::VISIBLE } else { 0 };
    let command = Command::set_flags(object, flags::VISIBLE, shown);
    let frame = play.world.frame;
    play.world.scene.apply_commands(&[command], frame).unwrap();
}

/// A case that shows and hides an object with a material of `features`.
fn object<B: FrameBuilder>(features: u32) -> Act<B> {
    Box::new(move |play, on| {
        if on {
            (play.world).add_object_with(&base_sphere(0.5, [8, 8]), Shading::Lit, features);
        }
        let object = *play.world.objects.last().unwrap();
        show(play, object, on);
    })
}

fn sky(source: BackgroundSource) -> Option<Background> {
    Some(Background {
        source,
        intensity: 1.0,
        blur: 0.0,
        rotation: [0.0; 3],
        sun_visibility: 1.0,
    })
}

fn lamp(x: f32) -> VisibleLight {
    VisibleLight {
        position: [x, 0.0, -20.0],
        range: 10.0,
        color: [1.0; 3],
        decay: 2.0,
        cone_cos: POINT_CONE[0],
        penumbra_cos: POINT_CONE[1],
        kind: kind::POINT,
        ..VisibleLight::default()
    }
}

/// A particle system of its own.
fn particles<B: FrameBuilder>(play: &mut Play<B>) {
    let world = &mut play.world;
    let features = feature::BLEND | feature::ADDITIVE | feature::NO_DEPTH_WRITE;
    world.add_object_with(&grid(1, 1), Shading::Particle, features);
    let object = *world.objects.last().unwrap();
    let particles = world.renderer.settings_mut().particles_mut();
    let system = particles.create(object.slot(), 64).unwrap();
    let values = particles.values_mut(system).unwrap();
    values[PARAM_FLOATS + 1] = 48.0;
}

/// The features that need more than a setting: objects, lights, views and the frame's own input.
fn more<B: FrameBuilder>() -> Vec<(&'static str, Act<B>)> {
    let weighted = feature::WEIGHTED | feature::BLEND;
    vec![
        ("a decal", object(feature::DECAL)),
        ("the weighted layer", object(weighted)),
        (
            "the one-sample layer",
            Box::new(|play, on| {
                object(feature::BLEND)(play, on);
                let materials = play.world.renderer.settings_mut().materials_mut();
                let material = materials.len() - 1;
                materials.set_single_layer(material, true).unwrap();
            }),
        ),
        (
            "particles",
            Box::new(|play, on| {
                if on {
                    particles(play);
                }
                let object = *play.world.objects.last().unwrap();
                show(play, object, on);
            }),
        ),
        (
            "capsule shadows",
            Box::new(|play, on| {
                let person = vec![0.0, 0.3, -2.0, 0.0, 1.5, -2.0, 0.3];
                play.world.capsules = if on { person } else { Vec::new() };
            }),
        ),
        (
            "lamps",
            Box::new(|play, on| {
                let lamps = vec![lamp(0.0), lamp(4.0)];
                play.world.lights = if on { lamps } else { Vec::new() };
            }),
        ),
        (
            "the motion view",
            Box::new(|play, on| {
                let view = if on {
                    DebugView::Motion
                } else {
                    DebugView::default()
                };
                play.world.renderer.settings_mut().set_debug_view(view);
            }),
        ),
        (
            "the physical sky with clouds",
            Box::new(|play, on| {
                let settings = play.world.renderer.settings_mut();
                settings.set_physical_sky(true);
                settings.set_cloud_steps(16);
                settings.set_background_source(if on {
                    sky(BackgroundSource::Atmosphere(Atmosphere {
                        cloud_coverage: 0.4,
                        ..Atmosphere::default()
                    }))
                } else {
                    sky(BackgroundSource::Sky(Sky::default()))
                });
            }),
        ),
        (
            "cloud shadows",
            Box::new(|play, on| {
                let settings = play.world.renderer.settings_mut();
                settings.set_physical_sky(true);
                settings.set_background_source(sky(BackgroundSource::Atmosphere(Atmosphere {
                    cloud_coverage: 0.4,
                    ..Atmosphere::default()
                })));
                settings.set_cloud_shadows(on.then_some(CloudShadows {
                    intensity: 1.0,
                    distance: 1000.0,
                    height: 1500.0,
                    own: None,
                }));
            }),
        ),
        (
            "a mirror",
            Box::new(|play, on| {
                let settings = play.world.renderer.settings_mut();
                if on {
                    let water = Mirror::new([0.0, 1.0, 0.0], [0.0, -2.0, 0.0]).unwrap();
                    let view = View::mirror(water, Some(1), None);
                    let view = settings.add_view(view).unwrap();
                    play.world.show(view);
                } else {
                    let mirror = *play.world.objects.last().unwrap();
                    show(play, mirror, false);
                }
            }),
        ),
        (
            "a full-screen pass",
            Box::new(|play, on| {
                if on {
                    let pass = Fullscreen {
                        template: template::CUSTOM_FIRST + 2,
                        fallback: false,
                        format: 0,
                        history: false,
                        layers: 1,
                        steps: 1,
                        reset: 0,
                        source: PassSource::SceneColor,
                        depth: false,
                        values: [0.0; EFFECT_FLOATS],
                        maps: EffectMaps::NONE,
                    };
                    let target = ViewTarget {
                        size: Some((64, 64)),
                        ..ViewTarget::default()
                    };
                    let names = ViewNames {
                        pass: "Mine".into(),
                        target: "mine".into(),
                        reads: Vec::new(),
                    };
                    let settings = play.world.renderer.settings_mut();
                    let view = View::fullscreen(pass, target);
                    let view = settings.add_named_view(view, names).unwrap();
                    play.world.show(view);
                } else {
                    let shown = *play.world.objects.last().unwrap();
                    show(play, shown, false);
                }
            }),
        ),
        (
            "a lower render scale",
            Box::new(|play, on| {
                play.world.renderer.settings_mut().set_render_scaling(true);
                play.world.render_scale = if on {
                    RenderScale::from_thousandths(500)
                } else {
                    RenderScale::FULL
                };
            }),
        ),
        (
            "every feature at once",
            Box::new(|play, on| {
                for (_, switch) in FEATURES {
                    switch(play.world.renderer.settings_mut(), on);
                }
                if on {
                    particles(play);
                    play.world.lights = vec![lamp(0.0)];
                }
            }),
        ),
    ]
}

/// Records three frames.
fn frames<B: FrameBuilder>(play: &mut Play<B>, record: &mut Record, structure_changed: bool) {
    play.record_frames(structure_changed, |commands| {
        for (op, o) in commands {
            record.add(op, &o);
        }
    })
    .unwrap();
}

/// Plays one case, and returns its record.
fn play<B: FrameBuilder>(world: World<B>, moments: bool, act: &Act<B>) -> Record {
    let mut play = Play::new(world, moments);
    let mut record = Record::default();
    frames(&mut play, &mut record, true);
    act(&mut play, true);
    frames(&mut play, &mut record, true);
    play.world
        .draw_lines(&[([0.0; 3], 0xffff_ffff), ([1.0; 3], 0xffff_ffff)]);
    play.world.renderer.settings_mut().set_pick(PickRequest {
        x: 4.0,
        y: 3.0,
        ring: 0,
        slot: 5,
        destination: 0,
    });
    frames(&mut play, &mut record, false);
    play.world.canvas = (800, 450);
    frames(&mut play, &mut record, false);
    act(&mut play, false);
    frames(&mut play, &mut record, true);
    record
}

/// Plays every case, and compares the lines with the file of `path`, one of the two GPU paths. The
/// cases of `alike` change no command of a frame in HDR color, only what its uniforms hold.
fn check<B: FrameBuilder + 'static>(
    path: &str,
    alike: &[&str],
    world: impl Fn(CanvasOutput) -> World<B>,
) {
    let directory = std::env::var_os("NULL3D_FRAMES_DIR").map(std::path::PathBuf::from);
    let (mut lines, mut quiet) = (String::new(), Vec::new());
    let hdr = SceneColor::from_format(format::RGBA16_FLOAT);
    let canvases = [
        ("HDR", hdr, Antialias::None),
        ("HDR, MSAA", hdr, Antialias::Msaa),
        (
            "8-bit, MSAA",
            CanvasOutput::default().scene_color,
            Antialias::Msaa,
        ),
    ];
    for (canvas, scene_color, antialias) in canvases {
        let settings = FEATURES.map(|(name, switch)| {
            let act: Act<B> = Box::new(move |play: &mut Play<B>, on| {
                switch(play.world.renderer.settings_mut(), on);
            });
            (name, act)
        });
        let nothing: Act<B> = Box::new(|_, _| {});
        let alone = settings.into_iter().chain(more()).map(|case| (case, false));
        let mut seen: HashMap<u64, &str> = HashMap::new();
        for ((name, act), moments) in alone.chain([(("moment transparency", nothing), true)]) {
            let canvas_output = CanvasOutput {
                scene_color,
                antialias,
                transparent: false,
            };
            let record = play(world(canvas_output), moments, &act);
            let hash = record.hash();
            let drawn = match seen.get(&hash) {
                Some(twin) => format!("as {twin}"),
                None => format!("{} | {hash:016x}", record.commands),
            };
            if antialias == Antialias::None && drawn == "as nothing" {
                quiet.push(name);
            }
            seen.entry(hash).or_insert(name);
            writeln!(lines, "{canvas} | {name} | {drawn}").unwrap();
            if let Some(directory) = &directory {
                std::fs::create_dir_all(directory).unwrap();
                let file = format!("{path}, {canvas}, {name}.txt");
                std::fs::write(directory.join(file), &record.text).unwrap();
            }
        }
    }
    assert_eq!(quiet, alike, "the cases of {path} that change no command");
    let file = format!(
        "{}/tests/snapshots/frames-{path}.txt",
        env!("CARGO_MANIFEST_DIR")
    );
    if std::env::var_os("NULL3D_UPDATE_GENERATED").is_some() {
        std::fs::write(&file, &lines).unwrap();
    }
    let expected = std::fs::read_to_string(&file).unwrap_or_default();
    let changed: Vec<&str> = (lines.lines())
        .filter(|line| !expected.lines().any(|kept| kept == *line))
        .collect();
    assert!(
        lines == expected,
        "the frames of {} cases changed. Where you mean to change them, run \
         `NULL3D_UPDATE_GENERATED=1 cargo test -p null3d-render --test frame_record`. The head of \
         tests/frame_record.rs says how to see the commands that changed.\n{}",
        changed.len(),
        changed.join("\n")
    );
}

#[test]
fn the_frames_of_each_feature_stay_the_same_on_webgpu() {
    check("webgpu", &[], |canvas| {
        World::build(GpuDrivenRenderer::new(RendererConfig {
            canvas,
            ..RendererConfig::default()
        }))
    });
}

#[test]
fn the_frames_of_each_feature_stay_the_same_on_webgl2() {
    check("webgl2", &["soft sun shadows"], |canvas| {
        World::build(CpuCulledRenderer::new(CpuCulledConfig {
            canvas,
            ..CpuCulledConfig::default()
        }))
    });
}
