//! A frame-builder world that records draw lists for the replay tests.

#![allow(dead_code)]

use null3d_core::handle::Handle;
use null3d_core::instances::BatchTable;
use null3d_core::jobs::JobSystem;
use null3d_core::lights::{LightShadow, LightTable, VisibleLight, kind, value};
use null3d_core::morph::MorphWeights;
use null3d_core::scene::{Command, SceneStorage, flags};
use null3d_core::snapshot::FrameSnapshot;
use null3d_gpu::drawlist::{format, vertex};
use null3d_gpu::mock::MockBackend;
use null3d_render::arrays::{MeshArrays, from_arrays};
use null3d_render::camera::Perspective;
use null3d_render::debug_lines::LineStore;
use null3d_render::frame::{FrameBuilder, FrameInput, NO_MESH};
use null3d_render::geometry::{Geometry, box_geometry, sphere_geometry};
use null3d_render::gpu_driven::{GpuDrivenRenderer, RendererConfig};
use null3d_render::graph::RenderScale;
use null3d_render::materials::{MapSlot, Shading};
use null3d_render::skinning;
use null3d_render::textures::{Sampling, TextureDesc};
use std::f64::consts::{PI, TAU};

pub const LENS: Perspective = Perspective {
    fov_degrees: 60.0,
    near: 0.1,
    far: 100.0,
    shift: [0.0; 2],
};

pub const MAPPED_SIZE: u32 = 16;

/// Creek's instanced batches at High: allocated rows, then the active rows that cull sees.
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

pub struct Fixture {
    jobs: JobSystem,
    scene: SceneStorage,
    batches: BatchTable,
    snapshot: FrameSnapshot,
    pub renderer: Box<GpuDrivenRenderer>,
    pub frame: u32,
    lines: LineStore,
    morphs: MorphWeights,
    light_table: Option<LightTable>,
    lights: Vec<VisibleLight>,
    shadow_lights: Vec<LightShadow>,
    pub canvas: (u32, u32),
    images_to_arrive: u32,
}

fn base_format(g: Geometry) -> Geometry {
    let base = vertex::stride(0) as usize;
    Geometry {
        format: 0,
        vertices: g
            .vertices
            .chunks(g.stride())
            .flat_map(|v| &v[..base])
            .copied()
            .collect(),
        indices: g.indices,
    }
}

fn box_mesh() -> Geometry {
    base_format(box_geometry(1.0, 1.0, 1.0, [1, 1, 1]).unwrap())
}

fn ball_mesh() -> Geometry {
    base_format(sphere_geometry(0.5, [8, 6], (0.0, TAU), (0.0, PI)).unwrap())
}

fn grid(columns: u32, rows: u32) -> Geometry {
    let mut positions = Vec::new();
    let mut uvs = Vec::new();
    let mut indices = Vec::new();
    for y in 0..=rows {
        for x in 0..=columns {
            positions.extend_from_slice(&[x as f32, y as f32, 0.0]);
            uvs.extend_from_slice(&[x as f32 / columns as f32, y as f32 / rows as f32]);
        }
    }
    let row = columns + 1;
    for y in 0..rows {
        for x in 0..columns {
            let (a, b) = (y * row + x, (y + 1) * row + x);
            indices.extend_from_slice(&[a, a + 1, b, b, a + 1, b + 1]);
        }
    }
    let arrays = MeshArrays {
        positions: (&positions[..]).into(),
        uvs: Some((&uvs[..]).into()),
        indices: Some(&indices),
        compute_normals: true,
        ..MeshArrays::default()
    };
    from_arrays(&arrays, &JobSystem::new(0)).unwrap()
}

fn map_desc(size: u32) -> TextureDesc {
    TextureDesc {
        width: size,
        height: size,
        depth: 1,
        format: format::RGBA8_UNORM_SRGB,
        mipmaps: true,
        levels: 1,
        sampling: Sampling::default(),
    }
}

fn add_light(
    scene: &mut SceneStorage,
    table: &mut LightTable,
    light_kind: u32,
    position: [f32; 3],
    range: f32,
    frame: u32,
) -> (Handle, u32) {
    let object = scene.reserve().unwrap();
    scene.set_position(object, position).unwrap();
    let down = [
        -std::f32::consts::FRAC_1_SQRT_2,
        0.0,
        0.0,
        std::f32::consts::FRAC_1_SQRT_2,
    ];
    scene.set_rotation(object, down).unwrap();
    let shown = flags::VISIBLE | flags::CAST_SHADOWS;
    scene
        .apply_commands(
            &[Command::create(object, Handle::NONE, NO_MESH, shown)],
            frame,
        )
        .unwrap();
    let light = table.create(object, light_kind).unwrap();
    table.set_value(light, value::RANGE, range).unwrap();
    table.set_value(light, value::ANGLE, 0.95).unwrap();
    (object, light)
}

