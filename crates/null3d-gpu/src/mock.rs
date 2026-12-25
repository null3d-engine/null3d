//! A backend for tests: it replays draw lists against simple resource tables and reports the first
//! command that a real GPU would reject, or that would draw differently on the two GPU paths. It
//! holds the device to the portable budget, plus the capabilities a test gives it.

use crate::caps::{
    BUDGET, CUBE_TEXTURE_SIZE, Capabilities, Limit, MAX_WORKGROUPS_PER_DIMENSION, OFFSET_ALIGNMENT,
    TEXTURE_3D_SIZE,
};
use crate::drawlist::{
    Command, NO_TARGET, Op, address, buffer_usage, compare, decode, filter, format, groups, layout,
    permutation, resource_kind, sizes, state_flags, template, texture_usage, upload_flags, vertex,
    view,
};
use std::collections::{HashMap, HashSet};

#[derive(Debug, PartialEq, Eq)]
pub enum MockError {
    Decode(String),
    Missing {
        op: Op,
        what: &'static str,
        id: u32,
    },
    OutOfRange {
        op: Op,
        id: u32,
    },
    Unaligned {
        op: Op,
        offset: u32,
    },
    Outside {
        op: Op,
        needs: &'static str,
    },
    NotReady {
        op: Op,
        what: &'static str,
    },
    /// The command breaks a rule of WebGPU, of its compatibility mode or of WebGL2.
    Invalid {
        op: Op,
        rule: &'static str,
    },
    /// A draw binds a group whose layout its pipeline does not bind at that index. WebGPU refuses
    /// the draw when it validates the pipeline's layout against the groups that draw with it.
    WrongGroup {
        op: Op,
        template: u32,
        index: u32,
        layout: u32,
    },
    /// A write or an upload after a command that used the resource in the same submit. WebGPU
    /// would apply the write before that command, and WebGL2 after it.
    WriteAfterUse {
        op: Op,
        what: &'static str,
        id: u32,
    },
    /// A buffer made again or destroyed after a command in the same submit used it. WebGPU
    /// rejects the submit, since the buffer that the command recorded is destroyed.
    DestroyedInUse {
        op: Op,
        id: u32,
    },
    /// A bind group used after a buffer it binds was made again or destroyed. The group still
    /// binds the destroyed buffer, so WebGPU rejects each submit that uses the group.
    StaleGroup {
        op: Op,
        group: u32,
        buffer: u32,
    },
}

/// A texture, as its creation described it.
#[derive(Clone, Copy, Debug)]
struct Texture {
    width: u32,
    height: u32,
    /// Its array layers, its faces, or its depth for a 3D texture.
    layers: u32,
    mips: u32,
    format: u32,
    usage: u32,
    samples: u32,
    /// The view dimension that bind groups see it as.
    binding_view: u32,
}

/// A view of one mip level and one layer of a texture: the texture, the generation it had when
/// the view was made, and the level, which sets the view's size.
#[derive(Clone, Copy, Debug)]
struct View {
    texture: u32,
    generation: u32,
    level: u32,
}

/// The open render pass: the size of its targets, the textures it draws into, and the formats and
/// sample count that its pipelines and bundles must have.
#[derive(Clone, Copy, Debug)]
struct Pass {
    width: u32,
    height: u32,
    targets: [Option<u32>; 4],
    formats: Formats,
}

/// The color format, the depth format (`NONE` for none), the sample count and the second color
/// format (`NONE` for none) of a render pass's targets, which a pipeline or a bundle that draws in
/// it must share. Only the weighted layer's pipelines draw into a second color target, of
/// `format::R16_FLOAT` (`template::draws_two_targets`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Formats {
    color: u32,
    depth: u32,
    samples: u32,
    second: u32,
}

/// The bind group indices whose bound group the mock checks. WebGPU allows a pipeline four groups,
/// and the WebGL2 path binds a decal's scene depth at a fifth.
const BOUND_SLOTS: usize = 8;

/// The index of the maps group on WebGPU, after the frame group.
const WEBGPU_MAPS: usize = 1;

/// True for the engine templates whose page layouts hold a material's maps group, which a build
/// with parallax lays out in its parallax form.
const fn binds_material_maps(template: u32) -> bool {
    matches!(
        template,
        template::INSTANCED_STANDARD_MAPS
            | template::SUBSURFACE_MAPS
            | template::PICK_MAPS
            | template::MOMENT_STANDARD_MAPS
            | template::DECAL_MAPS
            | template::LIGHT_MAP_VIEW_MAPS
            | template::DEBUG_LIT_CHANNEL_MAPS
    )
}

/// A render pipeline: the template its groups come from, and the formats it draws into.
#[derive(Clone, Copy, Debug)]
struct RenderPipeline {
    /// The template the pipeline was made from.
    template: u32,
    formats: Formats,
    /// True when the pipeline writes no color: its fragment stage has no output, so the pass's
    /// color target, or its absence, does not apply to it.
    ignores_color: bool,
    /// True when its permutation has [`permutation::PARALLAX`]. WebGPU then lays out its frame
    /// group and its maps group in their parallax forms, and every other build in the plain forms.
    parallax: bool,
}

/// A bind group: the layout it was made with, the buffers and textures it binds, and the
/// generation that each buffer had when the group was made.
#[derive(Clone, Debug)]
struct BindGroup {
    layout: u32,
    resources: Vec<Resource>,
    buffers: Vec<(u32, u32)>,
}

/// A render target of a pass: the texture it draws into, and what the pass checks it against.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Target {
    /// The texture id, or `None` for the canvas.
    texture: Option<u32>,
    width: u32,
    height: u32,
    format: u32,
    samples: u32,
}

/// A GPU resource that a write can reach, for the check of writes after use.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Resource {
    Buffer(u32),
    Texture(u32),
}

/// What a bundle's command uses: a resource, or a bind group by id. The backends replay a bundle's
/// commands and look its bind groups up by id when it runs, so a group made again after the bundle
/// was recorded binds its new resources there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BundleUse {
    Resource(Resource),
    Group(u32),
}

/// Where a copy or a write starts: a texture, a mip level, and the first texel and layer.
#[derive(Clone, Copy, Debug)]
struct Location {
    texture: u32,
    level: u32,
    x: u32,
    y: u32,
    layer: u32,
}

impl Location {
    fn read(words: &[u32]) -> Self {
        Self {
            texture: words[0],
            level: words[1],
            x: words[2],
            y: words[3],
            layer: words[4],
        }
    }
}

/// A buffer, as its creation described it.
#[derive(Clone, Copy, Debug)]
struct Buffer {
    size: u32,
    usage: u32,
}

/// The formats that `UploadImage` writes on both paths.
const IMAGE_FORMATS: [u32; 4] = [
    format::RGBA8_UNORM,
    format::RGBA8_UNORM_SRGB,
    format::RGBA16_FLOAT,
    format::RGBA32_FLOAT,
];

/// The formats that `CopyTextureToBuffer` copies as the same bytes on both paths: WebGL2 reads
/// them with `readPixels`, whose required format and type give WebGPU's texel layout for these.
const READBACK_FORMATS: [u32; 2] = [format::RGBA8_UNORM, format::RGBA32_UINT];

/// WebGPU's alignment of a texture-to-buffer copy's bytes per row, which the draw list also asks of
/// its buffer offset.
const COPY_ROW_ALIGNMENT: u32 = 256;

/// True when `length` bytes from `offset` fit in `size`, without the overflow of a `u32` sum.
fn fits(offset: u32, length: u32, size: u32) -> bool {
    u64::from(offset) + u64::from(length) <= u64::from(size)
}

/// One command that a replay carried out, after validation. The commands of a bundle appear at the
/// point where the bundle runs, in the order the bundle recorded them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MockTrace {
    pub op: Op,
    pub operands: Vec<u32>,
}

#[derive(Default)]
pub struct MockBackend {
    /// What the device offers beyond the portable budget.
    caps: Capabilities,
    buffers: HashMap<u32, Buffer>,
    /// How many times each buffer id was made or destroyed, so a bind group can tell that a
    /// buffer it binds is gone.
    buffer_generations: HashMap<u32, u32>,
    /// The buffers whose `ReadBuffer` has not finished: no command may use them until the thread
    /// that draws raises the read's slot, which [`MockBackend::finish_reads`] stands for.
    reading: HashSet<u32>,
    /// True while a list replays as a capture replays it, which leaves out its reads.
    capturing: bool,
    textures: HashMap<u32, Texture>,
    views: HashMap<u32, View>,
    /// The texture that each bind view of a layer range names, by the view's id.
    bind_views: HashMap<u32, u32>,
    /// How many times each texture id was made or released, so a view can tell that its texture
    /// is gone.
    generations: HashMap<u32, u32>,
    samplers: HashSet<u32>,
    /// Width and height of each image a test provided.
    images: HashMap<u32, (u32, u32)>,
    /// The ids of the texture generators a test provided, which share the images' ids.
    generators: HashSet<u32>,
    /// Each render pipeline, with the groups of its template and the formats it draws into.
    render_pipelines: HashMap<u32, RenderPipeline>,
    /// Each compute pipeline, with the template that sets its groups.
    compute_pipelines: HashMap<u32, u32>,
    /// The buffers and textures of each bind group, and the layout it was made with.
    bind_groups: HashMap<u32, BindGroup>,
    /// The buffers and textures that each bundle's commands use, and the formats it draws into.
    bundles: HashMap<u32, (Vec<BundleUse>, Formats)>,
    /// The formats of the bundle being recorded.
    bundle_formats: Option<Formats>,
    /// The open render pass, or `None` outside one. A pass into the canvas before any
    /// `ResizeCanvas` has an unknown size, which nothing is checked against.
    pass: Option<Pass>,
    in_compute_pass: bool,
    /// The bundle being recorded, and what its commands use.
    recording: Option<(u32, Vec<BundleUse>)>,
    canvas: Option<(u32, u32)>,
    pipeline_set: bool,
    /// The pipeline that the last `SetPipeline` or `SetComputePipeline` bound, or 0 for none: the
    /// pipeline whose groups a draw is checked against. A pass and a bundle each set their own.
    current_pipeline: u32,
    /// True while the pipeline that draws is a compute pipeline.
    pipeline_is_compute: bool,
    /// The layout of the group bound at each index, or `None` where none is bound.
    bound: [Option<u32>; BOUND_SLOTS],
    vertex_buffer_set: bool,
    index_buffer_set: bool,
    /// The resources that commands used since the last submit.
    used: HashSet<Resource>,
    /// The buffers that commands recorded for the GPU used since the last submit. A read is not
    /// one: the backends drop a buffer's read before they destroy it.
    recorded: HashSet<u32>,
    pub draws: u32,
    pub dispatches: u32,
    pub submits: u32,
    /// True while the backend records the commands that a replay carries out.
    trace_enabled: bool,
    /// The commands that the replay carried out, with each bundle's commands at its executions.
    trace: Vec<MockTrace>,
    /// The commands of the bundle that is being recorded.
    recording_trace: Vec<MockTrace>,
    /// The id of the bundle that is being recorded for the trace.
    bundle_trace_id: u32,
    /// Each recorded bundle's commands, for the trace.
    bundle_traces: HashMap<u32, Vec<MockTrace>>,
}

fn missing(op: Op, what: &'static str, id: u32) -> MockError {
    MockError::Missing { op, what, id }
}

fn invalid(op: Op, rule: &'static str) -> MockError {
    MockError::Invalid { op, rule }
}

/// Fails with `rule` unless `holds`.
fn check(holds: bool, op: Op, rule: &'static str) -> Result<(), MockError> {
    if holds {
        Ok(())
    } else {
        Err(invalid(op, rule))
    }
}

/// The size of a mip level.
fn level_size(size: u32, level: u32) -> u32 {
    format::level_size(size, level)
}

impl MockBackend {
    /// A backend whose device offers `caps` beyond the portable budget.
    pub fn with_capabilities(caps: Capabilities) -> Self {
        Self {
            caps,
            ..Self::default()
        }
    }

    /// Gives the backend an image of `width` x `height` pixels to upload, as the page gives the
    /// real backends image bitmaps.
    pub fn provide_image(&mut self, id: u32, width: u32, height: u32) {
        self.images.insert(id, (width, height));
    }

    /// Gives the backend a texture generator under an image id, as the thread that draws holds a
    /// generator once its code has loaded.
    pub fn provide_generator(&mut self, id: u32) {
        self.generators.insert(id);
    }

    /// Finishes every read in flight, as the thread that draws does when it raises their slots.
    pub fn finish_reads(&mut self) {
        self.reading.clear();
    }

    /// Replays a list again as a capture does, while the reads of its first replay may still wait.
    /// The WebGPU backend then leaves out every command that would touch a buffer that a read
    /// maps: the creation of a buffer that exists, the copies into a buffer that a read maps, and
    /// the reads themselves.
    pub fn replay_capture(&mut self, words: &[u32]) -> Result<(), MockError> {
        self.capturing = true;
        let replayed = self.replay(words);
        self.capturing = false;
        replayed
    }

    /// Sets whether a replay records the commands that it carries out. A trace starts empty.
    pub fn trace_enabled(&mut self, enabled: bool) {
        self.trace_enabled = enabled;
        if !enabled {
            self.trace.clear();
            self.recording_trace.clear();
            self.bundle_traces.clear();
        }
    }

    /// The commands recorded since tracing started or was cleared.
    pub fn trace(&self) -> &[MockTrace] {
        &self.trace
    }

    /// Clears the recorded commands, keeping tracing on.
    pub fn clear_trace(&mut self) {
        self.trace.clear();
        self.recording_trace.clear();
    }

    /// True when a capture's replay leaves out the command.
    fn capture_skips(&self, op: Op, o: &[u32]) -> bool {
        match op {
            Op::CreateBuffer => self.buffers.contains_key(&o[0]),
            Op::CopyTextureToBuffer | Op::ReadBuffer => true,
            Op::CopyBufferToBuffer => self
                .buffers
                .get(&o[2])
                .is_some_and(|buffer| buffer.usage & buffer_usage::MAP_READ != 0),
            _ => false,
        }
    }

    pub fn replay(&mut self, words: &[u32]) -> Result<(), MockError> {
        for command in decode(words) {
            let command = command.map_err(|e| MockError::Decode(format!("{e:?}")))?;
            self.execute(command)?;
        }
        Ok(())
    }

    fn require(set: bool, op: Op, what: &'static str, id: u32) -> Result<(), MockError> {
        if set {
            Ok(())
        } else {
            Err(missing(op, what, id))
        }
    }

    /// Fails when a vertex or index buffer's range passes the buffer's end, or does not start and
    /// end on a whole 32-bit value.
    fn check_vertex_range(&self, op: Op, id: u32, offset: u32, size: u32) -> Result<(), MockError> {
        let buffer = self
            .buffers
            .get(&id)
            .ok_or_else(|| missing(op, "buffer", id))?;
        check(
            offset.is_multiple_of(4),
            op,
            "a vertex or index range starts on a 32-bit value",
        )?;
        check(
            size.is_multiple_of(4),
            op,
            "a vertex or index range holds whole 32-bit values",
        )?;
        check(
            if size == 0 {
                offset <= buffer.size
            } else {
                fits(offset, size, buffer.size)
            },
            op,
            "a vertex or index range passes the buffer's end",
        )
    }

    fn in_draw_scope(&self) -> bool {
        self.pass.is_some() || self.recording.is_some()
    }

    /// Fails unless no pass or bundle is open, as encoder commands and submits need.
    fn outside_passes(&self, op: Op) -> Result<(), MockError> {
        if self.in_draw_scope() || self.in_compute_pass {
            return Err(MockError::Outside {
                op,
                needs: "no open pass or bundle",
            });
        }
        Ok(())
    }

    /// Notes that a command used a resource: at once, or when its bundle runs.
    fn use_resource(&mut self, resource: Resource) {
        match &mut self.recording {
            Some((_, uses)) => uses.push(BundleUse::Resource(resource)),
            None => {
                self.used.insert(resource);
                if let Resource::Buffer(id) = resource {
                    self.recorded.insert(id);
                }
            }
        }
    }

    /// Notes a resource that a bind group or a bundle reads. The open render pass must not draw
    /// into it: WebGPU rejects that, and WebGL2 calls it a feedback loop.
    fn read_resource(&mut self, op: Op, resource: Resource) -> Result<(), MockError> {
        if let (Resource::Texture(id), Some(pass)) = (resource, self.pass) {
            check(
                !pass.targets.contains(&Some(id)),
                op,
                "a pass cannot read a texture that it draws into",
            )?;
        }
        self.use_resource(resource);
        Ok(())
    }

