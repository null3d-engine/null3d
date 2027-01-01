//! A scene that holds something for every feature to draw, and the switch of each feature. The tests
//! that change a playing scene and the test that records its frames play it.

use super::{World, base_sphere, sun_shadow};
use null3d_core::handle::Handle;
use null3d_core::lights::SunShadow;
use null3d_core::scene::{Command, flags};
use null3d_gpu::caps::Capabilities;
use null3d_gpu::drawlist::{Op, format, template};
use null3d_gpu::mock::MockBackend;
use null3d_render::ao::Ao;
use null3d_render::bloom::Bloom;
use null3d_render::dof::Dof;
use null3d_render::effects::{EFFECT_FLOATS, Effect, EffectMaps};
use null3d_render::environment::Environment;
use null3d_render::exposure::AutoExposure;
use null3d_render::fog::{Fog, curve};
use null3d_render::fog_volume::Volumetric;
use null3d_render::frame::{FrameBuilder, SceneSettings};
use null3d_render::local_exposure::LocalExposure;
use null3d_render::materials::{Shading, feature};
use null3d_render::motion_blur::MotionBlur;
use null3d_render::outline::Outline;
use null3d_render::probe_grid::ProbeGrid;
use null3d_render::shadows::ShadowQuality;
use null3d_render::ssr::Ssr;
use null3d_render::taa::{Taa, Upscale};

pub type Switch = fn(&mut SceneSettings, bool);