fn place_rows(batches: &mut BatchTable, id: Handle, index: usize, allocated: u32) {
    let batch = batches.get_mut(id).unwrap();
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

impl Fixture {
    /// A small synthetic scene: one lit box and one mapped grid.
    pub fn simple() -> Self {
        let mut renderer = Box::new(GpuDrivenRenderer::new(RendererConfig::default()));
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(16);
        let batches = BatchTable::with_capacity(4);

        let box_mesh = renderer
            .settings_mut()
            .meshes_mut()
            .add(&box_mesh())
            .unwrap()
            + 1;
        let lit = renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::Lit, 0, [1.0, 0.0, 0.0, 1.0])
            .unwrap()
            + 1;

        let grid_mesh = renderer
            .settings_mut()
            .meshes_mut()
            .add(&base_format(grid(2, 2)))
            .unwrap()
            + 1;
        let texture = renderer
            .settings_mut()
            .textures_mut()
            .create(map_desc(MAPPED_SIZE))
            .unwrap();
        renderer
            .settings_mut()
            .textures_mut()
            .set_image(texture, MAPPED_SIZE, MAPPED_SIZE, 0)
            .unwrap();
        let mapped = renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::UnlitMap, 0, [1.0; 4])
            .unwrap();
        renderer
            .settings_mut()
            .materials_mut()
            .set_map(mapped, MapSlot::BaseColor, texture, false)
            .unwrap();
        let mapped = mapped + 1;

        let camera = scene.reserve().unwrap();
        scene.set_position(camera, [0.0, 0.0, 10.0]).unwrap();
        let mut commands = vec![Command::create(
            camera,
            Handle::NONE,
            NO_MESH,
            flags::VISIBLE,
        )];
        for (mesh, material, x) in [(box_mesh, lit, -1.5), (grid_mesh, mapped, 1.5)] {
            let object = scene.reserve().unwrap();
            scene.set_position(object, [x, 0.0, 0.0]).unwrap();
            scene.set_local_radius(object, 1.5).unwrap();
            commands.push(Command::create(object, Handle::NONE, mesh, flags::VISIBLE));
            commands.push(Command::set_material(object, material));
        }
        scene.apply_commands(&commands, 1).unwrap();

        let settings = renderer.settings_mut();
        settings.set_still_enabled(false);
        settings.set_camera(camera, LENS);
        settings.set_sun([-1.0, -2.0, -1.0], [3.0, 3.0, 3.0]);
        settings.set_ambient([0.4, 0.4, 0.4]);

        Self {
            jobs,
            scene,
            batches,
            snapshot: FrameSnapshot::with_capacity(256),
            renderer,
            frame: 1,
            lines: LineStore::default(),
            morphs: MorphWeights::new(),
            light_table: None,
            lights: Vec::new(),
            shadow_lights: Vec::new(),
            canvas: (640, 360),
            images_to_arrive: 1,
        }
    }

    /// Creek's steady scene shape: 26 drawable objects, 41 static instance batches with 5,990
    /// active rows, a sun in two cascades and three hemisphere lights.
    pub fn creek() -> Self {
        let mut renderer = Box::new(GpuDrivenRenderer::new(RendererConfig::default()));
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(128);

        let box_mesh_id = renderer
            .settings_mut()
            .meshes_mut()
            .add(&box_mesh())
            .unwrap()
            + 1;
        let ball_mesh_id = renderer
            .settings_mut()
            .meshes_mut()
            .add(&ball_mesh())
            .unwrap()
            + 1;
        let lit = renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::Lit, 0, [1.0, 0.0, 0.0, 1.0])
            .unwrap()
            + 1;
        let unlit = renderer
            .settings_mut()
            .materials_mut()
            .create(Shading::Unlit, 0, [0.0, 0.0, 1.0, 1.0])
            .unwrap()
            + 1;

        let camera = scene.reserve().unwrap();
        scene.set_position(camera, [0.0, 0.0, 20.0]).unwrap();
        let mut commands = vec![Command::create(
            camera,
            Handle::NONE,
            NO_MESH,
            flags::VISIBLE,
        )];
        for (k, (mesh, material, visible)) in [
            (box_mesh_id, lit, true),
            (box_mesh_id, unlit, true),
            (ball_mesh_id, lit, true),
            (ball_mesh_id, lit, false),
        ]
        .into_iter()
        .enumerate()
        {
            let object = scene.reserve().unwrap();
            scene
                .set_position(object, [k as f32 * 2.0 - 3.0, 0.0, 0.0])
                .unwrap();
            scene.set_local_radius(object, 0.9).unwrap();
            let flag = if visible { flags::VISIBLE } else { 0 };
            commands.push(Command::create(object, Handle::NONE, mesh, flag));
            commands.push(Command::set_material(object, material));
        }
        scene.apply_commands(&commands, 1).unwrap();

        let mut batches = BatchTable::with_capacity(64);
        for (index, &(allocated, active)) in CREEK_BATCHES.iter().enumerate() {
            let id = batches
                .create(allocated, false, false, box_mesh_id, lit, 0.9)
                .unwrap();
            batches
                .get_mut(id)
                .unwrap()
                .set_active_count(active)
                .unwrap();
            place_rows(&mut batches, id, index, allocated);
        }

        for i in 0..17 {
            let angle = i as f32 * 2.399963;
            let radius = 12.0 + i as f32 * 3.5;
            let mesh = renderer
                .settings_mut()
                .meshes_mut()
                .add(&box_mesh())
                .unwrap()
                + 1;
            let material = renderer
                .settings_mut()
                .materials_mut()
                .create(Shading::Lit, 0, [1.0; 4])
                .unwrap()
                + 1;
            let object = scene.reserve().unwrap();
            scene.set_local_radius(object, 1.0).unwrap();
            scene
                .set_position(
                    object,
                    [angle.cos() * radius, (i % 5) as f32, angle.sin() * radius],
                )
                .unwrap();
            scene
                .apply_commands(
                    &[
                        Command::create(object, Handle::NONE, mesh, flags::VISIBLE),
                        Command::set_material(object, material),
                    ],
                    1,
                )
                .unwrap();
        }

        let mut light_table = Some(LightTable::new());
        let table = light_table.as_mut().unwrap();
        let (_object, light) = add_light(
            &mut scene,
            table,
            kind::DIRECTIONAL,
            [0.0, 10.0, 0.0],
            0.0,
            1,
        );
        for (value_kind, amount) in [
            (value::INTENSITY, 1.0),
            (value::SHADOW_CASCADES, 2.0),
            (value::SHADOW_MAP_SIZE, 512.0),
            (value::SHADOW_DISTANCE, 40.0),
        ] {
            table.set_value(light, value_kind, amount).unwrap();
        }
        for _ in 0..3 {
            let object = scene.reserve().unwrap();
            scene.set_position(object, [0.0, 5.0, 0.0]).unwrap();
            scene
                .apply_commands(
                    &[Command::create(
                        object,
                        Handle::NONE,
                        NO_MESH,
                        flags::VISIBLE,
                    )],
                    1,
                )
                .unwrap();
            let row = table.create(object, kind::HEMISPHERE).unwrap();
            table.set_value(row, value::INTENSITY, 1.0).unwrap();
        }

        let settings = renderer.settings_mut();
        settings.set_still_enabled(false);
        settings.set_camera(camera, LENS);
        settings.set_sun([-1.0, -2.0, -1.0], [3.0, 3.0, 3.0]);
        settings.set_ambient([0.4, 0.4, 0.4]);

        Self {
            jobs,
            scene,
            batches,
            snapshot: FrameSnapshot::with_capacity(256),
            renderer,
            frame: 1,
            lines: LineStore::default(),
            morphs: MorphWeights::new(),
            light_table,
            lights: Vec::new(),
            shadow_lights: Vec::new(),
            canvas: (1280, 720),
            images_to_arrive: 0,
        }
    }

    pub fn images_to_arrive(&self) -> u32 {
        self.images_to_arrive
    }

    pub fn arrive_image(&mut self) {
        self.renderer
            .settings_mut()
            .textures_mut()
            .sync(self.images_to_arrive, self.frame - 1);
    }

    pub fn provide_images(&self, mock: &mut MockBackend) {
        for image in 1..=self.images_to_arrive {
            mock.provide_image(image, MAPPED_SIZE, MAPPED_SIZE);
        }
    }

    pub fn record(&mut self, structure_changed: bool) -> Vec<u32> {
        let frame = self.frame;
        let jobs = &self.jobs;
        if frame > 1 {
            self.scene.begin_frame(frame);
        }
        {
            let settings = self.renderer.settings();
            skinning::update_bounds(
                &mut self.scene,
                None,
                &self.morphs,
                settings.meshes(),
                settings.materials(),
                settings.override_material(),
            );
        }
        self.scene.update_transforms(jobs);
        self.batches
            .update(jobs, frame, self.scene.cell_table_mut());
        self.snapshot.record(frame, &self.scene, &self.batches);
        if let Some(table) = self.light_table.as_mut() {
            let parity = self.scene.parity();
            let settings = self.renderer.settings_mut();
            settings.gather_lights(table, &self.scene, parity, self.canvas, frame);
            self.lights.clear();
            self.lights.extend_from_slice(table.visible());
            self.shadow_lights.clear();
            self.shadow_lights.extend_from_slice(table.shadows());
        }
        let input = FrameInput {
            frame,
            scene: &self.scene,
            batches: &self.batches,
            snapshot: &self.snapshot,
            canvas: self.canvas,
            render_scale: RenderScale::FULL,
            structure_changed,
            jobs,
            lines: self.lines.lines(),
            lights: &self.lights,
            shadow_lights: &self.shadow_lights,
            light_table: self.light_table.as_ref(),
            pipelines_built: frame,
            draws: true,
            animations: None,
            morphs: &self.morphs,
        };
        self.renderer.cull(&input).unwrap();
        self.renderer.record(&input).unwrap();
        self.lines.clear();
        self.renderer.list(frame).words().to_vec()
    }
}