    /// Fails when a command in this submit already used the resource that `op` writes.
    fn write(&self, op: Op, resource: Resource) -> Result<(), MockError> {
        if !self.used.contains(&resource) {
            return Ok(());
        }
        let (what, id) = match resource {
            Resource::Buffer(id) => ("buffer", id),
            Resource::Texture(id) => ("texture", id),
        };
        Err(MockError::WriteAfterUse { op, what, id })
    }

    /// Starts a new generation of a buffer id that is made again or destroyed. Fails when a
    /// command in this submit used the buffer that the id named.
    fn replace_buffer(&mut self, op: Op, id: u32) -> Result<(), MockError> {
        if self.buffers.contains_key(&id) && self.recorded.contains(&id) {
            return Err(MockError::DestroyedInUse { op, id });
        }
        *self.buffer_generations.entry(id).or_default() += 1;
        Ok(())
    }

    /// The resources of a bind group that a command uses. Fails when a buffer it binds was made
    /// again or destroyed after the group.
    fn group_resources(&self, op: Op, id: u32) -> Result<Vec<Resource>, MockError> {
        let group = self
            .bind_groups
            .get(&id)
            .ok_or(missing(op, "bind group", id))?;
        if let Some(&(buffer, _)) = group.buffers.iter().find(|&&(buffer, generation)| {
            self.buffer_generations
                .get(&buffer)
                .copied()
                .unwrap_or_default()
                != generation
        }) {
            return Err(MockError::StaleGroup {
                op,
                group: id,
                buffer,
            });
        }
        Ok(group.resources.clone())
    }

    /// A buffer by id. A buffer whose read is in flight fails: WebGPU is mapping it, and a write
    /// or a copy would change the bytes that the read delivers.
    fn buffer(&self, op: Op, id: u32) -> Result<Buffer, MockError> {
        let buffer = *self.buffers.get(&id).ok_or(missing(op, "buffer", id))?;
        check(
            !self.reading.contains(&id),
            op,
            "a buffer waits until its read's slot rises before another command uses it",
        )?;
        Ok(buffer)
    }

    fn texture(&self, op: Op, id: u32) -> Result<Texture, MockError> {
        if self.views.contains_key(&id) {
            return Err(invalid(
                op,
                "a view is only a render target: copies, writes and bind groups name the texture",
            ));
        }
        self.textures
            .get(&id)
            .copied()
            .ok_or(missing(op, "texture", id))
    }

    /// Checks that a box of texels fits its texture, and returns the texture.
    fn texel_box(
        &self,
        op: Op,
        at: Location,
        width: u32,
        height: u32,
        layers: u32,
    ) -> Result<Texture, MockError> {
        let texture = self.texture(op, at.texture)?;
        check(
            texture.samples == 1,
            op,
            "multisampled textures do not copy",
        )?;
        let fits = at.level < texture.mips
            && width > 0
            && height > 0
            && layers > 0
            && fits(at.x, width, level_size(texture.width, at.level))
            && fits(at.y, height, level_size(texture.height, at.level))
            && fits(
                at.layer,
                layers,
                view::level_layers(texture.binding_view, texture.layers, at.level),
            );
        if !fits {
            return Err(MockError::OutOfRange { op, id: at.texture });
        }
        Ok(texture)
    }

    /// A render target by id: the canvas for 0, a texture of one layer and one mip level, or a
    /// view of a texture that still exists.
    fn target(&self, op: Op, id: u32) -> Result<Target, MockError> {
        if id == 0 {
            let (width, height) = self.canvas.unwrap_or((u32::MAX, u32::MAX));
            return Ok(Target {
                texture: None,
                width,
                height,
                format: format::CANVAS,
                samples: 1,
            });
        }
        let (texture_id, texture, level) = match self.views.get(&id) {
            Some(view) => {
                let texture = self
                    .textures
                    .get(&view.texture)
                    .filter(|_| self.generations.get(&view.texture) == Some(&view.generation))
                    .ok_or(invalid(
                        op,
                        "a view outlived its texture: make the view again after the texture",
                    ))?;
                (view.texture, *texture, view.level)
            }
            None => {
                let texture = *self
                    .textures
                    .get(&id)
                    .ok_or(missing(op, "render target", id))?;
                check(
                    texture.layers == 1 && texture.mips == 1,
                    op,
                    "a render target has one layer and one mip level: draw into a view of one",
                )?;
                (id, texture, 0)
            }
        };
        check(
            texture.usage & texture_usage::RENDER_ATTACHMENT != 0,
            op,
            "a render target needs RENDER_ATTACHMENT usage",
        )?;
        Ok(Target {
            texture: Some(texture_id),
            width: level_size(texture.width, level),
            height: level_size(texture.height, level),
            format: texture.format,
            samples: texture.samples,
        })
    }

    /// Fails unless a rectangle fits the open render pass's targets.
    fn in_pass_rectangle(&self, op: Op, rectangle: &[u32]) -> Result<(), MockError> {
        let Some(Pass { width, height, .. }) = self.pass else {
            return Err(MockError::Outside {
                op,
                needs: "a render pass (bundles keep the pass's rectangles)",
            });
        };
        let [x, y, w, h] = [rectangle[0], rectangle[1], rectangle[2], rectangle[3]];
        if x.checked_add(w).is_none_or(|right| right > width)
            || y.checked_add(h).is_none_or(|bottom| bottom > height)
        {
            return Err(MockError::OutOfRange { op, id: 0 });
        }
        Ok(())
    }

    fn create_texture(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        let texture = Texture {
            width: o[1],
            height: o[2],
            layers: o[3],
            format: o[4],
            usage: o[5],
            samples: o[6],
            mips: o[7],
            binding_view: o[8],
        };
        let binding_view = texture.binding_view;
        let volume = binding_view == view::D3;
        let mut largest = texture.width.max(texture.height).max(1);
        if volume {
            largest = largest.max(texture.layers);
        }
        let most_mips = u32::BITS - largest.leading_zeros();
        let size_limit = BUDGET[Limit::TextureDimension2D as usize];
        let layer_limit = BUDGET[Limit::TextureArrayLayers as usize];
        check(
            (1..=size_limit).contains(&texture.width)
                && (1..=size_limit).contains(&texture.height)
                && (1..=layer_limit).contains(&texture.layers)
                && (1..=most_mips).contains(&texture.mips),
            op,
            "a texture's size, layers and mip levels must be at least 1 and within the portable budget",
        )?;
        check(
            texture.format != format::NONE && format::is_known(texture.format),
            op,
            "unknown texture format",
        )?;
        if format::is_compressed(texture.format) {
            check(
                self.caps.contains(format::capability(texture.format)),
                op,
                "a compressed format needs its family's capability",
            )?;
            let block = format::block_size(texture.format);
            check(
                texture.width.is_multiple_of(block) && texture.height.is_multiple_of(block),
                op,
                "WebGPU makes compressed textures of whole blocks only",
            )?;
            check(
                texture.usage & (texture_usage::RENDER_ATTACHMENT | texture_usage::STORAGE_BINDING)
                    == 0
                    && texture.samples == 1,
                op,
                "a compressed texture is never drawn into or multisampled",
            )?;
        }
        check(
            texture.format != format::BGRA8_UNORM,
            op,
            "WebGL2 has no BGRA texture: use CANVAS or RGBA8_UNORM",
        )?;
        match binding_view {
            view::D2 => check(
                texture.layers == 1,
                op,
                "a texture that bind groups see as 2d has one layer",
            )?,
            view::D2_ARRAY => {}
            view::CUBE => check(
                texture.layers == view::CUBE_FACES
                    && texture.width == texture.height
                    && texture.width <= CUBE_TEXTURE_SIZE,
                op,
                "a cube texture has 6 square faces of at most 2,048 texels a side, WebGL2's least",
            )?,
            view::D3 => {
                check(
                    texture.width <= TEXTURE_3D_SIZE
                        && texture.height <= TEXTURE_3D_SIZE
                        && texture.layers <= TEXTURE_3D_SIZE,
                    op,
                    "a 3D texture is at most 256 texels on each side, WebGL2's least",
                )?;
                check(
                    !format::is_compressed(texture.format) && !format::is_depth(texture.format),
                    op,
                    "a 3D texture has an uncompressed color format",
                )?;
                check(
                    texture.usage
                        & (texture_usage::RENDER_ATTACHMENT | texture_usage::STORAGE_BINDING)
                        == 0
                        && texture.samples == 1,
                    op,
                    "a 3D texture gets its texels from writes and copies, never from drawing",
                )?;
            }
            _ => return Err(invalid(op, "unknown binding view")),
        }
        check(
            texture.format != format::RGB9E5_UFLOAT
                || texture.usage
                    & (texture_usage::RENDER_ATTACHMENT | texture_usage::STORAGE_BINDING)
                    == 0,
            op,
            "no path draws into rgb9e5ufloat",
        )?;
        let rg11b10 = self.caps.contains(Capabilities::RG11B10_RENDERABLE);
        check(
            texture.format != format::RG11B10_UFLOAT
                || texture.usage & texture_usage::RENDER_ATTACHMENT == 0
                || rg11b10,
            op,
            "drawing into rg11b10ufloat needs its capability",
        )?;
        let transient = texture.usage & texture_usage::TRANSIENT_ATTACHMENT != 0;
        check(
            !transient
                || (self.caps.contains(Capabilities::TRANSIENT_ATTACHMENTS)
                    && texture.usage
                        == texture_usage::RENDER_ATTACHMENT | texture_usage::TRANSIENT_ATTACHMENT),
            op,
            "a transient attachment needs its capability, and no usage but RENDER_ATTACHMENT",
        )?;
        match texture.samples {
            1 => {}
            4 => {
                // A depth pyramid reads a multisampled depth target with textureLoad; no bind group
                // reads multisampled color, which passes sample through its resolve.
                check(
                    texture.layers == 1
                        && texture.mips == 1
                        && texture.usage & texture_usage::RENDER_ATTACHMENT != 0
                        && (texture.usage & texture_usage::TEXTURE_BINDING == 0
                            || format::is_depth(texture.format)),
                    op,
                    "a multisampled texture is a render target of one layer and one mip level, which only a depth target's bind group reads",
                )?;
                let float16 = matches!(texture.format, format::RGBA16_FLOAT | format::RG16_FLOAT)
                    && self.caps.contains(Capabilities::MSAA_FLOAT16);
                let small_float = texture.format == format::RG11B10_UFLOAT && rg11b10;
                check(
                    float16
                        || small_float
                        || matches!(
                            texture.format,
                            format::CANVAS
                                | format::RGBA8_UNORM
                                | format::RGBA8_UNORM_SRGB
                                | format::DEPTH24_PLUS
                                | format::DEPTH32_FLOAT
                        ),
                    op,
                    "this format cannot be multisampled on every device",
                )?;
            }
            _ => return Err(invalid(op, "the sample count is 1 or 4")),
        }
        self.views.remove(&o[0]);
        self.textures.insert(o[0], texture);
        *self.generations.entry(o[0]).or_default() += 1;
        Ok(())
    }

    fn create_view(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        let texture = self.texture(op, o[1])?;
        if o[2] >= texture.mips || o[3] >= texture.layers {
            return Err(MockError::OutOfRange { op, id: o[1] });
        }
        check(
            texture.usage & texture_usage::RENDER_ATTACHMENT != 0,
            op,
            "a view is a render target, so its texture needs RENDER_ATTACHMENT usage",
        )?;
        let view = View {
            texture: o[1],
            generation: self.generations.get(&o[1]).copied().unwrap_or_default(),
            level: o[2],
        };
        self.textures.remove(&o[0]);
        self.views.insert(o[0], view);
        *self.generations.entry(o[0]).or_default() += 1;
        Ok(())
    }

    /// Names a range of one texture's array layers, which a bind group binds as the texture.
    fn create_bind_view(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        let texture = self.texture(op, o[1])?;
        check(
            o[3] >= 1 && o[2] + o[3] <= texture.layers,
            op,
            "a bind view names layers inside its texture",
        )?;
        self.bind_views.insert(o[0], o[1]);
        Ok(())
    }

    fn write_texture(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        let at = Location::read(o);
        let texture = self.texel_box(op, at, o[5], o[6], o[7])?;
        check(
            texture.usage & texture_usage::COPY_DST != 0,
            op,
            "a written texture needs COPY_DST usage",
        )?;
        let block_bytes = format::block_bytes(texture.format);
        check(
            block_bytes > 0 && !format::is_depth(texture.format),
            op,
            "depth textures take no writes",
        )?;
        // A box of blocks starts on a block, and covers whole blocks or reaches the level's edge.
        let block = format::block_size(texture.format);
        let whole = |start: u32, size: u32, edge: u32| {
            start.is_multiple_of(block) && (size.is_multiple_of(block) || start + size == edge)
        };
        check(
            whole(at.x, o[5], level_size(texture.width, at.level))
                && whole(at.y, o[6], level_size(texture.height, at.level)),
            op,
            "a write of compressed texels covers whole blocks, or blocks cut by the level's edge",
        )?;
        let blocks = o[5].div_ceil(block) * o[6].div_ceil(block) * o[7];
        check(
            o[9] == blocks * block_bytes,
            op,
            "the byte length must match the box, in tightly packed rows of blocks",
        )?;
        self.write(op, Resource::Texture(at.texture))
    }

    fn upload_image(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        let at = Location::read(o);
        let (width, height, image, flags) = (o[5], o[6], o[7], o[8]);
        let (source_x, source_y) = (o[9], o[10]);
        let texture = self.texel_box(op, at, width, height, 1)?;
        let usage = texture_usage::COPY_DST | texture_usage::RENDER_ATTACHMENT;
        check(
            texture.usage & usage == usage,
            op,
            "an image upload needs COPY_DST and RENDER_ATTACHMENT usage",
        )?;
        check(
            IMAGE_FORMATS.contains(&texture.format),
            op,
            "images upload into RGBA8, sRGB RGBA8 and float RGBA textures",
        )?;
        check(
            texture.binding_view != view::D3,
            op,
            "WebGPU copies images into 2D textures only, so a 3D texture takes writes",
        )?;
        check(
            flags & !(upload_flags::PREMULTIPLIED_ALPHA | upload_flags::RELEASE) == 0,
            op,
            "unknown upload flags",
        )?;
        let &(image_width, image_height) =
            self.images.get(&image).ok_or(missing(op, "image", image))?;
        let right = source_x.checked_add(width);
        let bottom = source_y.checked_add(height);
        if right.is_none_or(|r| r > image_width) || bottom.is_none_or(|b| b > image_height) {
            return Err(MockError::OutOfRange { op, id: image });
        }
        self.write(op, Resource::Texture(at.texture))?;
        if flags & upload_flags::RELEASE != 0 {
            self.images.remove(&image);
        }
        Ok(())
    }

    fn copy_texture(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        let (source, destination) = (Location::read(&o[0..5]), Location::read(&o[5..10]));
        let (width, height, layers) = (o[10], o[11], o[12]);
        let from = self.texel_box(op, source, width, height, layers)?;
        let to = self.texel_box(op, destination, width, height, layers)?;
        check(
            from.usage & texture_usage::COPY_SRC != 0 && to.usage & texture_usage::COPY_DST != 0,
            op,
            "a copy reads a texture with COPY_SRC usage into one with COPY_DST usage",
        )?;
        check(
            from.format == to.format,
            op,
            "a copy keeps the format: compatibility mode cannot reinterpret texels",
        )?;
        check(
            !format::is_depth(from.format),
            op,
            "depth textures do not copy, because WebGL2 cannot copy them",
        )?;
        check(
            !format::is_compressed(from.format),
            op,
            "compressed textures do not copy, because compatibility mode cannot copy them",
        )?;
        check(
            from.format != format::RGB9E5_UFLOAT,
            op,
            "rgb9e5ufloat does not copy, because WebGL2 copies through a framebuffer that cannot hold it",
        )?;
        let overlaps = source.texture == destination.texture
            && source.level == destination.level
            && source.layer < destination.layer + layers
            && destination.layer < source.layer + layers;
        check(
            !overlaps,
            op,
            "a copy within one texture reads and writes different layers or mip levels",
        )?;
        self.use_resource(Resource::Texture(source.texture));
        self.use_resource(Resource::Texture(destination.texture));
        Ok(())
    }