/// The features that draw with bind groups of their own, and the switch of each.
pub const FEATURES: [(&str, Switch); 18] = [
    ("nothing", |_, _| {}),
    ("the skin's blur", |s, on| {
        s.set_subsurface_taps(if on { 17 } else { 0 });
    }),
    ("ambient occlusion", |s, on| {
        s.set_ao(on.then(Ao::default));
        s.set_ao_scale(0.5);
    }),
    ("contact shadows", |s, on| {
        s.set_contact_steps(if on { 8 } else { 0 });
        s.set_sun_shadow(Some(SunShadow {
            contact: if on { 0.5 } else { 0.0 },
            ..sun_shadow(3)
        }));
    }),
    ("bounce light", |s, on| {
        s.set_bounce_rays(if on { 8 } else { 0 });
    }),
    ("reflections", |s, on| {
        s.set_ssr(on.then(Ssr::default));
        s.set_ssr_scale(0.5);
    }),
    ("bloom", |s, on| s.set_bloom(on.then(Bloom::default))),
    ("depth of field", |s, on| s.set_dof(on.then(Dof::default))),
    ("motion blur", |s, on| {
        s.set_motion_blur(on.then(MotionBlur::default));
    }),
    ("temporal anti-aliasing", |s, on| {
        s.set_taa(on.then(Taa::default));
    }),
    ("the temporal upscale", |s, on| {
        // A page that upscales always draws at a scale that can drop.
        s.set_render_scaling(on);
        s.set_taa(on.then(|| Taa {
            upscale: Some(Upscale::default()),
            ..Taa::default()
        }));
    }),
    ("soft sun shadows", |s, on| {
        s.set_shadow_quality(ShadowQuality {
            soft_taps: if on { 24 } else { 0 },
            ..ShadowQuality::default()
        });
        s.set_sun([0.0, -1.0, 0.0], [3.0; 3]);
        s.set_sun_shadow(Some(SunShadow {
            angular_size: if on { 0.05 } else { 0.0 },
            ..sun_shadow(3)
        }));
    }),
    ("automatic exposure", |s, on| {
        s.set_auto_exposure(on.then(AutoExposure::default));
    }),
    ("local exposure", |s, on| {
        s.set_local_exposure(on.then(LocalExposure::default));
    }),
    ("volumetric fog", |s, on| {
        s.set_fog_volume(on.then(Volumetric::default));
        s.set_fog_slices(32);
        // The volumetric fog draws the scene's fog, and a scene without one draws none.
        let fog = [0.02, 0.0, 60.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let fog = Fog::from_code(curve::EXPONENTIAL, [0.5; 3], fog);
        s.set_fog(if on { fog } else { None });
    }),
    ("outlines", |s, on| s.set_outline(on.then(Outline::default))),
    ("the depth prepass", |s, on| s.set_depth_prepass(on)),
    ("a custom effect", |s, on| {
        s.set_effect(
            0,
            on.then_some(Effect {
                template: template::CUSTOM_FIRST + 1,
                depth: true,
                bloom: None,
                values: [0.0; EFFECT_FLOATS],
                maps: EffectMaps::NONE,
            }),
        );
    }),
];

pub struct Play<B: FrameBuilder> {
    pub world: World<B>,
    pub mock: MockBackend,
    pub environment: Handle,
    pub grid: Handle,
}

impl<B: FrameBuilder> Play<B> {
    /// The world as it is, with no light but its own.
    pub fn bare(world: World<B>) -> Self {
        Self {
            world,
            mock: MockBackend::with_capabilities(
                Capabilities::MSAA_FLOAT16.union(Capabilities::RG11B10_RENDERABLE),
            ),
            environment: Handle::NONE,
            grid: Handle::NONE,
        }
    }

    /// A world of objects that cast shadows, under an environment and a light probe grid: skin,
    /// glass, a blended object, one that keeps its display color and an outlined one. A page chooses
    /// moment transparency at its start, so `moments` holds for the whole run.
    pub fn new(world: World<B>, moments: bool) -> Self {
        let mut play = Self::bare(world);
        for features in [
            feature::SUBSURFACE,
            feature::BLEND,
            feature::NO_TONE_MAP,
            feature::TRANSMISSION,
        ] {
            let ball = base_sphere(0.5, [8, 6]);
            play.world.add_object_with(&ball, Shading::Lit, features);
        }
        let casting = flags::CAST_SHADOWS;
        let mut commands: Vec<Command> = (play.world.objects.iter())
            .map(|&object| Command::set_flags(object, casting, casting))
            .collect();
        let outlined = flags::OUTLINED;
        commands.push(Command::set_flags(
            play.world.objects[0],
            outlined,
            outlined,
        ));
        let frame = play.world.frame;
        play.world.scene.apply_commands(&commands, frame).unwrap();
        for (_, switch) in FEATURES {
            switch(play.world.renderer.settings_mut(), false);
        }
        (play.world.renderer.settings_mut()).set_moment_transparency(moments);
        play.light();
        play.bake();
        play
    }

    /// Gives the scene an environment.
    pub fn light(&mut self) {
        let settings = self.world.renderer.settings_mut();
        let textures = settings.textures_mut();
        let texture = textures.create_cube(8, 4, format::RGB9E5_UFLOAT).unwrap();
        textures
            .set_data(texture, 8, 8)
            .unwrap()
            .0
            .fill(0x7c00_4020);
        textures.upload_all_next_frame();
        settings.set_environment(Some(Environment {
            texture,
            intensity: 0.75,
            rotation: [0.0; 3],
            sh: [[0.5; 3]; 9],
        }));
        self.environment = texture;
    }

    /// Gives the scene a light probe grid.
    pub fn bake(&mut self) {
        let settings = self.world.renderer.settings_mut();
        let textures = settings.textures_mut();
        let texture = textures
            .create_volume(3, 2, 18, format::RGBA16_FLOAT)
            .unwrap();
        textures
            .set_data(texture, 3, 2)
            .unwrap()
            .0
            .fill(0x3c00_3c00);
        textures.upload_all_next_frame();
        settings.set_probe_grid(Some(ProbeGrid {
            texture,
            origin: [-1.0, 0.0, -2.0],
            spacing: [1.0, 2.0, 0.5],
            counts: [3, 2, 4],
            intensity: 0.5,
            environment_weight: 1.0,
            // A grid whose bounce is baked takes the place of the screen's bounce light.
            live_bounce: true,
            lamp_intensity: 1.0,
            later_bounces: false,
            sees_sky: false,
        }));
        self.grid = texture;
    }

    /// Draws three frames, and replays each on the mock.
    pub fn frames(&mut self, structure_changed: bool) -> Result<(), String> {
        self.record_frames(structure_changed, |_| {})
    }

    /// As [`Self::frames`], and gives `keep` the operations of each frame.
    pub fn record_frames(
        &mut self,
        structure_changed: bool,
        mut keep: impl FnMut(Vec<(Op, Vec<u32>)>),
    ) -> Result<(), String> {
        for k in 0..3 {
            let frame = self.world.frame;
            let settings = self.world.renderer.settings_mut();
            settings.set_clock(frame as f32 * 0.016, 0.016, frame);
            self.world.record(structure_changed && k == 0);
            let words = self.world.renderer.list(frame).words();
            (self.mock.replay(words)).map_err(|error| format!("frame {frame}: {error:?}"))?;
            self.mock.finish_reads();
            keep(self.world.commands());
            self.world.frame += 1;
        }
        Ok(())
    }
}