    /// Checks a copy of a box of texels into a buffer that a read then maps, against WebGPU's
    /// rules for the copy and the read, and the formats that WebGL2's `readPixels` copies alike.
    fn copy_texture_to_buffer(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        check(o.len() == 11, op, "a texture-to-buffer copy takes 11 words")?;
        let source = Location::read(&o[0..5]);
        let (id, offset, bytes_per_row, rows_per_image, width, height) =
            (o[5], o[6], o[7], o[8], o[9], o[10]);
        let from = self.texel_box(op, source, width, height, 1)?;
        check(
            from.usage & texture_usage::COPY_SRC != 0,
            op,
            "a copy reads a texture with COPY_SRC usage",
        )?;
        check(
            READBACK_FORMATS.contains(&from.format),
            op,
            "a copy into a buffer reads an RGBA8_UNORM or RGBA32_UINT texture, which both paths copy as the same bytes",
        )?;
        let buffer = self.buffer(op, id)?;
        check(
            buffer.usage & buffer_usage::COPY_DST != 0,
            op,
            "a copy writes a buffer with COPY_DST usage",
        )?;
        for aligned in [offset, bytes_per_row] {
            if aligned % COPY_ROW_ALIGNMENT != 0 {
                return Err(MockError::Unaligned {
                    op,
                    offset: aligned,
                });
            }
        }
        let row = u64::from(width) * u64::from(format::block_bytes(from.format));
        check(
            u64::from(bytes_per_row) >= row && rows_per_image >= height,
            op,
            "a copy's rows hold its width, and its rows per image its height",
        )?;
        // WebGPU's rule: every row but the last takes the bytes per row, and the last its texels.
        let end = u64::from(offset) + u64::from(bytes_per_row) * u64::from(height - 1) + row;
        if end > u64::from(buffer.size) {
            return Err(MockError::OutOfRange { op, id });
        }
        self.use_resource(Resource::Texture(source.texture));
        self.use_resource(Resource::Buffer(id));
        Ok(())
    }

    /// Makes the mip levels of one layer, in render passes on WebGPU and blits on WebGL2: the
    /// texture must be an array that both paths can draw into and filter.
    fn generate_mipmaps(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        let texture = self.texture(op, o[0])?;
        let usage = texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT;
        check(
            texture.usage & usage == usage,
            op,
            "a texture whose mip levels are made needs TEXTURE_BINDING and RENDER_ATTACHMENT usage",
        )?;
        check(
            texture.binding_view == view::D2_ARRAY && texture.samples == 1,
            op,
            "mip levels are made for 2d-array textures of one sample",
        )?;
        check(
            format::draws_mipmaps(texture.format),
            op,
            "mip levels are made for RGBA8, sRGB RGBA8 and the HDR targets' textures",
        )?;
        check(
            texture.mips > 1,
            op,
            "the texture has more than one mip level",
        )?;
        if o[1] >= texture.layers {
            return Err(MockError::OutOfRange { op, id: o[0] });
        }
        self.use_resource(Resource::Texture(o[0]));
        Ok(())
    }

    fn copy_into_image(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        check(o.len() == 6, op, "a copy into an image takes 6 words")?;
        let source = self.texture(op, o[0])?;
        let destination = self.texture(op, o[2])?;
        check(
            source.binding_view == view::D2_ARRAY,
            op,
            "a copy into an image reads a 2d-array texture",
        )?;
        check(
            source.usage & texture_usage::TEXTURE_BINDING != 0,
            op,
            "a copy into an image reads a texture with TEXTURE_BINDING usage",
        )?;
        let usage = texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT;
        check(
            destination.usage & usage == usage,
            op,
            "a copy into an image writes a texture with TEXTURE_BINDING and RENDER_ATTACHMENT usage",
        )?;
        check(
            destination.binding_view == view::D2_ARRAY && destination.samples == 1,
            op,
            "a copy into an image writes a 2d-array texture of one sample",
        )?;
        check(
            format::draws_mipmaps(destination.format),
            op,
            "a copy into an image writes a texture whose format draws mip levels",
        )?;
        let (source_layer, destination_layer) = (o[1], o[3]);
        let (size, levels) = (o[4], o[5]);
        if source_layer >= source.layers
            || destination_layer >= destination.layers
            || size > destination.width
            || size > destination.height
            || levels == 0
            || levels > destination.mips
        {
            return Err(MockError::OutOfRange { op, id: o[2] });
        }
        self.use_resource(Resource::Texture(o[0]));
        self.use_resource(Resource::Texture(o[2]));
        Ok(())
    }

    fn generate_texture(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        let texture = self.texture(op, o[0])?;
        check(
            texture.binding_view == view::CUBE && texture.format == format::RGB9E5_UFLOAT,
            op,
            "generators fill cube textures of RGB9E5_UFLOAT",
        )?;
        check(
            texture.usage & texture_usage::COPY_DST != 0,
            op,
            "a texture that a generator fills needs COPY_DST usage",
        )?;
        if !self.generators.contains(&o[1]) {
            return Err(missing(op, "generator", o[1]));
        }
        self.use_resource(Resource::Texture(o[0]));
        Ok(())
    }

    fn probe_filter(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        check(o.len() == 10, op, "a probe's filter takes 10 words")?;
        let drawn = texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING;
        let probes = self.texture(op, o[0])?;
        let chain = self.texture(op, o[1])?;
        for texture in [probes, chain] {
            check(
                texture.format == format::RGBA16_FLOAT && texture.usage & drawn == drawn,
                op,
                "a probe's textures are RGBA16_FLOAT that passes draw into and bind",
            )?;
        }
        check(
            o[2] < probes.layers,
            op,
            "the probe's layer lies in the probes texture",
        )?;
        check(chain.layers == 6, op, "the chain holds six faces")?;
        if !self.generators.contains(&o[3]) {
            return Err(missing(op, "generator", o[3]));
        }
        for &face in &o[4..10] {
            self.texture(op, face)?;
            self.use_resource(Resource::Texture(face));
        }
        self.use_resource(Resource::Texture(o[0]));
        self.use_resource(Resource::Texture(o[1]));
        Ok(())
    }

    fn create_sampler(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        check(
            o[1..4].iter().all(|&mode| mode <= address::MIRROR_REPEAT),
            op,
            "unknown address mode",
        )?;
        check(
            o[4..7].iter().all(|&mode| mode <= filter::LINEAR),
            op,
            "unknown filter",
        )?;
        let (lod_min, lod_max) = (f32::from_bits(o[7]), f32::from_bits(o[8]));
        check(
            lod_min >= 0.0 && lod_max >= lod_min,
            op,
            "the lod clamps need 0 <= min <= max",
        )?;
        check(o[9] <= compare::ALWAYS, op, "unknown compare function")?;
        check(o[10] >= 1, op, "the anisotropy is at least 1")?;
        check(
            o[10] == 1 || o[4..7].iter().all(|&mode| mode == filter::LINEAR),
            op,
            "anisotropy needs every filter linear",
        )?;
        self.samplers.insert(o[0]);
        Ok(())
    }

    fn create_bind_group(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        let mut resources = Vec::new();
        let mut buffers = Vec::new();
        // Only the group's own entries: the operands may hold a spare word or more after them.
        let count = o[2] as usize;
        for entry in o[3..3 + 5 * count].chunks(5) {
            let id = entry[2];
            match entry[1] {
                resource_kind::BUFFER => {
                    let buffer = self
                        .buffers
                        .get(&id)
                        .ok_or_else(|| missing(op, "buffer", id))?;
                    let (offset, size) = (entry[3], entry[4]);
                    check(
                        offset.is_multiple_of(crate::caps::OFFSET_ALIGNMENT),
                        op,
                        "a buffer binding's offset needs the offset alignment",
                    )?;
                    check(
                        size.is_multiple_of(4),
                        op,
                        "a buffer binding's size needs whole 32-bit values",
                    )?;
                    check(
                        if size == 0 {
                            offset <= buffer.size
                        } else {
                            fits(offset, size, buffer.size)
                        },
                        op,
                        "a buffer binding's range passes the buffer's end",
                    )?;
                    resources.push(Resource::Buffer(id));
                    let generation = self.buffer_generations.get(&id).copied();
                    buffers.push((id, generation.unwrap_or_default()));
                }
                resource_kind::TEXTURE => {
                    let base = self.bind_views.get(&id).copied().unwrap_or(id);
                    let texture = self.texture(op, base)?;
                    check(
                        texture.usage & texture_usage::TEXTURE_BINDING != 0,
                        op,
                        "a bound texture needs TEXTURE_BINDING usage",
                    )?;
                    resources.push(Resource::Texture(base));
                }
                resource_kind::SAMPLER => {
                    Self::require(self.samplers.contains(&id), op, "sampler", id)?;
                }
                _ => return Err(invalid(op, "unknown resource kind")),
            }
        }
        self.bind_groups.insert(
            o[0],
            BindGroup {
                layout: o[1],
                resources,
                buffers,
            },
        );
        Ok(())
    }

    /// Forgets the pipeline and the groups that a pass or a bundle sets for its own draws. WebGPU
    /// clears them when a pass or a bundle begins, and after it replays bundles.
    fn reset_draw_state(&mut self) {
        self.pipeline_set = false;
        self.current_pipeline = 0;
        self.pipeline_is_compute = false;
        self.bound = [None; BOUND_SLOTS];
        self.vertex_buffer_set = false;
        self.index_buffer_set = false;
    }

    /// Fails when a group bound at a draw is not one that the pipeline's template binds at its
    /// index. WebGPU checks every bound group against the pipeline's layout when it draws, so a
    /// frame that binds another layout draws nothing on a device while this backend accepts it.
    /// On WebGPU the frame group, which every layout holds, and the maps group of a template that
    /// binds the maps take their parallax forms exactly where the pipeline's permutation has
    /// parallax, as the page lays out the pipeline. A group bound past the groups of a pipeline's
    /// layout, as a maps group stays bound for a shadow caster that reads no maps, is not part of
    /// its draw. A template whose page decides its layouts is not judged.
    fn check_bound_groups(&self, op: Op) -> Result<(), MockError> {
        let pipeline = match self.pipeline_is_compute {
            true => self
                .compute_pipelines
                .get(&self.current_pipeline)
                .map(|&template| (template, false, false)),
            false => self
                .render_pipelines
                .get(&self.current_pipeline)
                .map(|pipeline| {
                    let maps = binds_material_maps(pipeline.template);
                    (pipeline.template, pipeline.parallax, maps)
                }),
        };
        let Some((template, parallax, maps)) = pipeline else {
            return Ok(());
        };
        let Some(groups) = groups::of(template) else {
            return Ok(());
        };
        // Only WebGPU has the parallax forms: WebGL2 binds a group by its bindings alone. A draw is
        // WebGPU's when it binds the parallax frame group, which only WebGPU makes, or a maps group
        // at the index where WebGPU binds the maps, which on WebGL2 holds the draws' group.
        let webgpu = self
            .bound
            .iter()
            .enumerate()
            .any(|(index, bound)| match *bound {
                Some(layout::FRAME_PARALLAX) => true,
                Some(layout::MATERIAL_MAPS | layout::MATERIAL_MAPS_PARALLAX) => {
                    index == WEBGPU_MAPS
                }
                _ => false,
            });
        for (index, bound) in self.bound.iter().enumerate() {
            let Some(bound) = *bound else {
                continue;
            };
            let (plain, parallax_form) = match bound {
                layout::FRAME_PARALLAX => (layout::FRAME, true),
                layout::MATERIAL_MAPS_PARALLAX => (layout::MATERIAL_MAPS, true),
                _ => (bound, false),
            };
            let judged =
                webgpu && (plain == layout::FRAME || (plain == layout::MATERIAL_MAPS && maps));
            if (judged && parallax_form != parallax)
                || !groups
                    .get(index)
                    .is_some_and(|allowed| allowed.contains(&plain))
            {
                return Err(MockError::WrongGroup {
                    op,
                    template,
                    index: index as u32,
                    layout: bound,
                });
            }
        }
        Ok(())
    }

    fn begin_render_pass(&mut self, op: Op, o: &[u32]) -> Result<(), MockError> {
        self.outside_passes(op)?;
        let optional = |id: u32| -> Result<Option<Target>, MockError> {
            if id == NO_TARGET {
                Ok(None)
            } else {
                self.target(op, id).map(Some)
            }
        };
        let (color, resolve, depth) = (optional(o[0])?, optional(o[1])?, optional(o[2])?);
        // The second color target's word, the pass's label and its scope follow the flags. A pass
        // without a second target leaves its word out, and a list that a test makes by hand may
        // name even fewer.
        check(
            o.len() <= 12,
            op,
            "a render pass names its targets, its label and its scope",
        )?;
        let second = match o.len() {
            0..=11 => None,
            _ => match o[9] {
                NO_TARGET => None,
                id => Some(self.target(op, id)?),
            },
        };
        if let Some(second) = second {
            let Some(color) = color else {
                return Err(invalid(op, "a second color target needs a first"));
            };
            check(
                !format::is_depth(second.format)
                    && second.samples == 1
                    && color.samples == 1
                    && (second.width, second.height) == (color.width, color.height),
                op,
                "a second color target has a color format, one sample and the first target's size",
            )?;
        }
        check(
            color.is_some() || depth.is_some(),
            op,
            "a render pass draws into a color target, a depth target or both",
        )?;
        if let Some(color) = color {
            check(
                !format::is_depth(color.format),
                op,
                "the color target has a color format",
            )?;
        }
        if let Some(depth) = depth {
            check(
                format::is_depth(depth.format),
                op,
                "the depth target has a depth format",
            )?;
        }
        if let Some(resolve) = resolve {
            let Some(color) = color else {
                return Err(invalid(op, "a resolve needs a color target"));
            };
            check(
                color.samples > 1 && resolve.samples == 1,
                op,
                "a resolve reads a multisampled color target into one sample",
            )?;
            check(
                (color.width, color.height) == (resolve.width, resolve.height)
                    || resolve.texture.is_none() && self.canvas.is_none(),
                op,
                "a resolve target has the color target's size",
            )?;
            check(
                color.format == resolve.format,
                op,
                "a resolve target has the color target's format",
            )?;
        }
        if let (Some(color), Some(depth)) = (color, depth) {
            check(
                color.samples == depth.samples,
                op,
                "the color and depth targets have one sample count",
            )?;
            check(
                (color.width, color.height) == (depth.width, depth.height)
                    || color.texture.is_none() && self.canvas.is_none(),
                op,
                "the color and depth targets have one size",
            )?;
        }
        let targets = [color, resolve, depth, second].map(|target| target.and_then(|t| t.texture));
        for texture in targets.into_iter().flatten() {
            self.use_resource(Resource::Texture(texture));
        }
        let size = color.or(depth).expect("checked above");
        self.pass = Some(Pass {
            width: size.width,
            height: size.height,
            targets,
            formats: Formats {
                color: color.map_or(format::NONE, |t| t.format),
                depth: depth.map_or(format::NONE, |t| t.format),
                samples: size.samples,
                second: second.map_or(format::NONE, |t| t.format),
            },
        });
        self.reset_draw_state();
        Ok(())
    }

    fn execute(&mut self, command: Command<'_>) -> Result<(), MockError> {
        let op = command.op;
        let operands = command.operands;
        if self.capturing && self.capture_skips(op, operands) {
            return Ok(());
        }
        self.execute_command(command)?;
        if !self.trace_enabled {
            return Ok(());
        }
        match op {
            Op::BeginBundle => {
                self.recording_trace.clear();
                self.bundle_trace_id = operands[0];
            }
            Op::EndBundle => {
                let recorded = std::mem::take(&mut self.recording_trace);
                self.bundle_traces.insert(self.bundle_trace_id, recorded);
            }
            Op::ExecuteBundles => {
                let count = operands[0] as usize;
                for &id in &operands[1..1 + count] {
                    if let Some(entries) = self.bundle_traces.get(&id) {
                        self.trace.extend(entries.iter().cloned());
                    }
                }
            }
            _ => {
                let entry = MockTrace {
                    op,
                    operands: operands.to_vec(),
                };
                if self.recording.is_some() {
                    self.recording_trace.push(entry);
                } else {
                    self.trace.push(entry);
                }
            }
        }
        Ok(())
    }

    fn execute_command(
        &mut self,
        Command { op, operands: o }: Command<'_>,
    ) -> Result<(), MockError> {
        match op {
            Op::CreateBuffer => {
                let usage = o[2];
                check(
                    usage & buffer_usage::MAP_READ == 0
                        || usage & !(buffer_usage::MAP_READ | buffer_usage::COPY_DST) == 0,
                    op,
                    "a buffer with MAP_READ usage has no other usage than COPY_DST",
                )?;
                self.replace_buffer(op, o[0])?;
                self.buffers.insert(o[0], Buffer { size: o[1], usage });
                self.reading.remove(&o[0]);
            }
            Op::WriteBuffer => {
                let size = self.buffer(op, o[0])?.size;
                if !fits(o[1], o[3], size) {
                    return Err(MockError::OutOfRange { op, id: o[0] });
                }
                self.write(op, Resource::Buffer(o[0]))?;
            }
            Op::ClearBuffer => {
                self.outside_passes(op)?;
                let size = self.buffer(op, o[0])?.size;
                if !fits(o[1], o[2], size) {
                    return Err(MockError::OutOfRange { op, id: o[0] });
                }
                self.use_resource(Resource::Buffer(o[0]));
            }
            Op::WriteTexture => self.write_texture(op, o)?,
            Op::DestroyBuffer => {
                // Destroying a buffer drops its read, whose slot then never rises.
                self.replace_buffer(op, o[0])?;
                self.buffers.remove(&o[0]);
                self.reading.remove(&o[0]);
            }
            Op::CreateTexture => self.create_texture(op, o)?,
            Op::CreateTextureView => self.create_view(op, o)?,
            Op::DestroyTexture => {
                self.textures.remove(&o[0]);
                self.views.remove(&o[0]);
                self.bind_views.remove(&o[0]);
                *self.generations.entry(o[0]).or_default() += 1;
            }
            Op::UploadImage => self.upload_image(op, o)?,
            Op::GenerateMipmaps => self.generate_mipmaps(op, o)?,
            Op::CopyIntoImage => self.copy_into_image(op, o)?,
            Op::ReleaseImage => {
                self.images.remove(&o[0]);
                self.generators.remove(&o[0]);
            }
            Op::GenerateTexture => self.generate_texture(op, o)?,
            Op::SkyMapStep => {
                self.generate_texture(op, o)?;
                self.texture(op, o[0])?;
                check(o.len() == 31, op, "a sky map's stage takes 31 words")?;
                if o[3] != 0 {
                    self.texture(op, o[3])?;
                }
            }
            Op::ProbeFilter => self.probe_filter(op, o)?,
            Op::DestroyPipeline => {
                self.outside_passes(op)?;
                self.render_pipelines.remove(&o[0]);
            }
            Op::CopyTextureToTexture => self.copy_texture(op, o)?,
            Op::CopyTextureToBuffer => self.copy_texture_to_buffer(op, o)?,
            Op::ReadBuffer => {
                self.outside_passes(op)?;
                check(o.len() == 5, op, "a buffer read takes 5 words")?;
                let buffer = self.buffer(op, o[0])?;
                check(
                    buffer.usage & buffer_usage::MAP_READ != 0,
                    op,
                    "a read maps a buffer with MAP_READ usage",
                )?;
                if o[1] % 8 != 0 {
                    return Err(MockError::Unaligned { op, offset: o[1] });
                }
                check(
                    o[2] > 0 && o[2] % 4 == 0,
                    op,
                    "a read's size is a multiple of 4 bytes, and not 0",
                )?;
                if !fits(o[1], o[2], buffer.size) {
                    return Err(MockError::OutOfRange { op, id: o[0] });
                }
                self.used.insert(Resource::Buffer(o[0]));
                self.reading.insert(o[0]);
            }
            Op::CreateSampler => self.create_sampler(op, o)?,
            Op::ResizeCanvas => {
                self.outside_passes(op)?;
                if o[0] == 0 || o[1] == 0 {
                    return Err(MockError::OutOfRange { op, id: 0 });
                }
                self.canvas = Some((o[0], o[1]));
            }
            Op::CreateRenderPipeline => {
                check(
                    o.len() == 10 && vertex::valid(o[7]),
                    op,
                    "a render pipeline names a vertex format of known attributes",
                )?;
                check(
                    f32::from_bits(o[9]).is_finite(),
                    op,
                    "a render pipeline's depth bias slope scale is finite",
                )?;
                check(
                    o[3] == format::NONE || !format::is_depth(o[3]),
                    op,
                    "the color format is a color format or NONE",
                )?;
                check(
                    o[4] == format::NONE || format::is_depth(o[4]),
                    op,
                    "the depth format is a depth format or NONE",
                )?;
                check(
                    o[3] != format::NONE || o[4] != format::NONE,
                    op,
                    "a render pipeline writes color, depth or both",
                )?;
                check(matches!(o[5], 1 | 4), op, "the sample count is 1 or 4")?;
                check(
                    o[6] & !state_flags::ALL == 0,
                    op,
                    "a render pipeline sets known state flags",
                )?;
                check(
                    o[6] & state_flags::ALPHA_TO_COVERAGE == 0
                        || (o[5] > 1 && format::covers_by_alpha(o[3])),
                    op,
                    "alpha to coverage needs more than one sample and a color format with alpha",
                )?;
                check(
                    permutation::buildable(o[2]),
                    op,
                    "a render pipeline's permutation word holds every bit that its bits need, and no pair kept apart",
                )?;
                self.render_pipelines.insert(
                    o[0],
                    RenderPipeline {
                        template: o[1],
                        formats: Formats {
                            color: o[3],
                            depth: o[4],
                            samples: o[5],
                            second: if template::draws_two_targets(o[1], o[2]) {
                                format::R16_FLOAT
                            } else {
                                format::NONE
                            },
                        },
                        // A prepass pipeline draws with a shading build whose fragment stage writes
                        // nothing. WebGL2 draws it into the opaque pass's color, or into a
                        // depth-only pass of its own, and one build fits both (D-269).
                        ignores_color: o[3] == format::NONE
                            && o[6] & state_flags::NO_COLOR_WRITE != 0,
                        parallax: o[2] & permutation::PARALLAX != 0,
                    },
                );
            }
            Op::CreateComputePipeline => {
                self.compute_pipelines.insert(o[0], o[1]);
            }
            Op::CreateBindGroup => self.create_bind_group(op, o)?,
            Op::CreateBindView => self.create_bind_view(op, o)?,
            Op::ClearTexture => {
                let texture = self.texture(op, o[0])?;
                check(
                    texture.usage & texture_usage::RENDER_ATTACHMENT != 0,
                    op,
                    "a cleared texture needs RENDER_ATTACHMENT usage",
                )?;
                check(
                    o[2] >= 1 && o[1] + o[2] <= texture.layers,
                    op,
                    "a clear names layers inside its texture",
                )?;
            }
            Op::BeginRenderPass => self.begin_render_pass(op, o)?,
            Op::BeginBundle => {
                self.outside_passes(op)?;
                self.recording = Some((o[0], Vec::new()));
                self.bundle_formats = Some(Formats {
                    color: o[1],
                    depth: o[2],
                    samples: o[3],
                    second: format::NONE,
                });
                self.reset_draw_state();
            }
            Op::EndBundle => {
                let (id, uses) = self.recording.take().ok_or(MockError::Outside {
                    op,
                    needs: "a bundle",
                })?;
                let formats = self.bundle_formats.take().expect("a bundle has formats");
                self.bundles.insert(id, (uses, formats));
            }
            Op::SetPipeline => {
                if !self.in_draw_scope() {
                    return Err(MockError::Outside {
                        op,
                        needs: "a render pass or bundle",
                    });
                }
                let pipeline = *self.render_pipelines.get(&o[0]).ok_or(missing(
                    op,
                    "render pipeline",
                    o[0],
                ))?;
                let drawn = match self.bundle_formats {
                    Some(bundle) => bundle,
                    None => self.pass.expect("in a render pass").formats,
                };
                check(
                    pipeline.formats.samples == drawn.samples
                        && pipeline.formats.depth == drawn.depth
                        && pipeline.formats.second == drawn.second
                        && (pipeline.formats.color == drawn.color || pipeline.ignores_color),
                    op,
                    "a pipeline draws into the formats and sample count of its pass or bundle",
                )?;
                self.pipeline_set = true;
                self.current_pipeline = o[0];
                self.pipeline_is_compute = false;
            }
            Op::SetBindGroup => {
                if !self.in_draw_scope() && !self.in_compute_pass {
                    return Err(MockError::Outside {
                        op,
                        needs: "a render pass, bundle or compute pass",
                    });
                }
                let layout = self
                    .bind_groups
                    .get(&o[1])
                    .ok_or(missing(op, "bind group", o[1]))?
                    .layout;
                if let Some(&offset) = o[3..3 + o[2] as usize]
                    .iter()
                    .find(|&&offset| offset % OFFSET_ALIGNMENT != 0)
                {
                    return Err(MockError::Unaligned { op, offset });
                }
                if let Some(slot) = self.bound.get_mut(o[0] as usize) {
                    *slot = Some(layout);
                }
                match &mut self.recording {
                    Some((_, uses)) => uses.push(BundleUse::Group(o[1])),
                    None => {
                        for resource in self.group_resources(op, o[1])? {
                            self.read_resource(op, resource)?;
                        }
                    }
                }
            }
            Op::SetVertexBuffer => {
                self.check_vertex_range(op, o[1], o[2], o[3])?;
                self.use_resource(Resource::Buffer(o[1]));
                self.vertex_buffer_set = true;
            }
            Op::SetIndexBuffer => {
                self.check_vertex_range(op, o[0], o[2], o[3])?;
                self.use_resource(Resource::Buffer(o[0]));
                self.index_buffer_set = true;
            }
            Op::SetViewport => {
                self.in_pass_rectangle(op, o)?;
                let (near, far) = (f32::from_bits(o[4]), f32::from_bits(o[5]));
                check(
                    (0.0..=1.0).contains(&near) && (near..=1.0).contains(&far),
                    op,
                    "the depth range needs 0 <= min <= max <= 1",
                )?;
            }
            Op::SetScissor => self.in_pass_rectangle(op, o)?,
            Op::Draw | Op::DrawIndexed | Op::DrawIndexedIndirect | Op::MultiDrawIndexed => {
                self.check_bound_groups(op)?;
                if !self.in_draw_scope() {
                    return Err(MockError::Outside {
                        op,
                        needs: "a render pass or bundle",
                    });
                }
                if !self.pipeline_set {
                    return Err(MockError::NotReady {
                        op,
                        what: "a pipeline",
                    });
                }
                // Indexed draws draw the engine's meshes, which always read vertex buffers. A
                // non-indexed draw may make its vertices in the shader.
                if op != Op::Draw && !self.vertex_buffer_set {
                    return Err(MockError::NotReady {
                        op,
                        what: "a vertex buffer",
                    });
                }
                if op != Op::Draw && !self.index_buffer_set {
                    return Err(MockError::NotReady {
                        op,
                        what: "an index buffer",
                    });
                }
                if op == Op::DrawIndexedIndirect {
                    let buffer = self
                        .buffers
                        .get(&o[0])
                        .ok_or_else(|| missing(op, "indirect buffer", o[0]))?;
                    check(
                        o[1].is_multiple_of(4),
                        op,
                        "an indirect draw starts on a 32-bit value",
                    )?;
                    check(
                        fits(o[1], sizes::INDIRECT_WORDS * 4, buffer.size),
                        op,
                        "an indirect draw's arguments pass the buffer's end",
                    )?;
                    self.use_resource(Resource::Buffer(o[0]));
                }
                self.draws += if op == Op::MultiDrawIndexed { o[0] } else { 1 };
            }
            Op::ExecuteBundles => {
                let Some(pass) = self.pass else {
                    return Err(MockError::Outside {
                        op,
                        needs: "a render pass",
                    });
                };
                for &id in &o[1..1 + o[0] as usize] {
                    let (uses, formats) = self
                        .bundles
                        .get(&id)
                        .ok_or(missing(op, "bundle", id))?
                        .clone();
                    check(
                        formats == pass.formats,
                        op,
                        "a bundle draws into the formats and sample count of its pass",
                    )?;
                    for used in uses {
                        match used {
                            BundleUse::Resource(resource) => self.read_resource(op, resource)?,
                            BundleUse::Group(group) => {
                                for resource in self.group_resources(op, group)? {
                                    self.read_resource(op, resource)?;
                                }
                            }
                        }
                    }
                }
                // WebGPU clears the pass's pipeline, its groups and its buffers after it replays
                // bundles, so a draw after them sets its own.
                self.reset_draw_state();
            }
            Op::EndRenderPass => {
                if self.pass.take().is_none() {
                    return Err(MockError::Outside {
                        op,
                        needs: "a render pass",
                    });
                }
            }
            Op::BeginComputePass => {
                self.outside_passes(op)?;
                self.in_compute_pass = true;
                self.reset_draw_state();
            }
            Op::SetComputePipeline => {
                if !self.in_compute_pass {
                    return Err(MockError::Outside {
                        op,
                        needs: "a compute pass",
                    });
                }
                Self::require(
                    self.compute_pipelines.contains_key(&o[0]),
                    op,
                    "compute pipeline",
                    o[0],
                )?;
                self.current_pipeline = o[0];
                self.pipeline_is_compute = true;
            }
            Op::Dispatch => {
                if !self.in_compute_pass {
                    return Err(MockError::Outside {
                        op,
                        needs: "a compute pass",
                    });
                }
                self.check_bound_groups(op)?;
                check(
                    o[..3].iter().all(|&n| n <= MAX_WORKGROUPS_PER_DIMENSION),
                    op,
                    "a dispatch has at most maxComputeWorkgroupsPerDimension workgroups per axis",
                )?;
                self.dispatches += 1;
            }
            Op::EndComputePass => {
                if !self.in_compute_pass {
                    return Err(MockError::Outside {
                        op,
                        needs: "a compute pass",
                    });
                }
                self.in_compute_pass = false;
            }
            Op::CopyBufferToBuffer => {
                self.outside_passes(op)?;
                for (id, offset) in [(o[0], o[1]), (o[2], o[3])] {
                    let size = self.buffer(op, id)?.size;
                    if !fits(offset, o[4], size) {
                        return Err(MockError::OutOfRange { op, id });
                    }
                    if offset % 4 != 0 {
                        return Err(MockError::Unaligned { op, offset });
                    }
                    self.use_resource(Resource::Buffer(id));
                }
            }
            Op::Submit => {
                self.outside_passes(op)?;
                self.used.clear();
                self.recorded.clear();
                self.submits += 1;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drawlist::{DrawList, buffer_usage, index_format, layout, pass_flags, template};

    const MSAA_COLOR: u32 = 5;
    const MSAA_DEPTH: u32 = 1;

    fn setup(list: &mut DrawList) {
        list.push(
            Op::CreateBuffer,
            &[1, 4096, buffer_usage::VERTEX | buffer_usage::COPY_DST],
        )
        .unwrap();
        list.push(
            Op::CreateBuffer,
            &[2, 1024, buffer_usage::INDEX | buffer_usage::COPY_DST],
        )
        .unwrap();
        list.push(
            Op::CreateBuffer,
            &[3, 512, buffer_usage::UNIFORM | buffer_usage::COPY_DST],
        )
        .unwrap();
        list.push(
            Op::CreateBuffer,
            &[4, 64, buffer_usage::INDIRECT | buffer_usage::STORAGE],
        )
        .unwrap();
        list.push(
            Op::CreateRenderPipeline,
            &[
                1,
                1,
                0,
                format::CANVAS,
                format::DEPTH32_FLOAT,
                4,
                0,
                0,
                0,
                0,
            ],
        )
        .unwrap();
        list.push(Op::CreateBindGroup, &[1, layout::FRAME, 1, 0, 0, 3, 0, 256])
            .unwrap();
        for (id, target_format) in [
            (MSAA_DEPTH, format::DEPTH32_FLOAT),
            (MSAA_COLOR, format::CANVAS),
        ] {
            list.push(
                Op::CreateTexture,
                &[
                    id,
                    64,
                    64,
                    1,
                    target_format,
                    texture_usage::RENDER_ATTACHMENT,
                    4,
                    1,
                    view::D2,
                ],
            )
            .unwrap();
        }
    }

    /// Begins the scene pass as the frame builders do: 4x MSAA color resolved into the canvas,
    /// with MSAA depth.
    fn begin_scene_pass(list: &mut DrawList) {
        let flags = pass_flags::CLEAR_COLOR | pass_flags::CLEAR_DEPTH;
        list.push(
            Op::BeginRenderPass,
            &[MSAA_COLOR, 0, MSAA_DEPTH, 0, 0, 0, 0x3f80_0000, 0, flags],
        )
        .unwrap();
    }

    fn draw_bucket(list: &mut DrawList) {
        list.push(Op::SetPipeline, &[1]).unwrap();
        list.push(Op::SetBindGroup, &[0, 1, 1, 256]).unwrap();
        list.push(Op::SetVertexBuffer, &[0, 1, 0, 0]).unwrap();
        list.push(Op::SetIndexBuffer, &[2, index_format::UINT16, 0, 0])
            .unwrap();
        list.push(Op::DrawIndexedIndirect, &[4, 0]).unwrap();
    }

    #[test]
    fn a_trace_records_commands_and_bundle_commands_when_they_run() {
        let mut list = DrawList::with_capacity(256);
        setup(&mut list);
        list.push(Op::ResizeCanvas, &[64, 64]).unwrap();
        list.push(Op::WriteBuffer, &[1, 0, 0x1000, 4096]).unwrap();
        list.push(
            Op::BeginBundle,
            &[9, format::CANVAS, format::DEPTH32_FLOAT, 4],
        )
        .unwrap();
        draw_bucket(&mut list);
        list.push(Op::EndBundle, &[]).unwrap();
        begin_scene_pass(&mut list);
        list.push(Op::ExecuteBundles, &[1, 9]).unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();
        list.push(Op::Submit, &[]).unwrap();

        let mut backend = MockBackend::default();
        backend.trace_enabled(true);
        assert_eq!(backend.replay(list.words()), Ok(()));
        let ops: Vec<Op> = backend.trace().iter().map(|entry| entry.op).collect();
        assert!(!ops.contains(&Op::BeginBundle));
        assert!(!ops.contains(&Op::EndBundle));
        assert!(!ops.contains(&Op::ExecuteBundles));
        let pass = ops
            .iter()
            .position(|op| *op == Op::BeginRenderPass)
            .expect("the pass is traced");
        assert_eq!(
            &ops[pass..],
            [
                Op::BeginRenderPass,
                Op::SetPipeline,
                Op::SetBindGroup,
                Op::SetVertexBuffer,
                Op::SetIndexBuffer,
                Op::DrawIndexedIndirect,
                Op::EndRenderPass,
                Op::Submit,
            ]
        );
        let resize = ops.iter().position(|op| *op == Op::ResizeCanvas).unwrap();
        let write = ops.iter().position(|op| *op == Op::WriteBuffer).unwrap();
        assert!(resize < write && write < pass);

        backend.clear_trace();
        assert!(backend.trace().is_empty());
        assert_eq!(backend.replay(list.words()), Ok(()));
        assert_eq!(backend.trace().len(), ops.len());
    }

    #[test]
    fn a_valid_frame_with_a_bundle_replays() {
        let mut list = DrawList::with_capacity(256);
        setup(&mut list);
        list.push(Op::ResizeCanvas, &[64, 64]).unwrap();
        list.push(Op::WriteBuffer, &[1, 0, 0x1000, 4096]).unwrap();
        list.push(
            Op::BeginBundle,
            &[9, format::CANVAS, format::DEPTH32_FLOAT, 4],
        )
        .unwrap();
        draw_bucket(&mut list);
        list.push(Op::EndBundle, &[]).unwrap();
        begin_scene_pass(&mut list);
        list.push(Op::ExecuteBundles, &[1, 9]).unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();
        list.push(Op::Submit, &[]).unwrap();

        let mut backend = MockBackend::default();
        assert_eq!(backend.replay(list.words()), Ok(()));
        assert_eq!((backend.draws, backend.submits), (1, 1));
    }

    /// A frame that replays a bundle, then draws lines from a vertex buffer of their own with
    /// `lines`, the commands after the bundle.
    fn lines_after_a_bundle(lines: &[(Op, &[u32])]) -> DrawList {
        let mut list = DrawList::with_capacity(256);
        setup(&mut list);
        list.push(
            Op::CreateRenderPipeline,
            &[
                2,
                template::DEBUG_LINES,
                0,
                format::CANVAS,
                format::DEPTH32_FLOAT,
                4,
                state_flags::LINE_LIST,
                0,
                0,
                0,
            ],
        )
        .unwrap();
        list.push(
            Op::CreateBuffer,
            &[5, 256, buffer_usage::VERTEX | buffer_usage::COPY_DST],
        )
        .unwrap();
        list.push(Op::ResizeCanvas, &[64, 64]).unwrap();
        list.push(
            Op::BeginBundle,
            &[9, format::CANVAS, format::DEPTH32_FLOAT, 4],
        )
        .unwrap();
        draw_bucket(&mut list);
        list.push(Op::EndBundle, &[]).unwrap();
        begin_scene_pass(&mut list);
        list.push(Op::ExecuteBundles, &[1, 9]).unwrap();
        for &(op, operands) in lines {
            list.push(op, operands).unwrap();
        }
        list.push(Op::EndRenderPass, &[]).unwrap();
        list
    }

    #[test]
    fn draws_after_a_bundle_set_their_own_pipeline_and_lines_draw_from_a_vertex_buffer() {
        let lines = lines_after_a_bundle(&[
            (Op::SetPipeline, &[2]),
            (Op::SetBindGroup, &[0, 1, 1, 256]),
            (Op::SetVertexBuffer, &[0, 5, 0, 64]),
            (Op::Draw, &[4, 1, 0, 0]),
        ]);
        let mut backend = MockBackend::default();
        assert_eq!(backend.replay(lines.words()), Ok(()));
        assert_eq!(backend.draws, 2);

        // WebGPU forgets the bundle's pipeline once the pass has replayed it.
        let no_pipeline = lines_after_a_bundle(&[(Op::Draw, &[4, 1, 0, 0])]);
        assert_eq!(
            MockBackend::default().replay(no_pipeline.words()),
            Err(MockError::NotReady {
                op: Op::Draw,
                what: "a pipeline"
            })
        );

        let mut unknown = DrawList::with_capacity(64);
        let flags = state_flags::ALL + 1;
        unknown
            .push(
                Op::CreateRenderPipeline,
                &[1, 1, 0, format::CANVAS, format::NONE, 1, flags, 0, 0, 0],
            )
            .unwrap();
        assert_eq!(
            MockBackend::default().replay(unknown.words()),
            Err(MockError::Invalid {
                op: Op::CreateRenderPipeline,
                rule: "a render pipeline sets known state flags"
            })
        );

        // WebGPU turns alpha to coverage on only for multisampled targets with alpha.
        let covers = state_flags::ALPHA_TO_COVERAGE;
        let a2c = "alpha to coverage needs more than one sample and a color format with alpha";
        for (color, samples, rule) in [
            (format::CANVAS, 4, None),
            (format::RGBA16_FLOAT, 4, None),
            (format::CANVAS, 1, Some(a2c)),
            (format::RG11B10_UFLOAT, 4, Some(a2c)),
        ] {
            let mut list = DrawList::with_capacity(64);
            list.push(
                Op::CreateRenderPipeline,
                &[1, 1, 0, color, format::NONE, samples, covers, 0, 0, 0],
            )
            .unwrap();
            let expected = rule.map_or(Ok(()), |rule| {
                Err(MockError::Invalid {
                    op: Op::CreateRenderPipeline,
                    rule,
                })
            });
            let mut backend = MockBackend::default();
            assert_eq!(backend.replay(list.words()), expected, "{color} {samples}");
        }
        let mut lonely = DrawList::with_capacity(64);
        lonely
            .push(
                Op::CreateRenderPipeline,
                &[
                    1,
                    1,
                    permutation::ALPHA_COVERAGE,
                    format::CANVAS,
                    format::NONE,
                    4,
                    0,
                    0,
                    0,
                    0,
                ],
            )
            .unwrap();
        assert_eq!(
            MockBackend::default().replay(lonely.words()),
            Err(MockError::Invalid {
                op: Op::CreateRenderPipeline,
                rule: "a render pipeline's permutation word holds every bit that its bits need, and no pair kept apart"
            })
        );
    }

    #[test]
    fn a_frame_that_reads_instances_from_data_textures_replays() {
        let mut list = DrawList::with_capacity(256);
        setup(&mut list);
        list.push(
            Op::CreateTexture,
            &[
                2,
                1536,
                4,
                1,
                format::RGBA32_FLOAT,
                texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                1,
                1,
                view::D2,
            ],
        )
        .unwrap();
        list.push(
            Op::CreateBindGroup,
            &[2, layout::INSTANCES, 1, 0, resource_kind::TEXTURE, 2, 0, 0],
        )
        .unwrap();
        list.push(
            Op::WriteTexture,
            &[2, 0, 0, 0, 0, 1536, 4, 1, 0x1000, 1536 * 4 * 16],
        )
        .unwrap();
        begin_scene_pass(&mut list);
        list.push(Op::SetPipeline, &[1]).unwrap();
        list.push(Op::SetBindGroup, &[2, 2, 0]).unwrap();
        list.push(Op::SetVertexBuffer, &[0, 1, 0, 0]).unwrap();
        list.push(Op::SetIndexBuffer, &[2, index_format::UINT16, 0, 0])
            .unwrap();
        list.push(Op::MultiDrawIndexed, &[3, 0x2000, 0x2010, 0x2020])
            .unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();

        let mut backend = MockBackend::default();
        assert_eq!(backend.replay(list.words()), Ok(()));
        assert_eq!(backend.draws, 3, "each draw of a multi-draw counts");

        let mut past_the_edge = DrawList::with_capacity(256);
        setup(&mut past_the_edge);
        past_the_edge
            .push(
                Op::CreateTexture,
                &[
                    2,
                    64,
                    64,
                    1,
                    format::RGBA32_FLOAT,
                    texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                    1,
                    1,
                    view::D2,
                ],
            )
            .unwrap();
        past_the_edge
            .push(
                Op::WriteTexture,
                &[2, 0, 32, 60, 0, 64, 8, 1, 0x1000, 64 * 8 * 16],
            )
            .unwrap();
        assert!(matches!(
            MockBackend::default().replay(past_the_edge.words()),
            Err(MockError::OutOfRange { .. })
        ));
    }

    #[test]
    fn the_mock_rejects_what_a_real_gpu_would() {
        let run = |build: &dyn Fn(&mut DrawList)| {
            let mut list = DrawList::with_capacity(256);
            setup(&mut list);
            build(&mut list);
            MockBackend::default().replay(list.words())
        };
        assert!(matches!(
            run(&|l| l.push(Op::WriteBuffer, &[1, 4000, 0, 200]).unwrap()),
            Err(MockError::OutOfRange { .. })
        ));
        assert!(matches!(
            run(&|l| {
                l.push(
                    Op::BeginRenderPass,
                    &[0, NO_TARGET, NO_TARGET, 0, 0, 0, 0, 0, 0],
                )
                .unwrap();
                l.push(Op::DrawIndexed, &[36, 1, 0, 0, 0]).unwrap();
            }),
            Err(MockError::NotReady {
                what: "a pipeline",
                ..
            })
        ));
        assert!(matches!(
            run(&|l| {
                l.push(
                    Op::BeginRenderPass,
                    &[0, NO_TARGET, NO_TARGET, 0, 0, 0, 0, 0, 0],
                )
                .unwrap();
                l.push(Op::SetBindGroup, &[0, 1, 1, 100]).unwrap();
            }),
            Err(MockError::Unaligned { offset: 100, .. })
        ));
        assert!(matches!(
            run(&|l| {
                l.push(
                    Op::BeginRenderPass,
                    &[0, NO_TARGET, NO_TARGET, 0, 0, 0, 0, 0, 0],
                )
                .unwrap();
                l.push(Op::ExecuteBundles, &[1, 42]).unwrap();
            }),
            Err(MockError::Missing {
                what: "bundle",
                id: 42,
                ..
            })
        ));
        assert!(matches!(
            run(&|l| l.push(Op::Dispatch, &[1, 1, 1]).unwrap()),
            Err(MockError::Outside { .. })
        ));
        for workgroups in [[65_536, 1, 1], [1, 65_536, 1], [1, 1, 65_536]] {
            assert!(matches!(
                run(&|l| {
                    l.push(Op::BeginComputePass, &[]).unwrap();
                    l.push(Op::Dispatch, &workgroups).unwrap();
                }),
                Err(MockError::Invalid {
                    op: Op::Dispatch,
                    ..
                })
            ));
        }
        assert!(
            matches!(
                run(&|l| {
                    l.push(
                        Op::BeginRenderPass,
                        &[0, NO_TARGET, MSAA_DEPTH, 0, 0, 0, 0, 0, 0],
                    )
                    .unwrap();
                }),
                Err(MockError::Invalid { .. })
            ),
            "the one-sample canvas cannot pair with multisampled depth"
        );
    }

    #[test]
    fn a_pipeline_that_names_no_color_fits_a_pass_with_or_without_one() {
        // The WebGL2 prepass draws with a shading build that writes nothing: into the opaque
        // pass's color, or into a depth-only pass of its own when a screen step splits them
        // (D-269).
        let run = |pipeline: [u32; 10], pass: [u32; 9]| {
            let mut list = DrawList::with_capacity(256);
            setup(&mut list);
            list.push(Op::CreateRenderPipeline, &pipeline).unwrap();
            list.push(Op::BeginRenderPass, &pass).unwrap();
            list.push(Op::SetPipeline, &[pipeline[0]]).unwrap();
            MockBackend::default().replay(list.words())
        };
        let prepass = [
            2,
            template::INSTANCED_LIT,
            permutation::PREPASS,
            format::NONE,
            format::DEPTH32_FLOAT,
            4,
            state_flags::NO_COLOR_WRITE,
            0,
            0,
            0,
        ];
        let depth_only = [NO_TARGET, NO_TARGET, MSAA_DEPTH, 0, 0, 0, 0, 0, 0];
        let with_color = [MSAA_COLOR, NO_TARGET, MSAA_DEPTH, 0, 0, 0, 0, 0, 0];
        assert!(run(prepass, depth_only).is_ok());
        assert!(run(prepass, with_color).is_ok());
        // A pipeline that does write color still needs the pass to name that color.
        let shading = [
            2,
            template::INSTANCED_LIT,
            0,
            format::CANVAS,
            format::DEPTH32_FLOAT,
            4,
            0,
            0,
            0,
            0,
        ];
        assert!(matches!(
            run(shading, depth_only),
            Err(MockError::Invalid {
                op: Op::SetPipeline,
                ..
            })
        ));
    }

    // Ids of the texture test below.
    const PATTERN: u32 = 10;
    const DEPTHS: u32 = 11;
    const DEPTH_LAYER: u32 = 12;
    const IMAGES: u32 = 13;
    const SRGB: u32 = 14;
    const MIPS: u32 = 15;
    const MIP_VIEW: u32 = 16;
    const COLOR_SAMPLER: u32 = 1;
    const COMPARE_SAMPLER: u32 = 2;
    const IMAGE: u32 = 7;
    /// A texture generator's id, which follows the image's.
    const GENERATOR: u32 = 8;

    fn sampler(list: &mut DrawList, id: u32, filtering: u32, function: u32, anisotropy: u32) {
        let [lod_min, lod_max] = [0f32.to_bits(), 32f32.to_bits()];
        list.push(
            Op::CreateSampler,
            &[
                id,
                address::REPEAT,
                address::MIRROR_REPEAT,
                address::CLAMP_TO_EDGE,
                filtering,
                filtering,
                filtering,
                lod_min,
                lod_max,
                function,
                anisotropy,
            ],
        )
        .unwrap();
    }

    fn texture(
        list: &mut DrawList,
        id: u32,
        size: [u32; 4],
        texels: u32,
        usage: u32,
        dimension: u32,
    ) {
        let [width, height, layers, mips] = size;
        list.push(
            Op::CreateTexture,
            &[id, width, height, layers, texels, usage, 1, mips, dimension],
        )
        .unwrap();
    }

    /// Textures, views and samplers for every texture command, before any of them is used.
    fn texture_setup(list: &mut DrawList) {
        use texture_usage::{COPY_DST, COPY_SRC, RENDER_ATTACHMENT, TEXTURE_BINDING};
        // The pipelines take a template of the custom materials' range: a page decides a custom
        // template's layouts, so the mock judges nothing about the groups they draw with.
        let t = template::CUSTOM_FIRST;
        let sampled = TEXTURE_BINDING | COPY_DST;
        texture(
            list,
            PATTERN,
            [8, 8, 2, 1],
            format::RGBA8_UNORM,
            sampled,
            view::D2_ARRAY,
        );
        texture(
            list,
            DEPTHS,
            [64, 64, 2, 1],
            format::DEPTH32_FLOAT,
            RENDER_ATTACHMENT | TEXTURE_BINDING,
            view::D2_ARRAY,
        );
        texture(
            list,
            IMAGES,
            [64, 64, 2, 1],
            format::RGBA8_UNORM,
            sampled | COPY_SRC | RENDER_ATTACHMENT,
            view::D2_ARRAY,
        );
        texture(
            list,
            SRGB,
            [4, 4, 1, 1],
            format::RGBA8_UNORM_SRGB,
            sampled,
            view::D2,
        );
        texture(
            list,
            MIPS,
            [16, 16, 1, 3],
            format::RGBA8_UNORM,
            sampled | RENDER_ATTACHMENT,
            view::D2_ARRAY,
        );
        list.push(Op::CreateTextureView, &[DEPTH_LAYER, DEPTHS, 0, 1])
            .unwrap();
        list.push(Op::CreateTextureView, &[MIP_VIEW, MIPS, 2, 0])
            .unwrap();
        sampler(list, COLOR_SAMPLER, filter::LINEAR, compare::NONE, 4);
        sampler(list, COMPARE_SAMPLER, filter::LINEAR, compare::LESS, 1);
        list.push(
            Op::CreateBindGroup,
            &[
                3,
                20,
                4,
                0,
                resource_kind::TEXTURE,
                PATTERN,
                0,
                0,
                1,
                resource_kind::SAMPLER,
                COLOR_SAMPLER,
                0,
                0,
                2,
                resource_kind::TEXTURE,
                DEPTHS,
                0,
                0,
                3,
                resource_kind::SAMPLER,
                COMPARE_SAMPLER,
                0,
                0,
            ],
        )
        .unwrap();
        list.push(
            Op::CreateRenderPipeline,
            &[2, t, 0, format::NONE, format::DEPTH32_FLOAT, 1, 0, 0, 0, 0],
        )
        .unwrap();
        list.push(
            Op::CreateRenderPipeline,
            &[3, t, 0, format::RGBA8_UNORM, format::NONE, 1, 0, 0, 0, 0],
        )
        .unwrap();
        list.push(
            Op::CreateRenderPipeline,
            &[4, t, 0, format::CANVAS, format::NONE, 1, 0, 0, 0, 0],
        )
        .unwrap();
    }

    /// Uploads and copies, then depth into one layer, color into one mip level, and a pass into
    /// the canvas that samples it all through viewports and a scissor.
    fn texture_frame(list: &mut DrawList) {
        list.push(
            Op::WriteTexture,
            &[PATTERN, 0, 0, 0, 0, 8, 8, 2, 0x1000, 8 * 8 * 2 * 4],
        )
        .unwrap();
        list.push(
            Op::WriteTexture,
            &[SRGB, 0, 0, 0, 0, 4, 4, 1, 0x2000, 4 * 4 * 4],
        )
        .unwrap();
        list.push(
            Op::UploadImage,
            &[
                IMAGES,
                0,
                16,
                8,
                0,
                32,
                32,
                IMAGE,
                upload_flags::RELEASE,
                0,
                0,
            ],
        )
        .unwrap();
        list.push(
            Op::CopyTextureToTexture,
            &[IMAGES, 0, 16, 8, 0, IMAGES, 0, 0, 40, 1, 32, 16, 1],
        )
        .unwrap();
        list.push(
            Op::BeginRenderPass,
            &[
                NO_TARGET,
                NO_TARGET,
                DEPTH_LAYER,
                0,
                0,
                0,
                0,
                0,
                pass_flags::CLEAR_DEPTH | pass_flags::STORE_DEPTH,
            ],
        )
        .unwrap();
        list.push(Op::SetPipeline, &[2]).unwrap();
        list.push(Op::SetScissor, &[16, 16, 32, 32]).unwrap();
        list.push(Op::Draw, &[6, 1, 0, 0]).unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();
        list.push(
            Op::BeginRenderPass,
            &[
                MIP_VIEW,
                NO_TARGET,
                NO_TARGET,
                0,
                0,
                0,
                0,
                0,
                pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR,
            ],
        )
        .unwrap();
        list.push(Op::SetPipeline, &[3]).unwrap();
        list.push(Op::SetViewport, &[0, 0, 2, 2, 0, 1f32.to_bits()])
            .unwrap();
        list.push(Op::Draw, &[6, 1, 0, 0]).unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();
        list.push(
            Op::BeginRenderPass,
            &[
                0,
                NO_TARGET,
                NO_TARGET,
                0,
                0,
                0,
                0,
                0,
                pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR,
            ],
        )
        .unwrap();
        list.push(Op::SetPipeline, &[4]).unwrap();
        list.push(Op::SetBindGroup, &[1, 3, 0]).unwrap();
        list.push(Op::SetViewport, &[64, 0, 64, 64, 0, 1f32.to_bits()])
            .unwrap();
        list.push(Op::SetScissor, &[64, 0, 32, 16]).unwrap();
        list.push(Op::Draw, &[6, 1, 0, 0]).unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();
        list.push(Op::Submit, &[]).unwrap();
    }

    /// Replays the shared setup, a canvas of 256 x 256, the texture setup and the image, then `build`.
    fn run_textures(build: &dyn Fn(&mut DrawList)) -> Result<(), MockError> {
        let mut list = DrawList::with_capacity(1024);
        setup(&mut list);
        list.push(Op::ResizeCanvas, &[256, 256]).unwrap();
        texture_setup(&mut list);
        build(&mut list);
        let mut backend = MockBackend::default();
        backend.provide_image(IMAGE, 32, 32);
        backend.provide_generator(GENERATOR);
        backend.replay(list.words())
    }

    #[test]
    fn a_frame_that_uses_every_texture_command_replays() {
        let mut list = DrawList::with_capacity(1024);
        setup(&mut list);
        list.push(Op::ResizeCanvas, &[256, 256]).unwrap();
        texture_setup(&mut list);
        texture_frame(&mut list);
        let mut backend = MockBackend::default();
        backend.provide_image(IMAGE, 32, 32);
        assert_eq!(backend.replay(list.words()), Ok(()));
        assert_eq!((backend.draws, backend.submits), (3, 1));
        assert!(backend.images.is_empty(), "the upload released its image");
    }

    #[test]
    fn render_targets_are_one_layer_and_one_level_of_a_live_texture() {
        let several_layers = run_textures(&|l| {
            l.push(
                Op::BeginRenderPass,
                &[
                    NO_TARGET,
                    NO_TARGET,
                    DEPTHS,
                    0,
                    0,
                    0,
                    0,
                    0,
                    pass_flags::CLEAR_DEPTH,
                ],
            )
            .unwrap();
        });
        assert!(matches!(several_layers, Err(MockError::Invalid { .. })));
        let remade = run_textures(&|l| {
            texture(
                l,
                MIPS,
                [16, 16, 1, 3],
                format::RGBA8_UNORM,
                texture_usage::RENDER_ATTACHMENT,
                view::D2,
            );
            l.push(
                Op::BeginRenderPass,
                &[
                    MIP_VIEW,
                    NO_TARGET,
                    NO_TARGET,
                    0,
                    0,
                    0,
                    0,
                    0,
                    pass_flags::CLEAR_COLOR,
                ],
            )
            .unwrap();
        });
        assert!(
            matches!(remade, Err(MockError::Invalid { rule, .. }) if rule.contains("outlived")),
            "{remade:?}"
        );
        assert!(matches!(
            run_textures(&|l| l.push(Op::CreateTextureView, &[20, MIPS, 3, 0]).unwrap()),
            Err(MockError::OutOfRange { .. })
        ));
        assert!(matches!(
            run_textures(&|l| {
                l.push(
                    Op::CreateBindGroup,
                    &[9, 20, 1, 0, resource_kind::TEXTURE, MIP_VIEW, 0, 0],
                )
                .unwrap();
            }),
            Err(MockError::Invalid { .. })
        ));
    }

    #[test]
    fn viewports_and_scissors_stay_inside_render_passes_and_their_targets() {
        let in_pass = |command: (Op, [u32; 6])| {
            run_textures(&move |l| {
                l.push(
                    Op::BeginRenderPass,
                    &[
                        MIP_VIEW,
                        NO_TARGET,
                        NO_TARGET,
                        0,
                        0,
                        0,
                        0,
                        0,
                        pass_flags::CLEAR_COLOR,
                    ],
                )
                .unwrap();
                let (op, operands) = command;
                let count = if op == Op::SetScissor { 4 } else { 6 };
                l.push(op, &operands[..count]).unwrap();
            })
        };
        let one = 1f32.to_bits();
        assert_eq!(in_pass((Op::SetViewport, [0, 0, 4, 4, 0, one])), Ok(()));
        assert!(matches!(
            in_pass((Op::SetViewport, [2, 0, 4, 4, 0, one])),
            Err(MockError::OutOfRange { .. })
        ));
        assert!(matches!(
            in_pass((Op::SetViewport, [0, 0, 4, 4, one, 0])),
            Err(MockError::Invalid { .. })
        ));
        assert!(matches!(
            in_pass((Op::SetScissor, [0, 3, 4, 2, 0, 0])),
            Err(MockError::OutOfRange { .. })
        ));
        let in_bundle = run_textures(&|l| {
            l.push(Op::BeginBundle, &[1, format::CANVAS, format::NONE, 1])
                .unwrap();
            l.push(Op::SetScissor, &[0, 0, 1, 1]).unwrap();
        });
        assert!(matches!(in_bundle, Err(MockError::Outside { .. })));
    }

    /// A pick's readback: an id target, a buffer that two reads share, and one read of a box of
    /// 3 x 2 texels, each command checked against `commands` in place of the copy and the read.
    fn readback(commands: &[(Op, &[u32])]) -> Result<MockBackend, MockError> {
        const IDS: u32 = 1;
        let mut list = DrawList::with_capacity(256);
        let usage = texture_usage::RENDER_ATTACHMENT | texture_usage::COPY_SRC;
        texture(
            &mut list,
            IDS,
            [8, 8, 1, 1],
            format::RGBA32_UINT,
            usage,
            view::D2,
        );
        texture(
            &mut list,
            2,
            [8, 8, 1, 1],
            format::RGBA16_FLOAT,
            usage,
            view::D2,
        );
        let read = buffer_usage::MAP_READ | buffer_usage::COPY_DST;
        list.push(Op::CreateBuffer, &[3, 1024, read]).unwrap();
        for (op, operands) in commands {
            list.push(*op, operands).unwrap();
        }
        let mut mock = MockBackend::default();
        mock.replay(list.words()).map(|()| mock)
    }

    #[test]
    fn readbacks_follow_webgpus_rules_and_wait_for_their_slot() {
        // Three rows of 3 texels from (2, 4), 256 bytes apart, then a read of the box's bytes.
        let copy: &[u32] = &[1, 0, 2, 4, 0, 3, 0, 256, 2, 3, 2];
        let read: &[u32] = &[3, 0, 256 + 48, 0x1000, 37];
        let mut mock = readback(&[
            (Op::CopyTextureToBuffer, copy),
            (Op::ReadBuffer, read),
            (Op::Submit, &[]),
        ])
        .unwrap();
        let mut again = DrawList::with_capacity(64);
        again.push(Op::CopyTextureToBuffer, copy).unwrap();
        assert!(
            matches!(mock.replay(again.words()), Err(MockError::Invalid { .. })),
            "a buffer waits for its read's slot"
        );
        mock.finish_reads();
        mock.replay(again.words()).unwrap();

        let fails = |commands: &[(Op, &[u32])], message: &str| {
            let result = readback(commands);
            assert!(result.is_err(), "{message}");
            result.err().unwrap()
        };
        let unaligned = |error| matches!(error, MockError::Unaligned { .. });
        assert!(unaligned(fails(
            &[(
                Op::CopyTextureToBuffer,
                &[1, 0, 0, 0, 0, 3, 16, 256, 1, 1, 1]
            )],
            "a copy's buffer offset is a multiple of 256",
        )));
        assert!(unaligned(fails(
            &[(Op::CopyTextureToBuffer, &[1, 0, 0, 0, 0, 3, 0, 48, 1, 3, 1])],
            "a copy's bytes per row are a multiple of 256",
        )));
        fails(
            &[(
                Op::CopyTextureToBuffer,
                &[2, 0, 0, 0, 0, 3, 0, 256, 1, 1, 1],
            )],
            "a half-float texture copies as other bytes on WebGL2",
        );
        fails(
            &[(
                Op::CopyTextureToBuffer,
                &[1, 0, 0, 0, 0, 3, 768, 256, 2, 1, 2],
            )],
            "the copy's last row ends past the buffer",
        );
        fails(
            &[(
                Op::CopyTextureToBuffer,
                &[1, 0, 0, 0, 0, 3, 0, 256, 1, 1, 2],
            )],
            "the rows per image hold the height",
        );
        fails(
            &[(
                Op::CopyTextureToBuffer,
                &[1, 0, 0, 0, 0, 3, 0, 256, 1, u32::MAX, 1],
            )],
            "a width that overflows a sum does not fit",
        );
        assert!(unaligned(fails(
            &[(Op::ReadBuffer, &[3, 4, 16, 0x1000, 37])],
            "a read's offset is a multiple of 8",
        )));
        fails(
            &[(Op::ReadBuffer, &[3, 0, 6, 0x1000, 37])],
            "a read's size is a multiple of 4",
        );
        fails(
            &[(Op::ReadBuffer, &[3, 8, u32::MAX - 3, 0x1000, 37])],
            "a range that overflows a sum does not fit",
        );
        fails(
            &[(Op::ReadBuffer, &[3, 0, 16, 0x1000])],
            "a read names its control slot",
        );
        fails(
            &[
                (Op::CreateBuffer, &[4, 256, buffer_usage::COPY_DST]),
                (Op::ReadBuffer, &[4, 0, 16, 0x1000, 37]),
            ],
            "a read maps a buffer with MAP_READ usage",
        );
        fails(
            &[(
                Op::CreateBuffer,
                &[4, 256, buffer_usage::MAP_READ | buffer_usage::STORAGE],
            )],
            "a mapped buffer has no other usage than COPY_DST",
        );
        fails(
            &[
                (Op::ReadBuffer, &[3, 0, 16, 0x1000, 37]),
                (Op::ReadBuffer, &[3, 0, 16, 0x1000, 37]),
            ],
            "a buffer takes one read at a time",
        );
        readback(&[
            (Op::ReadBuffer, &[3, 0, 16, 0x1000, 37]),
            (Op::DestroyBuffer, &[3]),
            (
                Op::CreateBuffer,
                &[3, 256, buffer_usage::MAP_READ | buffer_usage::COPY_DST],
            ),
            (Op::ReadBuffer, &[3, 0, 16, 0x1000, 37]),
        ])
        .expect("destroying a buffer drops its read");
    }

    #[test]
    fn copies_and_uploads_follow_the_rules_of_both_paths() {
        let rejects = |build: &dyn Fn(&mut DrawList)| {
            matches!(run_textures(build), Err(MockError::Invalid { .. }))
        };
        assert!(
            rejects(&|l| l
                .push(
                    Op::CopyTextureToTexture,
                    &[PATTERN, 0, 0, 0, 0, IMAGES, 0, 0, 0, 0, 8, 8, 1]
                )
                .unwrap()),
            "a copy source needs COPY_SRC usage"
        );
        assert!(
            rejects(&|l| l
                .push(
                    Op::CopyTextureToTexture,
                    &[IMAGES, 0, 0, 0, 0, IMAGES, 0, 8, 8, 0, 8, 8, 1]
                )
                .unwrap()),
            "a copy within one layer overlaps itself"
        );
        assert!(
            rejects(&|l| l
                .push(
                    Op::UploadImage,
                    &[PATTERN, 0, 0, 0, 0, 8, 8, IMAGE, 0, 0, 0]
                )
                .unwrap()),
            "an image needs RENDER_ATTACHMENT usage on its texture"
        );
        assert!(
            rejects(&|l| l
                .push(Op::WriteTexture, &[DEPTHS, 0, 0, 0, 0, 4, 4, 1, 0, 64])
                .unwrap()),
            "depth textures take no writes"
        );
        assert!(
            rejects(&|l| l
                .push(Op::WriteTexture, &[PATTERN, 0, 0, 0, 0, 8, 8, 1, 0, 100])
                .unwrap()),
            "the byte length matches the box"
        );
        assert!(matches!(
            run_textures(&|l| {
                l.push(
                    Op::UploadImage,
                    &[
                        IMAGES,
                        0,
                        0,
                        0,
                        0,
                        32,
                        32,
                        IMAGE,
                        upload_flags::RELEASE,
                        0,
                        0,
                    ],
                )
                .unwrap();
                l.push(
                    Op::UploadImage,
                    &[IMAGES, 0, 0, 0, 1, 32, 32, IMAGE, 0, 0, 0],
                )
                .unwrap();
            }),
            Err(MockError::Missing { what: "image", .. })
        ));
        assert!(matches!(
            run_textures(&|l| l
                .push(
                    Op::UploadImage,
                    &[IMAGES, 0, 0, 0, 0, 33, 32, IMAGE, 0, 0, 0]
                )
                .unwrap()),
            Err(MockError::OutOfRange { .. })
        ));
        assert!(matches!(
            run_textures(&|l| l
                .push(
                    Op::UploadImage,
                    &[IMAGES, 0, 0, 0, 0, 32, 8, IMAGE, 0, 0, 25]
                )
                .unwrap()),
            Err(MockError::OutOfRange { .. })
        ));
        assert!(matches!(
            run_textures(&|l| {
                l.push(
                    Op::BeginRenderPass,
                    &[
                        0,
                        NO_TARGET,
                        NO_TARGET,
                        0,
                        0,
                        0,
                        0,
                        0,
                        pass_flags::CLEAR_COLOR,
                    ],
                )
                .unwrap();
                l.push(
                    Op::CopyTextureToTexture,
                    &[IMAGES, 0, 0, 0, 0, IMAGES, 0, 0, 0, 1, 8, 8, 1],
                )
                .unwrap();
            }),
            Err(MockError::Outside { .. })
        ));
    }

    #[test]
    fn mip_levels_are_made_for_color_arrays_outside_passes_and_images_release_once() {
        let upload = |l: &mut DrawList, flags: u32| {
            l.push(
                Op::UploadImage,
                &[IMAGES, 0, 0, 0, 0, 32, 16, IMAGE, flags, 0, 16],
            )
            .unwrap();
        };
        assert_eq!(
            run_textures(&|l| {
                l.push(Op::WriteTexture, &[MIPS, 0, 0, 0, 0, 16, 16, 1, 0, 1024])
                    .unwrap();
                l.push(Op::GenerateMipmaps, &[MIPS, 0]).unwrap();
                upload(l, 0);
                l.push(Op::ReleaseImage, &[IMAGE]).unwrap();
            }),
            Ok(())
        );
        let rule = |build: &dyn Fn(&mut DrawList)| match run_textures(build) {
            Err(MockError::Invalid { rule, .. }) => rule,
            other => panic!("expected a broken rule, got {other:?}"),
        };
        assert!(rule(&|l| l.push(Op::GenerateMipmaps, &[PATTERN, 0]).unwrap()).contains("usage"));
        assert!(
            rule(&|l| {
                texture(
                    l,
                    40,
                    [16, 16, 1, 3],
                    format::RGBA8_UNORM,
                    texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT,
                    view::D2,
                );
                l.push(Op::GenerateMipmaps, &[40, 0]).unwrap();
            })
            .contains("2d-array")
        );
        assert!(
            rule(&|l| {
                texture(
                    l,
                    40,
                    [16, 16, 1, 1],
                    format::RGBA8_UNORM,
                    texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT,
                    view::D2_ARRAY,
                );
                l.push(Op::GenerateMipmaps, &[40, 0]).unwrap();
            })
            .contains("more than one mip level")
        );
        assert!(matches!(
            run_textures(&|l| l.push(Op::GenerateMipmaps, &[MIPS, 1]).unwrap()),
            Err(MockError::OutOfRange { .. })
        ));
        assert!(matches!(
            run_textures(&|l| {
                l.push(
                    Op::BeginRenderPass,
                    &[0, NO_TARGET, NO_TARGET, 0, 0, 0, 0, 0, 0],
                )
                .unwrap();
                l.push(Op::GenerateMipmaps, &[MIPS, 0]).unwrap();
            }),
            Err(MockError::Outside { .. })
        ));
        // A released image is gone: an upload after it names nothing, and a second release does
        // nothing, as a capture's second replay of a list needs.
        let result = run_textures(&|l| {
            upload(l, upload_flags::RELEASE);
            upload(l, 0);
        });
        assert!(
            matches!(result, Err(MockError::Missing { what: "image", .. })),
            "an upload after the release: {result:?}"
        );
        assert_eq!(
            run_textures(&|l| {
                upload(l, upload_flags::RELEASE);
                l.push(Op::ReleaseImage, &[IMAGE]).unwrap();
            }),
            Ok(())
        );
    }

    #[test]
    fn a_pass_cannot_read_a_texture_it_draws_into() {
        let loop_back = run_textures(&|l| {
            l.push(
                Op::BeginRenderPass,
                &[
                    NO_TARGET,
                    NO_TARGET,
                    DEPTH_LAYER,
                    0,
                    0,
                    0,
                    0,
                    0,
                    pass_flags::CLEAR_DEPTH,
                ],
            )
            .unwrap();
            l.push(Op::SetPipeline, &[2]).unwrap();
            l.push(Op::SetBindGroup, &[1, 3, 0]).unwrap();
        });
        assert!(
            matches!(loop_back, Err(MockError::Invalid { rule, .. }) if rule.contains("draws into")),
            "{loop_back:?}"
        );
    }

    /// Replays the shared setup, then `build`'s commands, then a submit.
    fn run_buffers(build: &dyn Fn(&mut DrawList)) -> Result<(), MockError> {
        let mut list = DrawList::with_capacity(256);
        setup(&mut list);
        list.push(Op::ResizeCanvas, &[64, 64]).unwrap();
        build(&mut list);
        list.push(Op::Submit, &[]).unwrap();
        MockBackend::default().replay(list.words())
    }

    /// Draws the setup's bucket in a scene pass of its own.
    fn draw_in_a_pass(list: &mut DrawList) {
        begin_scene_pass(list);
        draw_bucket(list);
        list.push(Op::EndRenderPass, &[]).unwrap();
    }

    #[test]
    fn a_bind_group_of_a_buffer_made_again_is_rejected_until_it_is_made_again_too() {
        let remake_uniforms = |l: &mut DrawList| {
            l.push(
                Op::CreateBuffer,
                &[3, 1024, buffer_usage::UNIFORM | buffer_usage::COPY_DST],
            )
            .unwrap();
        };
        let stale = MockError::StaleGroup {
            op: Op::SetBindGroup,
            group: 1,
            buffer: 3,
        };
        assert_eq!(
            run_buffers(&|l| {
                remake_uniforms(l);
                draw_in_a_pass(l);
            }),
            Err(stale)
        );
        assert_eq!(
            run_buffers(&|l| {
                l.push(Op::DestroyBuffer, &[3]).unwrap();
                remake_uniforms(l);
                draw_in_a_pass(l);
            }),
            Err(MockError::StaleGroup {
                op: Op::SetBindGroup,
                group: 1,
                buffer: 3,
            }),
            "a destroy and a new buffer under the same id leave the group stale"
        );
        // A bundle looks its groups up when it runs, so the group it names must be current then.
        assert_eq!(
            run_buffers(&|l| {
                l.push(
                    Op::BeginBundle,
                    &[9, format::CANVAS, format::DEPTH32_FLOAT, 4],
                )
                .unwrap();
                draw_bucket(l);
                l.push(Op::EndBundle, &[]).unwrap();
                remake_uniforms(l);
                begin_scene_pass(l);
                l.push(Op::ExecuteBundles, &[1, 9]).unwrap();
                l.push(Op::EndRenderPass, &[]).unwrap();
            }),
            Err(MockError::StaleGroup {
                op: Op::ExecuteBundles,
                group: 1,
                buffer: 3,
            })
        );
        assert_eq!(
            run_buffers(&|l| {
                remake_uniforms(l);
                l.push(Op::CreateBindGroup, &[1, layout::FRAME, 1, 0, 0, 3, 0, 256])
                    .unwrap();
                draw_in_a_pass(l);
            }),
            Ok(()),
            "a group made again binds the new buffer"
        );
    }

    #[test]
    fn a_buffer_binding_past_its_buffer_is_rejected() {
        let group = |offset: u32, size: u32| {
            run_buffers(&|l| {
                l.push(Op::CreateBuffer, &[900, 1024, buffer_usage::UNIFORM])
                    .unwrap();
                l.push(
                    Op::CreateBindGroup,
                    &[901, 0, 1, 0, resource_kind::BUFFER, 900, offset, size],
                )
                .unwrap();
            })
        };
        assert_eq!(group(0, 1024), Ok(()));
        assert_eq!(group(0, 0), Ok(()), "a size of 0 takes the rest");
        assert_eq!(group(1024, 0), Ok(()));
        assert!(
            matches!(group(0, 1028), Err(MockError::Invalid { rule, .. }) if rule.contains("passes the buffer's end")),
            "{:?}",
            group(0, 1028)
        );
        assert!(
            matches!(group(1024, 4), Err(MockError::Invalid { rule, .. }) if rule.contains("passes the buffer's end")),
            "{:?}",
            group(1024, 4)
        );
        assert!(
            matches!(group(4, 0), Err(MockError::Invalid { rule, .. }) if rule.contains("offset alignment")),
            "{:?}",
            group(4, 0)
        );
        assert!(
            matches!(group(0, 6), Err(MockError::Invalid { rule, .. }) if rule.contains("32-bit")),
            "{:?}",
            group(0, 6)
        );
    }

    #[test]
    fn vertex_and_index_ranges_past_their_buffers_are_rejected() {
        let set = |op: Op, offset: u32, size: u32| {
            run_buffers(&|l| {
                begin_scene_pass(l);
                if op == Op::SetVertexBuffer {
                    l.push(op, &[0, 1, offset, size]).unwrap();
                } else {
                    l.push(op, &[2, index_format::UINT16, offset, size])
                        .unwrap();
                }
                l.push(Op::EndRenderPass, &[]).unwrap();
            })
        };
        assert_eq!(set(Op::SetVertexBuffer, 0, 4096), Ok(()));
        assert_eq!(set(Op::SetVertexBuffer, 0, 0), Ok(()));
        assert_eq!(set(Op::SetIndexBuffer, 4, 0), Ok(()));
        for (op, offset, size) in [
            (Op::SetVertexBuffer, 0, 4100),
            (Op::SetIndexBuffer, 0, 1028),
            (Op::SetVertexBuffer, 2, 4),
        ] {
            assert!(
                matches!(
                    set(op, offset, size),
                    Err(MockError::Invalid { rule, .. })
                        if rule.contains("32-bit") || rule.contains("passes the buffer's end")
                ),
                "{op:?} {offset} {size}: {:?}",
                set(op, offset, size)
            );
        }
    }

    #[test]
    fn an_indirect_draw_past_its_buffer_is_rejected() {
        let draw = |offset: u32| {
            run_buffers(&|l| {
                begin_scene_pass(l);
                l.push(Op::SetPipeline, &[1]).unwrap();
                l.push(Op::SetBindGroup, &[0, 1, 1, 256]).unwrap();
                l.push(Op::SetVertexBuffer, &[0, 1, 0, 0]).unwrap();
                l.push(Op::SetIndexBuffer, &[2, index_format::UINT16, 0, 0])
                    .unwrap();
                l.push(Op::DrawIndexedIndirect, &[4, offset]).unwrap();
                l.push(Op::EndRenderPass, &[]).unwrap();
            })
        };
        assert_eq!(draw(44), Ok(()));
        assert!(
            matches!(draw(48), Err(MockError::Invalid { rule, .. }) if rule.contains("pass the buffer's end")),
            "{:?}",
            draw(48)
        );
        assert!(
            matches!(draw(2), Err(MockError::Invalid { rule, .. }) if rule.contains("32-bit")),
            "{:?}",
            draw(2)
        );
    }

    #[test]
    fn a_buffer_made_again_after_a_use_in_the_same_submit_is_rejected() {
        let remake_vertices = |l: &mut DrawList| {
            l.push(
                Op::CreateBuffer,
                &[1, 8192, buffer_usage::VERTEX | buffer_usage::COPY_DST],
            )
            .unwrap();
        };
        assert_eq!(
            run_buffers(&|l| {
                draw_in_a_pass(l);
                remake_vertices(l);
            }),
            Err(MockError::DestroyedInUse {
                op: Op::CreateBuffer,
                id: 1
            })
        );
        assert_eq!(
            run_buffers(&|l| {
                draw_in_a_pass(l);
                l.push(Op::DestroyBuffer, &[1]).unwrap();
            }),
            Err(MockError::DestroyedInUse {
                op: Op::DestroyBuffer,
                id: 1
            })
        );
        assert_eq!(
            run_buffers(&|l| {
                draw_in_a_pass(l);
                l.push(Op::Submit, &[]).unwrap();
                remake_vertices(l);
                draw_in_a_pass(l);
            }),
            Ok(()),
            "a submit ends the uses, and the GPU keeps a destroyed buffer for the work it holds"
        );
    }

    #[test]
    fn a_write_after_a_use_in_the_same_submit_is_rejected() {
        let late_write = run_textures(&|l| {
            l.push(
                Op::BeginRenderPass,
                &[
                    0,
                    NO_TARGET,
                    NO_TARGET,
                    0,
                    0,
                    0,
                    0,
                    0,
                    pass_flags::CLEAR_COLOR,
                ],
            )
            .unwrap();
            l.push(Op::SetPipeline, &[4]).unwrap();
            l.push(Op::SetBindGroup, &[1, 3, 0]).unwrap();
            l.push(Op::Draw, &[6, 1, 0, 0]).unwrap();
            l.push(Op::EndRenderPass, &[]).unwrap();
            l.push(
                Op::WriteTexture,
                &[PATTERN, 0, 0, 0, 1, 8, 8, 1, 0x1000, 8 * 8 * 4],
            )
            .unwrap();
        });
        assert_eq!(
            late_write,
            Err(MockError::WriteAfterUse {
                op: Op::WriteTexture,
                what: "texture",
                id: PATTERN
            })
        );
        let after_submit = run_textures(&|l| {
            l.push(
                Op::BeginRenderPass,
                &[
                    0,
                    NO_TARGET,
                    NO_TARGET,
                    0,
                    0,
                    0,
                    0,
                    0,
                    pass_flags::CLEAR_COLOR,
                ],
            )
            .unwrap();
            l.push(Op::SetPipeline, &[4]).unwrap();
            l.push(Op::SetBindGroup, &[1, 3, 0]).unwrap();
            l.push(Op::Draw, &[6, 1, 0, 0]).unwrap();
            l.push(Op::EndRenderPass, &[]).unwrap();
            l.push(Op::Submit, &[]).unwrap();
            l.push(
                Op::WriteTexture,
                &[PATTERN, 0, 0, 0, 1, 8, 8, 1, 0x1000, 8 * 8 * 4],
            )
            .unwrap();
        });
        assert_eq!(after_submit, Ok(()), "a submit ends the uses");
        let buffer_after_clear = run_textures(&|l| {
            l.push(Op::ClearBuffer, &[3, 0, 256]).unwrap();
            l.push(Op::WriteBuffer, &[3, 0, 0x1000, 64]).unwrap();
        });
        assert!(matches!(
            buffer_after_clear,
            Err(MockError::WriteAfterUse {
                what: "buffer",
                id: 3,
                ..
            })
        ));
    }

    /// Binds one group of `layout` at `index` and draws the pipeline `template` under `id`.
    fn draw_with_one_group(
        template: u32,
        id: u32,
        index: u32,
        layout: u32,
    ) -> Result<(), MockError> {
        draw_with_groups(template, 0, id, &[(index, layout)])
    }

    /// Binds a group of each layout at its index and draws the build of `template` whose
    /// permutation is `permutation`, under `id`.
    fn draw_with_groups(
        template: u32,
        permutation: u32,
        id: u32,
        groups: &[(u32, u32)],
    ) -> Result<(), MockError> {
        let mut list = DrawList::with_capacity(64);
        list.push(Op::ResizeCanvas, &[256, 256]).unwrap();
        list.push(
            Op::CreateRenderPipeline,
            &[
                id,
                template,
                permutation,
                format::CANVAS,
                format::NONE,
                1,
                0,
                0,
                0,
                0,
            ],
        )
        .unwrap();
        for (k, &(_, layout)) in groups.iter().enumerate() {
            list.push(Op::CreateBindGroup, &[k as u32 + 1, layout, 0])
                .unwrap();
        }
        list.push(
            Op::BeginRenderPass,
            &[
                0,
                NO_TARGET,
                NO_TARGET,
                0,
                0,
                0,
                0,
                0,
                pass_flags::CLEAR_COLOR | pass_flags::STORE_COLOR,
            ],
        )
        .unwrap();
        list.push(Op::SetPipeline, &[id]).unwrap();
        for (k, &(index, _)) in groups.iter().enumerate() {
            list.push(Op::SetBindGroup, &[index, k as u32 + 1, 0])
                .unwrap();
        }
        list.push(Op::Draw, &[3, 1, 0, 0]).unwrap();
        list.push(Op::EndRenderPass, &[]).unwrap();
        MockBackend::default().replay(list.words())
    }

    #[test]
    fn a_group_that_the_pipeline_does_not_bind_at_its_index_is_rejected() {
        // The final pass reads the scene color through its own group, and its bloom build reads
        // bloom's levels through another. A draw that binds one where the other belongs draws
        // nothing on a device: WebGPU refuses the group's layout against the pipeline's.
        assert_eq!(
            draw_with_one_group(template::FINAL, 1, 0, layout::FINAL),
            Ok(())
        );
        assert_eq!(
            draw_with_one_group(template::FINAL, 1, 0, layout::FINAL_BLOOM),
            Err(MockError::WrongGroup {
                op: Op::Draw,
                template: template::FINAL,
                index: 0,
                layout: layout::FINAL_BLOOM,
            })
        );
        // The same for a group bound at an index the template has no group at.
        assert_eq!(
            draw_with_one_group(template::BLOOM, 1, 1, layout::BLOOM),
            Err(MockError::WrongGroup {
                op: Op::Draw,
                template: template::BLOOM,
                index: 1,
                layout: layout::BLOOM,
            })
        );
        // A custom material's template takes the layouts its page decides, so the mock judges none.
        assert_eq!(
            draw_with_one_group(template::CUSTOM_FIRST, 1, 3, layout::MATERIAL_MAPS),
            Ok(())
        );
    }

    #[test]
    fn a_parallax_build_takes_the_parallax_groups_and_no_other_build_does() {
        use layout::{FRAME, FRAME_PARALLAX, MATERIAL_MAPS, MATERIAL_MAPS_PARALLAX};
        // WebGPU lays out a build with parallax with the parallax forms of the frame group and the
        // maps group, and every other build with the plain forms, so either group in the other's
        // place fails the draw.
        let parallax = permutation::PARALLAX | permutation::DISPLACEMENT;
        let standard = template::INSTANCED_STANDARD_MAPS;
        let draw = |build: u32, groups: &[(u32, u32)]| draw_with_groups(standard, build, 1, groups);
        let wrong = |index: u32, layout: u32| {
            Err(MockError::WrongGroup {
                op: Op::Draw,
                template: standard,
                index,
                layout,
            })
        };
        assert_eq!(draw(0, &[(0, FRAME), (1, MATERIAL_MAPS)]), Ok(()));
        assert_eq!(
            draw(
                parallax,
                &[(0, FRAME_PARALLAX), (1, MATERIAL_MAPS_PARALLAX)]
            ),
            Ok(())
        );
        assert_eq!(
            draw(parallax, &[(0, FRAME), (1, MATERIAL_MAPS_PARALLAX)]),
            wrong(0, FRAME)
        );
        assert_eq!(
            draw(parallax, &[(0, FRAME_PARALLAX), (1, MATERIAL_MAPS)]),
            wrong(1, MATERIAL_MAPS)
        );
        assert_eq!(
            draw(0, &[(0, FRAME_PARALLAX), (1, MATERIAL_MAPS)]),
            wrong(0, FRAME_PARALLAX)
        );
        assert_eq!(
            draw(0, &[(0, FRAME), (1, MATERIAL_MAPS_PARALLAX)]),
            wrong(1, MATERIAL_MAPS_PARALLAX)
        );
        // WebGL2 has no parallax forms, and binds the maps after its draws' and instances' groups.
        assert_eq!(draw(parallax, &[(0, FRAME), (3, MATERIAL_MAPS)]), Ok(()));
        // A shadow caster that reads no maps has no maps group, so the parallax maps group that a
        // caster with parallax left bound before it is not part of its draw.
        assert_eq!(
            draw_with_groups(
                template::SHADOW_DEPTH,
                0,
                1,
                &[(0, layout::DEPTH), (1, MATERIAL_MAPS_PARALLAX)]
            ),
            Ok(())
        );
    }

    #[test]
    fn every_engine_template_names_the_groups_the_mock_judges() {
        for &(name, id) in template::NAMES
            .iter()
            .filter(|(_, id)| *id < template::CUSTOM_FIRST)
        {
            let groups = groups::of(id).unwrap_or_else(|| panic!("{name} has no groups"));
            assert!(!groups.is_empty(), "{name} binds no group");
        }
        assert!(groups::of(template::CUSTOM_FIRST).is_none());
    }

    #[test]
    fn compressed_textures_need_their_capability_and_take_whole_blocks() {
        use texture_usage::{COPY_DST, COPY_SRC, RENDER_ATTACHMENT, TEXTURE_BINDING};
        const ASTC: u32 = 40;
        let run = |caps: Capabilities, build: &dyn Fn(&mut DrawList)| {
            let mut list = DrawList::with_capacity(256);
            build(&mut list);
            MockBackend::with_capabilities(caps).replay(list.words())
        };
        let astc = |l: &mut DrawList, size: [u32; 4], usage: u32| {
            texture(
                l,
                ASTC,
                size,
                format::ASTC_4X4_UNORM_SRGB,
                usage,
                view::D2_ARRAY,
            )
        };
        let sampled = TEXTURE_BINDING | COPY_DST;
        let invalid = |result| matches!(result, Err(MockError::Invalid { .. }));
        assert!(
            invalid(run(Capabilities::TEXTURE_BC, &|l| astc(
                l,
                [8, 8, 1, 1],
                sampled
            ))),
            "ASTC needs its capability"
        );
        let caps = Capabilities::TEXTURE_ASTC;
        assert!(
            invalid(run(caps, &|l| astc(l, [6, 8, 1, 1], sampled))),
            "level 0 holds whole blocks"
        );
        assert!(
            invalid(run(caps, &|l| astc(
                l,
                [8, 8, 1, 1],
                sampled | RENDER_ATTACHMENT
            ))),
            "no pass draws into a compressed texture"
        );
        // Levels of 12 x 8, 6 x 4 and 3 x 2 texels: 3 x 2, 2 x 1 and 1 x 1 blocks of 16 bytes.
        let levels = |l: &mut DrawList| {
            astc(l, [12, 8, 2, 3], sampled | COPY_SRC);
            l.push(Op::WriteTexture, &[ASTC, 0, 0, 0, 0, 12, 8, 2, 0, 12 * 16])
                .unwrap();
            l.push(Op::WriteTexture, &[ASTC, 1, 0, 0, 1, 6, 4, 1, 0, 2 * 16])
                .unwrap();
            l.push(Op::WriteTexture, &[ASTC, 2, 0, 0, 0, 3, 2, 1, 0, 16])
                .unwrap();
        };
        assert_eq!(run(caps, &levels), Ok(()));
        let write = |at: [u32; 3], size: [u32; 2], bytes: u32| {
            move |l: &mut DrawList| {
                astc(l, [12, 8, 1, 3], sampled | COPY_SRC);
                l.push(
                    Op::WriteTexture,
                    &[ASTC, at[0], at[1], at[2], 0, size[0], size[1], 1, 0, bytes],
                )
                .unwrap();
            }
        };
        assert_eq!(
            run(caps, &write([0, 0, 4], [12, 4], 3 * 16)),
            Ok(()),
            "a band of one row of blocks"
        );
        assert!(
            invalid(run(caps, &write([0, 0, 2], [12, 4], 3 * 16))),
            "a band starts on a block"
        );
        assert!(
            invalid(run(caps, &write([0, 0, 0], [6, 4], 32))),
            "a band covers whole blocks unless it reaches the level's edge"
        );
        assert!(
            invalid(run(caps, &write([0, 0, 0], [12, 8], 12 * 16 * 4))),
            "the byte length counts blocks, not texels"
        );
        assert!(
            invalid(run(caps, &|l| {
                astc(l, [8, 8, 2, 1], sampled | COPY_SRC);
                l.push(
                    Op::CopyTextureToTexture,
                    &[ASTC, 0, 0, 0, 0, ASTC, 0, 0, 0, 1, 8, 8, 1],
                )
                .unwrap();
            })),
            "compatibility mode copies no compressed texels"
        );
    }

    #[test]
    fn samplers_and_textures_stay_within_the_portable_budget() {
        let rejects = |build: &dyn Fn(&mut DrawList)| {
            matches!(run_textures(build), Err(MockError::Invalid { .. }))
        };
        assert!(
            rejects(&|l| sampler(l, 5, filter::NEAREST, compare::NONE, 4)),
            "anisotropy needs linear filters"
        );
        assert!(
            rejects(&|l| texture(
                l,
                30,
                [8192, 8, 1, 1],
                format::RGBA8_UNORM,
                texture_usage::COPY_DST,
                view::D2
            )),
            "8192 pixels is past the portable budget"
        );
        assert!(
            rejects(&|l| texture(
                l,
                30,
                [8, 8, 2, 1],
                format::RGBA8_UNORM,
                texture_usage::COPY_DST,
                view::D2
            )),
            "a 2d binding view has one layer"
        );
        assert!(
            rejects(&|l| texture(
                l,
                30,
                [8, 8, 1, 5],
                format::RGBA8_UNORM,
                texture_usage::COPY_DST,
                view::D2
            )),
            "an 8 x 8 texture has at most 4 mip levels"
        );
        let msaa_float16 = |l: &mut DrawList| {
            l.push(
                Op::CreateTexture,
                &[
                    30,
                    8,
                    8,
                    1,
                    format::RGBA16_FLOAT,
                    texture_usage::RENDER_ATTACHMENT,
                    4,
                    1,
                    view::D2,
                ],
            )
            .unwrap();
        };
        assert!(
            rejects(&msaa_float16),
            "compatibility mode has no MSAA on 16-bit floats"
        );
        let mut list = DrawList::with_capacity(16);
        msaa_float16(&mut list);
        let caps = Capabilities::MSAA_FLOAT16;
        assert_eq!(
            MockBackend::with_capabilities(caps).replay(list.words()),
            Ok(())
        );
    }

    #[test]
    fn cube_and_3d_textures_take_writes_copies_and_draws_as_every_path_allows() {
        use texture_usage::{COPY_DST, COPY_SRC, RENDER_ATTACHMENT, TEXTURE_BINDING};
        const CUBE: u32 = 50;
        const VOLUME: u32 = 51;
        const PACKED: u32 = 52;
        const FACE: u32 = 53;
        let cube = |l: &mut DrawList, id: u32, size: u32, texels: u32, usage: u32| {
            texture(l, id, [size, size, 6, 3], texels, usage, view::CUBE)
        };
        let made = |l: &mut DrawList| {
            cube(
                l,
                CUBE,
                8,
                format::RGBA16_FLOAT,
                TEXTURE_BINDING | COPY_DST | COPY_SRC | RENDER_ATTACHMENT,
            );
            texture(
                l,
                VOLUME,
                [8, 8, 4, 2],
                format::RGBA8_UNORM,
                TEXTURE_BINDING | COPY_DST,
                view::D3,
            );
            cube(
                l,
                PACKED,
                4,
                format::RGB9E5_UFLOAT,
                TEXTURE_BINDING | COPY_DST,
            );
        };
        // Writes of every face of a level at once and of one depth slice of a 3D level, an image
        // into one face, a copy between faces, and a view of one face's level to draw into.
        let frame = |l: &mut DrawList| {
            made(l);
            l.push(
                Op::WriteTexture,
                &[CUBE, 0, 0, 0, 0, 8, 8, 6, 0, 8 * 8 * 6 * 8],
            )
            .unwrap();
            l.push(
                Op::WriteTexture,
                &[PACKED, 1, 0, 0, 0, 2, 2, 6, 0, 2 * 2 * 6 * 4],
            )
            .unwrap();
            l.push(
                Op::WriteTexture,
                &[VOLUME, 1, 0, 0, 1, 4, 4, 1, 0, 4 * 4 * 4],
            )
            .unwrap();
            l.push(Op::UploadImage, &[CUBE, 0, 0, 0, 3, 8, 8, IMAGE, 0, 0, 0])
                .unwrap();
            l.push(Op::Submit, &[]).unwrap();
            l.push(
                Op::CopyTextureToTexture,
                &[CUBE, 0, 0, 0, 0, CUBE, 0, 0, 0, 5, 8, 8, 1],
            )
            .unwrap();
            l.push(Op::CreateTextureView, &[FACE, CUBE, 1, 2]).unwrap();
        };
        assert_eq!(run_textures(&frame), Ok(()));
        let rejects = |build: &dyn Fn(&mut DrawList)| {
            matches!(run_textures(build), Err(MockError::Invalid { .. }))
        };
        assert!(
            rejects(&|l| texture(
                l,
                CUBE,
                [8, 8, 5, 1],
                format::RGBA8_UNORM,
                TEXTURE_BINDING,
                view::CUBE
            )),
            "a cube has 6 faces"
        );
        assert!(
            rejects(&|l| texture(
                l,
                CUBE,
                [8, 4, 6, 1],
                format::RGBA8_UNORM,
                TEXTURE_BINDING,
                view::CUBE
            )),
            "a cube's faces are square"
        );
        assert!(
            rejects(&|l| cube(l, CUBE, 4096, format::RGBA8_UNORM, TEXTURE_BINDING)),
            "WebGL2 may allow no cube faces larger than 2,048 texels"
        );
        assert!(
            rejects(&|l| texture(
                l,
                VOLUME,
                [8, 8, 512, 1],
                format::RGBA8_UNORM,
                TEXTURE_BINDING,
                view::D3
            )),
            "WebGL2 may allow no 3D texture deeper than 256 texels"
        );
        assert!(
            rejects(&|l| texture(
                l,
                VOLUME,
                [8, 8, 8, 1],
                format::RGBA8_UNORM,
                TEXTURE_BINDING | RENDER_ATTACHMENT,
                view::D3
            )),
            "nothing draws into a 3D texture"
        );
        assert!(
            rejects(&|l| texture(
                l,
                PACKED,
                [8, 8, 1, 1],
                format::RGB9E5_UFLOAT,
                TEXTURE_BINDING | RENDER_ATTACHMENT,
                view::D2
            )),
            "no path draws into rgb9e5ufloat"
        );
        assert!(
            rejects(&|l| {
                made(l);
                l.push(
                    Op::CopyTextureToTexture,
                    &[PACKED, 0, 0, 0, 0, PACKED, 0, 0, 0, 1, 4, 4, 1],
                )
                .unwrap();
            }),
            "WebGL2 cannot copy rgb9e5ufloat"
        );
        assert!(
            rejects(&|l| {
                made(l);
                l.push(Op::UploadImage, &[VOLUME, 0, 0, 0, 0, 8, 8, IMAGE, 0, 0, 0])
                    .unwrap();
            }),
            "images upload into 2D textures only"
        );
        // A 3D texture's depth halves at each level, as its width and height do.
        let deep_write = |l: &mut DrawList| {
            made(l);
            l.push(
                Op::WriteTexture,
                &[VOLUME, 1, 0, 0, 0, 4, 4, 4, 0, 4 * 4 * 4 * 4],
            )
            .unwrap();
        };
        assert!(matches!(
            run_textures(&deep_write),
            Err(MockError::OutOfRange { .. })
        ));
        assert_eq!(view::level_layers(view::D3, 4, 1), 2);
        assert_eq!(view::level_layers(view::CUBE, 6, 2), 6);
        assert!(
            rejects(&|l| {
                made(l);
                l.push(Op::GenerateMipmaps, &[CUBE, 0]).unwrap();
            }),
            "mip levels are made for 2d-array textures only"
        );
        let generate = |texture: u32, generator: u32| {
            run_textures(&move |l: &mut DrawList| {
                made(l);
                l.push(Op::GenerateTexture, &[texture, generator]).unwrap();
            })
        };
        assert_eq!(generate(PACKED, GENERATOR), Ok(()));
        assert!(
            matches!(generate(CUBE, GENERATOR), Err(MockError::Invalid { .. })),
            "generators fill rgb9e5ufloat cubes only"
        );
        assert!(matches!(
            generate(PACKED, IMAGE),
            Err(MockError::Missing {
                what: "generator",
                ..
            })
        ));
    }
}
