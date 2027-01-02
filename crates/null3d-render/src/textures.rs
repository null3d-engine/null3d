//! Textures on the GPU: the 2D texture arrays that textures of one size, format and mip count
//! share, the samplers and bind groups that materials draw them with, and the uploads that fill
//! them.
//!
//! # Arrays and layers
//!
//! Each texture takes one layer of an array whose key is its size, format and mip count. Materials
//! that sample textures of one array with one sampler share one bind group, and each material's
//! entry in the maps table names its layer. An array starts with a few layers and doubles when it
//! fills: the draw list makes the larger texture, copies every mip level of the old one into it,
//! and the next frame's list releases the old one. An array holds at most [`MAX_LAYERS`] layers,
//! the iPad's limit, and a key with more textures starts another array. A texture of several
//! layers has an array of its own, with exactly its layers. So does a texture in a compressed
//! format: compatibility mode copies no compressed texels, so its array could never grow.
//!
//! WebGL2 gives each shader stage only 16 texture units, so there a standard material's maps do
//! not take a binding per map slot. They share a few units instead (see
//! [`TextureStore::shared_map_group`]): maps whose textures share an array and a sampler share a
//! unit, and the material's row names each map's unit beside its layer. A material whose maps
//! need more units than there are draws without the maps that come last in
//! [`MapSlot::SHARING_ORDER`].
//!
//! # Images, data and uploads
//!
//! A texture's texels come from an image or from data. An image travels to the thread that draws
//! on its own, and gets the next image id. Ids step and compare as frame numbers do (see
//! [`null3d_core::frames`]), so they go round after about 4 billion images. That thread notes the
//! newest id it received, and ids arrive in the order they were sent, so every id up to that one
//! has arrived. Data lives in engine memory, in a slot of the store, and is ready at once. Uploads
//! take turns in the queue's order, which the next paragraph gives. Each frame uploads at most its
//! byte budget: a large texture goes up a band of rows per frame, or of rows of blocks in a
//! compressed format. Texels that bring their own mip levels, as a KTX2 file's do, upload each
//! level in turn. After a frame's uploads, each texture that finished and asked for mip levels
//! makes them on the GPU. A material draws without its map until the map's texels are on the GPU,
//! so a texture on its way looks like no texture.
//!
//! Each texture belongs to a residency group, which a load names: group 0, the first view, unless
//! the texture is set to another. The queue orders the waiting textures by group, the first view
//! first, then by whether the upload is a texture's first map or the hidden full chain that follows
//! it, then by the load's priority, higher first, and then in the order they got their texels. The
//! store counts the textures of each group whose first map waits, and those whose full chain is not
//! up. The first frame waits only for the first view's first maps, so later groups and full chains
//! upload behind them. A texture's group or priority moves it in the queue at once, so no frame
//! sorts it.
//!
//! A progressive texture uploads a chain without its largest levels first, and a hidden texture
//! uploads the full chain behind it and swaps in as a load again does. Data for the full chain
//! stays in engine memory until the swap, and the first map reads past the held levels there, so
//! the page downloads nothing twice.
//!
//! A capture replays a frame's list a second time. A list therefore never releases what it uses
//! itself, and replaying it again gives the same textures. An image is released by a later
//! frame's list; data is freed once the thread that draws has taken a later frame.
//!
//! Texels of another size move a texture to an array of that size, and so to another bind group.
//!
//! # 3D textures
//!
//! A 3D texture, such as a color grading table (see [`crate::grading`]), has a texture of its own
//! whose layers are its depth slices, and filtering blends between the slices. Its texels come
//! from data alone, a band of rows of a slice at a time, as the layers of an array do. It has no
//! mip levels and no bind group of the store's: the pass that reads it binds it by its GPU id,
//! which [`TextureStore::ready_volume`] gives once its texels are on the GPU.
//!
//! # Cube textures
//!
//! A cube texture, such as an environment map (see [`crate::environment`]), has a texture of its
//! own whose six layers are its faces, in the order +X, -X, +Y, -Y, +Z, -Z. Its texels come from
//! data alone, with every mip level, each level's faces in turn, as a KTX2 file holds them. Like a
//! 3D texture, it has no bind group of the store's: the frame's group binds it by its GPU id, which
//! [`TextureStore::ready_cube`] gives once its texels are on the GPU.
//!
//! A cube texture's texels can also come from a generator, which the thread that draws runs on
//! the GPU, such as the built-in room environment's. A generator takes the next image id and waits
//! for the thread that draws as an image does: that thread counts it once the generator's code has
//! loaded and its pipelines are built, so the generator runs as soon as the list names it. The
//! first frame after the generator arrives records one command that fills every level, outside
//! the upload budget and before the frame's passes, so that frame already draws with the texture.
//! The store keeps the generator, so a new GPU device fills the texture again.
//!
//! Formats come by code, and every byte count goes through [`format::level_bytes`], so formats
//! stored in blocks of texels can join the array keys and the uploads.
//!
//! # Textures of passes
//!
//! A texture of a pass shows the target that a view other than the camera's draws (see
//! [`crate::view`]). The render graph makes and owns that target, a texture array of one layer, so
//! the store makes no GPU texture for it: it takes the target's GPU id from the frame builder in
//! each frame ([`TextureStore::set_pass_target`]), and binds it as it binds an array of its own.
//! The texture draws once the graph made the target, and the bind groups that bind it are made
//! again whenever the graph makes the target again. A bind group knows the views whose targets it
//! binds ([`TextureStore::group_pass_views`]), so a view can leave out the objects that would
//! sample the texture it draws into.
//!
//! # A new GPU device
//!
//! The thread that draws closes an image once the frame whose list releases it has run. When the
//! browser replaces the GPU, a texture whose image or data is still there uploads again. A texture
//! whose texels are gone keeps its layer and draws as without a map until it gets new texels.

use null3d_core::bitset::Bitset;
use null3d_core::error::CoreError;
use null3d_core::frames::{FIRST_FRAME, frame_after, next_frame};
use null3d_core::handle::{Handle, SlotAllocator};
use null3d_gpu::caps::{CUBE_TEXTURE_SIZE, TEXTURE_3D_SIZE};
use null3d_gpu::drawlist::{
    DrawList, Op, address, compare, filter, format, layout, resource_kind, texture_usage,
    upload_flags, view,
};

use crate::frame::{RecordError, address as memory_address, words_as_bytes};
use crate::materials::MapSlot;

pub mod budget;

/// The most layers in one texture array: WebGPU's default limit, which the iPad keeps.
pub const MAX_LAYERS: u32 = 256;
/// The most layers of an array that textures share when it is first made.
pub const FIRST_LAYERS: u32 = 4;
/// The GPU bytes that an array of small textures takes when it is first made, at most: an array of
/// larger textures starts with fewer layers, down to one.
pub const FIRST_ARRAY_BYTES: u64 = 8 * 1024 * 1024;
/// The most GPU bytes of an array that textures share, or one layer where a layer takes more. A key
/// with more textures starts another array, so growing an array copies at most this much, and the
/// old and new GPU textures together hold at most half again as much for a frame.
pub const ARRAY_BYTES_CAP: u64 = 128 * 1024 * 1024;
/// The most textures that live at once.
pub const MAX_TEXTURES: u32 = 4095;
/// The most arrays that a store makes. An array stays when its last texture leaves, so the count
/// grows with each new size and format. Every array takes two GPU ids, and this many fit in the
/// builders' room for them.
pub const MAX_ARRAYS: u32 = 500_000;
/// The group of a texture that has no bind group of the store's: a 3D or a cube texture.
const NO_GROUP: u32 = u32::MAX;
/// The bytes that one frame uploads, until the quality preset sets another budget.
pub const DEFAULT_UPLOAD_BUDGET: u32 = 4 * 1024 * 1024;
/// The most mip levels that a progressive upload holds back from a texture's first map.
pub const MAX_HOLD_BACK_LEVELS: u32 = 3;
/// The largest anisotropy that samplers use, until the quality preset caps it lower.
pub const DEFAULT_MAX_ANISOTROPY: u32 = 16;
/// The residency groups that textures may belong to, the first view's group 0 among them, one bit
/// of a mask each. Every mask of them, and its complement, stays a small integer in the browsers'
/// JavaScript engines. V8's small integers hold 31 bits, so a mask with either of the two highest
/// bits of a `u32` set would be a boxed number, allocated at each read of it in a frame.
pub const RESIDENCY_GROUPS: u32 = 30;

/// The GPU ids that the store gives its objects, which the frame builder keeps free for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureIds {
    /// Array `a` takes texture ids `first_texture + 2a` and the one after it, in turn, as it grows.
    pub first_texture: u32,
    /// Sampler `s` has id `first_sampler + s`.
    pub first_sampler: u32,
    /// Bind group `g` has id `first_group + g`.
    pub first_group: u32,
}

/// How a texture is sampled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Sampling {
    /// The address modes (`address::*`) along u and v.
    pub wrap: [u32; 2],
    /// The filters (`filter::*`) of magnified texels, of minified texels and between mip levels.
    pub mag_filter: u32,
    pub min_filter: u32,
    pub mip_filter: u32,
    /// The anisotropy asked for, 1 for none. Samplers use at most the store's cap, and none when
    /// a filter is nearest.
    pub anisotropy: u32,
}

impl Default for Sampling {
    /// three.js's defaults: clamped at the edges, linear filters, no anisotropy.
    fn default() -> Self {
        Self {
            wrap: [address::CLAMP_TO_EDGE; 2],
            mag_filter: filter::LINEAR,
            min_filter: filter::LINEAR,
            mip_filter: filter::LINEAR,
            anisotropy: 1,
        }
    }
}

/// How a texture's colors hold its alpha. The browser multiplies an image's stored colors by
/// their alpha as it decodes the image, so an sRGB texture's colors are multiplied while encoded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Premultiplied {
    /// The colors are straight, or the texture has no image.
    No,
    /// The colors were multiplied by their alpha in sRGB encoding, before sampling decodes them.
    Srgb,
    /// The colors are linear values multiplied by their alpha.
    Linear,
}

/// A texture as its creator describes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextureDesc {
    pub width: u32,
    pub height: u32,
    /// Its layers: 1 for a texture that shares an array with others of its key, and up to
    /// [`MAX_LAYERS`] for a texture with an array of its own.
    pub depth: u32,
    /// `format::RGBA8_UNORM_SRGB` for colors, `format::RGBA8_UNORM` for data,
    /// `format::RGBA16_FLOAT` for data in half floats, which has no mip levels and takes no images,
    /// or a compressed format, whose texels come as data with all their mip levels.
    pub format: u32,
    /// True for a whole chain of mip levels, which the GPU makes from each upload.
    pub mipmaps: bool,
    /// The mip levels that the texture's data brings: 1, or more without `mipmaps`.
    pub levels: u32,
    pub sampling: Sampling,
}

/// Why the store refused a call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextureError {
    /// The handle names no live texture, or the memory for its data could not grow.
    Core(CoreError),
    /// The texture is wider or taller than `limit` texels, the most that every array allows.
    TooLarge { limit: u32 },
    /// [`MAX_TEXTURES`] textures live already.
    Full,
    /// The texture needs an array of its own, and the store made [`MAX_ARRAYS`] already.
    ArraysFull,
    /// A format, a sampler setting, a depth or an image size that the texture cannot use.
    Unsupported,
}

/// What the uploads of recent frames did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UploadStats {
    /// Texel bytes that the last recorded frame uploads.
    pub last_frame_bytes: u32,
    /// The most texel bytes that any frame uploaded.
    pub largest_frame_bytes: u32,
    /// Textures whose texels are not on the GPU yet.
    pub waiting: u32,
}

/// The GPU bytes of the layers that hold a texture, by the kind of GPU texture that holds them,
/// with every mip level that the GPU holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UsedBytes {
    /// Layers of 2D texture arrays: images, data and light maps.
    pub maps: u64,
    /// Cube textures: environment maps and cube backgrounds.
    pub cubes: u64,
    /// 3D textures, such as color grading tables.
    pub volumes: u64,
}

/// Where a texture's texels come from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Source {
    /// Images `id` to `id + count - 1`, which the thread that draws holds, one for each layer,
    /// uploaded with the `upload_flags` in `flags`: one image for a 2D texture, and six for a cube
    /// texture's faces.
    Image { id: u32, count: u32, flags: u32 },
    /// Tightly packed rows, layer after layer, in the store's data slot `slot`.
    Data { slot: u32 },
    /// The levels of the data in the store's data slot `slot` that start `skip` bytes in: the
    /// kept levels of a progressive texture whose held-back levels stay in the same buffer for
    /// its hidden full chain. The store never frees this source; the hidden texture's own data
    /// source releases the buffer.
    ReducedData { slot: u32, skip: u64 },
    /// Tightly packed rows of a rectangle of one layer's level 0, in the store's data slot `slot`.
    /// The rectangle's bottom row comes first. A texture takes a region only once its texels are
    /// on the GPU, because a rectangle leaves the rest of them as they were.
    Region {
        slot: u32,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
    /// Generator `id`, which the thread that draws holds under an image id and runs on the GPU in
    /// one command. The store keeps it until the texture gets other texels or is destroyed, so a
    /// new GPU device runs it again.
    Generated { id: u32 },
}

impl Source {
    /// The last image id that the texels take, which the thread that draws must hold before they
    /// upload or are released, or none for data.
    fn last_image(self) -> Option<u32> {
        match self {
            Self::Image { id, count, .. } => Some(id + count - 1),
            Self::Generated { id, .. } => Some(id),
            Self::Data { .. } | Self::ReducedData { .. } | Self::Region { .. } => None,
        }
    }
}

/// Where a texture is on its way to the GPU.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    /// No texels to upload: none came yet, or they were lost with the GPU.
    Empty,
    /// `source` uploads next, and `rows` of its rows are up, counting through every layer.
    Queued { source: Source, rows: u32 },
    /// `source` is on the GPU. `released_in` is the frame whose recording released it, or 0 while
    /// the store still holds it.
    Uploaded { source: Source, released_in: u32 },
}

/// Texels that the store releases once no list that reads them can run again.
#[derive(Clone, Copy, Debug)]
struct Release {
    source: Source,
    /// The last frame whose list may read the texels. An image is released in a later frame's
    /// list; data is freed once the thread that draws has taken a later frame.
    after: u32,
    /// The texture that the texels went to, which notes the frame of the release, or
    /// `Handle::NONE` for texels that went nowhere.
    texture: Handle,
}

#[derive(Clone, Copy, Debug)]
struct TextureSlot {
    array: u32,
    layer: u32,
    group: u32,
    sampler: u32,
    /// True for a whole chain of mip levels, at any size the texture takes.
    mipmaps: bool,
    /// The mip levels that the texels on the GPU bring, at most the whole chain of the size the
    /// texture holds there.
    levels: u32,
    state: State,
    /// The texture's own width and height, which the GPU holds without its dropped levels.
    full: [u32; 2],
    /// The largest mip levels that the GPU does not hold, which the memory budget dropped.
    dropped: u32,
    /// The largest mip levels that a progressive first map leaves out until its full chain swaps
    /// in. The memory budget does not drop or restore them.
    held_back: u32,
    /// True when the page can load the texture's texels again, as it can a file's.
    reloadable: bool,
    /// True when a load again takes every level, as a light map's does, whose levels differ in
    /// what they hold. The memory budget drops no level of such a texture.
    whole: bool,
    /// True once a load again failed for good. The budget then leaves the texture as it is, and the
    /// next loss of the GPU asks for its texels once more.
    failed: bool,
    /// True while the texture waits to move to another array in the next recorded frame.
    moving: bool,
    /// True once a shader reads the texture as a texture array, which names the layer itself. The
    /// texture then takes an array of its own, at every size.
    alone: bool,
    /// The dropped levels that a load of the texels again asks for, while one waits for the page.
    reload: Option<u32>,
    /// The hidden texture that takes the texels of a load again, and which the texture swaps with
    /// once they are on the GPU, or `Handle::NONE`.
    incoming: Handle,
    /// For a hidden texture, the texture whose texels it loads again; otherwise `Handle::NONE`.
    owner: Handle,
    /// The last frame that a view saw an object that maps the texture, from the budget's estimate.
    seen: u32,
    /// The array's generation in which the texture's texels last reached the GPU, or `None` before
    /// the first upload. A new generation replaces the GPU texture, so the texels must arrive again.
    shown: Option<u32>,
    /// The frame in which the texture's texels last reached the GPU, or 0 before the first upload.
    uploaded_in: u32,
    /// The largest levels that no view needs, from the budget's estimate: up to
    /// [`budget::MAX_DROPPED_LEVELS`].
    unneeded: u32,
    /// The most pixels that an object which maps the texture covers, in the estimate under way.
    pixels: f32,
    /// The residency group that the texture belongs to: 0, the first view, or a later group, which
    /// uploads after every texture of the groups before it.
    residency: u8,
    /// The order of the texture among its group's own: higher priority uploads earlier, from -128
    /// to 127.
    priority: i8,
    /// True while a hidden texture whose full chain is uploading will swap in: the texture draws
    /// its reduced chain until then, so its group's full count includes it.
    full_pending: bool,
    /// True while the GPU holds the texture's texels at its place: from the end of an upload there
    /// until the texture takes another place or the GPU device is lost. New texels that wait to
    /// replace them leave the texture's group resident.
    on_gpu: bool,
}

impl TextureSlot {
    /// True while the GPU holds the texels that the texture draws with: its own once they are up,
    /// and also while a rectangle of new ones waits or is part of the way up, because a rectangle
    /// leaves the rest of the texture as it was.
    fn draws(&self) -> bool {
        match self.state {
            State::Uploaded { .. } => true,
            State::Queued { source, .. } => self.on_gpu && matches!(source, Source::Region { .. }),
            State::Empty => false,
        }
    }

    /// True until the texture's first map is up, for which its hidden texture waits. A texture that
    /// was up and lost its texels with the GPU has none to wait for: its hidden texture brings them.
    fn first_map_due(&self) -> bool {
        match self.state {
            State::Uploaded { .. } | State::Queued { .. } => !self.draws(),
            State::Empty => self.uploaded_in == 0,
        }
    }

    /// A texture of `width` x `height` texels with none of its texels yet.
    fn new(sampler: u32, mipmaps: bool, levels: u32, width: u32, height: u32) -> Self {
        Self {
            array: 0,
            layer: 0,
            group: 0,
            sampler,
            mipmaps,
            levels,
            state: State::Empty,
            full: [width, height],
            dropped: 0,
            held_back: 0,
            reloadable: false,
            whole: false,
            failed: false,
            moving: false,
            alone: false,
            reload: None,
            incoming: Handle::NONE,
            owner: Handle::NONE,
            seen: 0,
            shown: None,
            uploaded_in: 0,
            unneeded: 0,
            pixels: 0.0,
            residency: 0,
            priority: 0,
            full_pending: false,
            on_gpu: false,
        }
    }

    /// The mip levels that texels which bring their own levels hold at the texture's own size.
    fn full_levels(&self) -> u32 {
        self.levels + self.dropped + self.held_back
    }
    /// True for a texture whose texels reached the GPU in the array's current generation, so its
    /// GPU texture holds them even while newer texels wait to upload: a grading table that a later
    /// bake replaces keeps the picture graded until the new texels land.
    fn shown_now(&self, generation: u32) -> bool {
        self.shown == Some(generation)
    }

    /// The mip levels of the texture at `width` x `height`: a whole chain that the GPU makes, or
    /// the levels that the texels bring, at most the chain of that size.
    fn mips(&self, width: u32, height: u32) -> u32 {
        let chain = format::full_chain(width, height);
        if self.mipmaps {
            chain
        } else {
            self.levels.min(chain)
        }
    }

    /// The mip levels that the texels of an array of `key` hold: level 0 alone when the GPU makes
    /// the rest, and every level otherwise.
    fn source_levels(&self, key: ArrayKey) -> u32 {
        if self.mipmaps { 1 } else { key.mips }
    }
}

/// How shaders see an array's GPU texture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// Layers of 2D images, which textures of one key share.
    Layers,
    /// A 3D texture, whose layers are its depth slices.
    Volume,
    /// A cube texture, whose six layers are its faces.
    Cube,
    /// The target of a view, which the render graph makes: a 2D array of one layer.
    Pass,
}

/// What makes textures share an array.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ArrayKey {
    width: u32,
    height: u32,
    format: u32,
    mips: u32,
    /// The layers of each texture: an array of textures of more than one has one texture.
    depth: u32,
    /// How shaders see the texture. A 3D or a cube texture has a texture of its own.
    kind: Kind,
    /// True for the array of one texture that shaders read as a texture array, from its first layer.
    alone: bool,
}

/// Where a band of texels starts: a row of blocks of one layer of one mip level.
#[derive(Clone, Copy, Debug)]
struct Band {
    level: u32,
    layer: u32,
    /// The first row of blocks.
    row: u32,
    /// The rows of blocks from `row` to the end of the layer.
    rows_left: u32,
    row_bytes: u64,
    /// The first row's place in the texels, which hold each level's layers in turn.
    offset: u64,
}

impl ArrayKey {
    fn layer_bytes(&self) -> u64 {
        format::layer_bytes(self.format, self.width, self.height, self.mips)
    }

    /// True when textures share the array. A texture of several layers, of a format that takes
    /// writes only, of three dimensions or of a cube's faces, and one that shaders read as a
    /// texture array, has an array of its own.
    fn shared(&self) -> bool {
        self.depth == 1
            && !self.alone
            && !format::writes_only(self.format)
            && self.kind == Kind::Layers
    }

    /// The view dimension that bind groups see the GPU texture as.
    fn view(&self) -> u32 {
        match self.kind {
            Kind::Layers | Kind::Pass => view::D2_ARRAY,
            Kind::Volume => view::D3,
            Kind::Cube => view::CUBE,
        }
    }

    /// The rows of blocks of the first `levels` mip levels, through every layer.
    fn rows(&self, levels: u32) -> u32 {
        (0..levels)
            .map(|level| format::blocks(self.format, self.height, level) * self.depth)
            .sum()
    }

    /// Where row `rows` falls in texels of `levels` mip levels, which hold the rows of blocks of
    /// each layer of each level in turn. `rows` is below [`Self::rows`] of `levels`.
    fn band(&self, rows: u32, levels: u32) -> Band {
        let (mut first, mut offset) = (0, 0);
        for level in 0..levels {
            let per_layer = format::blocks(self.format, self.height, level);
            let row_bytes = format::row_bytes(self.format, self.width, level);
            if rows < first + per_layer * self.depth {
                let within = rows - first;
                return Band {
                    level,
                    layer: within / per_layer,
                    row: within % per_layer,
                    rows_left: per_layer - within % per_layer,
                    row_bytes,
                    offset: offset + u64::from(within) * row_bytes,
                };
            }
            first += per_layer * self.depth;
            offset += u64::from(per_layer * self.depth) * row_bytes;
        }
        unreachable!("row {rows} is past the texels of {levels} mip levels")
    }
}

#[derive(Debug)]
struct TextureArray {
    key: ArrayKey,
    /// Which layers hold a texture.
    used: [u64; (MAX_LAYERS / 64) as usize],
    /// Layers that hold a texture.
    live: u32,
    /// Layers of the GPU texture, 0 while it has none.
    capacity: u32,
    /// Which of its two texture ids the GPU texture has.
    generation: u32,
    /// For the target of a view: the view's place, and the target's GPU id once the render graph
    /// made it.
    pass: Option<(u32, Option<u32>)>,
    /// The first layer of the state that a view's pass wrote last, which a map of the pass's
    /// target samples: 0 for a pass that keeps one state.
    pass_layer: u32,
    /// Layers still marked used whose textures move to a smaller array in the next recorded frame,
    /// which copies them out and frees them.
    leaving: u32,
    /// True when the next recorded frame makes the GPU texture exactly as large as its textures
    /// need, with no free layers, because the textures pass their memory budget.
    compact: bool,
    /// The last frame that made the GPU texture larger.
    grown_in: u32,
    /// The last frame whose list copied a moving texture out of the GPU texture.
    left_in: u32,
}

impl TextureArray {
    fn new(key: ArrayKey) -> Self {
        Self {
            key,
            used: [0; (MAX_LAYERS / 64) as usize],
            live: 0,
            capacity: 0,
            generation: 0,
            leaving: 0,
            compact: false,
            grown_in: 0,
            left_in: 0,
            pass: None,
            pass_layer: 0,
        }
    }

    /// Marks the first `layers` layers used, as a shrink leaves them.
    fn mark_run(&mut self, layers: u32) {
        for layer in 0..layers {
            self.used[(layer / 64) as usize] |= 1 << (layer % 64);
        }
        self.live = layers;
    }

    /// The most layers the array takes: [`ARRAY_BYTES_CAP`]'s worth, at least one, for an array
    /// that textures share.
    fn layer_cap(&self) -> u32 {
        if !self.key.shared() {
            return MAX_LAYERS;
        }
        let fit = ARRAY_BYTES_CAP / self.key.layer_bytes().max(1);
        fit.clamp(1, u64::from(MAX_LAYERS)) as u32
    }

    /// The layers of the array's first GPU texture: [`FIRST_ARRAY_BYTES`]' worth, from one to
    /// [`FIRST_LAYERS`].
    fn first_layers(&self) -> u32 {
        let fit = FIRST_ARRAY_BYTES / self.key.layer_bytes().max(1);
        (fit.clamp(1, u64::from(FIRST_LAYERS)) as u32).min(self.layer_cap())
    }

    /// The layers that hold a texture once the textures that leave have gone.
    fn staying(&self) -> u32 {
        self.live - self.leaving
    }
    /// Marks the texture's layers from `layer` used or free.
    fn mark(&mut self, layer: u32, used: bool) {
        for layer in layer..layer + self.key.depth {
            let bit = 1 << (layer % 64);
            let word = &mut self.used[(layer / 64) as usize];
            if used {
                *word |= bit;
                self.live += 1;
            } else {
                *word &= !bit;
                self.live -= 1;
            }
        }
    }

    /// The lowest free layer for another texture, or `None` when the array takes no more.
    fn free_layer(&self) -> Option<u32> {
        if !self.key.shared() && self.live > 0 {
            return None;
        }
        let (word, bits) = self
            .used
            .iter()
            .enumerate()
            .find(|(_, bits)| **bits != u64::MAX)?;
        let layer = word as u32 * 64 + (!bits).trailing_zeros();
        (layer < self.layer_cap()).then_some(layer)
    }

    /// True when layer `layer` holds a texture.
    fn is_used(&self, layer: u32) -> bool {
        self.used[(layer / 64) as usize] & (1 << (layer % 64)) != 0
    }

    /// One past the highest layer in use.
    fn layers_in_use(&self) -> u32 {
        self.used
            .iter()
            .enumerate()
            .rev()
            .find(|(_, bits)| **bits != 0)
            .map_or(0, |(word, bits)| {
                word as u32 * 64 + 64 - bits.leading_zeros()
            })
    }

    /// The layers that a growing GPU texture needs: a power of two for arrays that textures share,
    /// from the first layers up to the array's cap, and exactly the layers in use for an array of
    /// one texture, or while the textures pass their budget.
    fn layers_needed(&self) -> u32 {
        let needed = self.layers_in_use();
        if self.key.shared() && !self.compact {
            needed
                .next_power_of_two()
                .max(self.first_layers())
                .min(self.layer_cap())
        } else {
            needed
        }
    }

    /// The layers of the GPU texture once the next recorded frame has sized it, from the layers
    /// that stay: none without a texture, more when the layers in use pass the GPU texture's, and
    /// fewer when it holds four times as many as stay, or any free layer at all while the textures
    /// pass their budget. A shrink moves the textures to the lowest layers.
    fn target_capacity(&self) -> u32 {
        let staying = self.staying();
        if staying == 0 {
            return 0;
        }
        if self.layers_in_use() > self.capacity {
            return self.layers_needed();
        }
        if !self.key.shared() {
            return self.capacity;
        }
        if self.compact {
            return staying;
        }
        let first = self.first_layers();
        if self.capacity > first && staying < self.capacity / 4 {
            return staying.next_power_of_two().max(first);
        }
        self.capacity
    }

    /// The GPU bytes of `layers` layers.
    fn bytes(&self, layers: u32) -> u64 {
        u64::from(layers) * self.key.layer_bytes()
    }
}

/// A sampler: what textures ask for, and whether the GPU has it.
#[derive(Clone, Copy, Debug)]
struct SamplerSlot {
    sampling: Sampling,
    created: bool,
}

/// The maps of one map set's bind group, in the order of the material's map slots.
pub const MAP_SET_SLOTS: usize = crate::materials::MAP_SLOTS;

/// The binding of the displacement map's array in a map set's bind group, after every slot's
/// array and sampler. Its sampler takes the next binding.
pub const HEIGHT_BINDING: u32 = 2 * MAP_SET_SLOTS as u32;

/// The shared unit of each map slot's map, then of the displacement map in the fragment stage,
/// or none where a map found no unit (see [`TextureStore::shared_map_group`]).
pub type SharedUnits = [Option<u8>; MAP_SET_SLOTS + 1];

/// What a bind group binds: one array and its sampler, or a map set of an array and a sampler
/// for each map slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum GroupKey {
    Single {
        array: u32,
        sampler: u32,
    },
    /// Each slot's array, then its sampler, and the displacement map's.
    Maps(MapSetKey),
}

/// What the bind group of a material's maps binds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct MapSetKey {
    /// Each slot's array and sampler.
    slots: [(u32, u32); MAP_SET_SLOTS],
    /// The displacement map's array and sampler, which the vertex stage reads.
    height: (u32, u32),
    /// True when the fragment stage reads the displacement map too, for parallax: the group then
    /// has a layout of its own.
    parallax: bool,
    /// True for a material that reads the scene's depth. Its group leaves out the last slot and
    /// the displacement map, which no custom material reads, so the copy of the depth fits the
    /// fragment stage beside the maps.
    scene: bool,
}

impl MapSetKey {
    /// Every slot's array and sampler that the group binds, and the displacement map's after them.
    fn pairs(&self) -> impl Iterator<Item = (u32, u32)> + '_ {
        let slots = if self.scene {
            &self.slots[..MAP_SET_SLOTS - 1]
        } else {
            &self.slots[..]
        };
        let height = if self.scene { None } else { Some(self.height) };
        slots.iter().copied().chain(height)
    }
}

impl GroupKey {
    fn binds_array(&self, array: u32) -> bool {
        match self {
            GroupKey::Single { array: a, .. } => *a == array,
            GroupKey::Maps(key) => key.pairs().any(|(a, _)| a == array),
        }
    }
}

/// A bind group, and whether the GPU has it.
#[derive(Clone, Copy, Debug)]
struct GroupSlot {
    key: GroupKey,
    created: bool,
}

/// A texture that moves to another array: the one of its size one mip level smaller, which takes
/// every level of its layers but the largest, or one of its own, which takes every level.
#[derive(Clone, Copy, Debug)]
struct Move {
    texture: Handle,
    /// The array and first layer that the texture leaves, which stay marked used until the copy.
    from: (u32, u32),
    /// The array and first layer that the texture takes.
    to: (u32, u32),
    layers: u32,
    /// The largest level that the texture takes along.
    level: u32,
}

/// Every texture, the arrays that hold them, their samplers and bind groups, and their uploads.
pub struct TextureStore {
    ids: TextureIds,
    /// The widest and tallest texture: the portable budget, or less where the device allows less.
    max_size: u32,
    handles: SlotAllocator,
    /// Each texture, by slot.
    textures: Vec<TextureSlot>,
    arrays: Vec<TextureArray>,
    samplers: Vec<SamplerSlot>,
    groups: Vec<GroupSlot>,
    /// Texels in engine memory, by data slot; a free slot holds no memory.
    data: Vec<Vec<u32>>,
    /// The textures with texels to upload, by residency group, then in the order they got them.
    queue: Vec<Handle>,
    /// The textures in the queue, by residency group.
    waiting_in: [u32; RESIDENCY_GROUPS as usize],
    /// The textures of each residency group whose full chain is not up: those whose first map
    /// waits, and those that still draw a reduced chain while their hidden full chain uploads.
    waiting_full_in: [u32; RESIDENCY_GROUPS as usize],
    /// Texels to release once no list that reads them can run again.
    releases: Vec<Release>,
    /// Array textures that an array outgrew or shrank from, which the next frame's list destroys,
    /// with their GPU bytes, which count until then.
    retired: Vec<(u32, u64)>,
    /// Textures that move to a smaller array, whose copies the next recorded frame makes.
    moves: Vec<Move>,
    /// The memory budget, and its estimate of what each texture needs.
    memory: budget::Budget,
    /// Each finished upload of the frame being recorded: its array's texture id, and its layer.
    finished: Vec<(u32, u32)>,
    /// The last image id handed out, or 0 before the first.
    last_image: u32,
    /// The newest image id that the thread that draws received, or 0 before the first.
    arrived: u32,
    /// The newest frame that the thread that draws took.
    frames_taken: u32,
    /// The last frame recorded.
    recorded: u32,
    budget: u32,
    /// True while the next frame uploads everything, whatever its budget.
    unbudgeted: bool,
    /// True when the device takes compressed texels only in whole layers of a level.
    whole_compressed_layers: bool,
    /// The texture whose whole layer did not fit in what the last frame's other uploads left of the
    /// budget. Its layer goes up in the next frame, whatever goes up before it.
    waited: Handle,
    /// True while the store keeps each texture's texels after its upload, so a new GPU device
    /// uploads them again (D-164). Off, the store frees them once no list can read them, which
    /// saves the memory of one more copy of each image.
    keep_copies: bool,
    /// True while hidden full chains wait for the engine's first frame: the frame draws every
    /// reduced first map, and the full chains upload after it.
    hold_full_chains: bool,
    /// True while only load-only frames upload, so the store knows what the GPU holds however many
    /// other frames record lists that never draw.
    apart: bool,
    max_anisotropy: u32,
    /// True when a map became ready or stopped drawing since the last check.
    layers_changed: bool,
    /// The slots of the textures whose texels changed since the last check, as
    /// [`Self::new_texels`] says.
    new_texels: Bitset,
    /// True when the last recorded texture work did more than give new texels to textures that
    /// only overlays draw.
    scene_work: bool,
    /// The textures that only overlays draw, by slot (see [`crate::overlay`]).
    overlay_only: Bitset,
    /// True when the newest state of a pass moved to its target's other layers, so maps of the
    /// target read another layer, while every other texture stays as it was.
    pass_layers_changed: bool,
    stats: UploadStats,
    /// A white texture of one texel, which the empty slots of map sets bind, once a map set
    /// needs it.
    placeholder: Handle,
}

impl TextureStore {
    /// A store whose GPU objects take ids from `ids`, for textures of at most `max_size` texels
    /// on each side.
    pub fn new(ids: TextureIds, max_size: u32) -> Self {
        Self {
            ids,
            max_size,
            handles: SlotAllocator::with_capacity(MAX_TEXTURES),
            textures: Vec::new(),
            arrays: Vec::new(),
            samplers: Vec::new(),
            groups: Vec::new(),
            data: Vec::new(),
            queue: Vec::new(),
            waiting_in: [0; RESIDENCY_GROUPS as usize],
            waiting_full_in: [0; RESIDENCY_GROUPS as usize],
            releases: Vec::new(),
            retired: Vec::new(),
            moves: Vec::new(),
            memory: budget::Budget::default(),
            finished: Vec::new(),
            last_image: 0,
            arrived: 0,
            frames_taken: 0,
            recorded: 0,
            budget: DEFAULT_UPLOAD_BUDGET,
            unbudgeted: false,
            whole_compressed_layers: false,
            waited: Handle::NONE,
            keep_copies: false,
            hold_full_chains: false,
            apart: false,
            max_anisotropy: DEFAULT_MAX_ANISOTROPY,
            layers_changed: false,
            new_texels: Bitset::default(),
            scene_work: false,
            overlay_only: Bitset::default(),
            pass_layers_changed: false,
            stats: UploadStats::default(),
            placeholder: Handle::NONE,
        }
    }

    /// The widest and tallest texture the store takes.
    pub fn max_size(&self) -> u32 {
        self.max_size
    }

    fn slot(&self, texture: Handle) -> Result<&TextureSlot, TextureError> {
        let slot = self.handles.resolve(texture).map_err(TextureError::Core)?;
        Ok(&self.textures[slot as usize])
    }

    fn slot_mut(&mut self, texture: Handle) -> Result<&mut TextureSlot, TextureError> {
        let slot = self.handles.resolve(texture).map_err(TextureError::Core)?;
        Ok(&mut self.textures[slot as usize])
    }

    /// The GPU texture id of an array: the render graph's target for the target of a view.
    fn array_id(&self, index: u32) -> u32 {
        let array = &self.arrays[index as usize];
        match array.pass {
            Some((_, Some(target))) => target,
            // Until the graph makes the target, its groups bind the white texel in its place.
            Some((_, None)) => match self.slot(self.placeholder) {
                Ok(white) => self.array_id(white.array),
                Err(_) => 0,
            },
            None => self.ids.first_texture + 2 * index + array.generation,
        }
    }

    /// Checks a size of a format against the store's limit. A compressed texture holds whole
    /// blocks, as WebGPU requires.
    fn check_size(&self, format: u32, width: u32, height: u32) -> Result<(), TextureError> {
        let limit = self.max_size;
        if width > limit || height > limit {
            return Err(TextureError::TooLarge { limit });
        }
        let block = format::block_size(format);
        if width == 0
            || height == 0
            || !width.is_multiple_of(block)
            || !height.is_multiple_of(block)
        {
            return Err(TextureError::Unsupported);
        }
        Ok(())
    }

    /// Creates a texture with no texels yet, in a free layer of an array of its key.
    pub fn create(&mut self, desc: TextureDesc) -> Result<Handle, TextureError> {
        self.create_in(desc, Kind::Layers, false, Handle::NONE)
    }

    /// Creates a 3D texture of `width` x `height` x `depth` texels in `format::RGBA8_UNORM` or
    /// `format::RGBA16_FLOAT`, with no texels yet, read with a linear filter and clamped at its
    /// edges. Each side takes at most [`TEXTURE_3D_SIZE`] texels, the least that WebGL2 allows.
    pub fn create_volume(
        &mut self,
        width: u32,
        height: u32,
        depth: u32,
        format: u32,
    ) -> Result<Handle, TextureError> {
        let limit = TEXTURE_3D_SIZE;
        if width > limit || height > limit || depth > limit {
            return Err(TextureError::TooLarge { limit });
        }
        if !matches!(format, format::RGBA8_UNORM | format::RGBA16_FLOAT) {
            return Err(TextureError::Unsupported);
        }
        let desc = TextureDesc {
            width,
            height,
            depth,
            format,
            mipmaps: false,
            levels: 1,
            sampling: Sampling::default(),
        };
        self.create_in(desc, Kind::Volume, false, Handle::NONE)
    }

    /// Creates a cube texture with faces of `size` x `size` texels in `format::RGB9E5_UFLOAT` or
    /// `format::RGBA16_FLOAT`, with `levels` mip levels and no texels yet, whose texels bring every
    /// level, or in `format::RGBA8_UNORM_SRGB` with one level, whose texels come from six images
    /// (see [`Self::set_cube_images`]). It is read with linear filters within and between levels.
    /// A face takes at most [`CUBE_TEXTURE_SIZE`] texels a side, the least that WebGL2 allows.
    pub fn create_cube(
        &mut self,
        size: u32,
        levels: u32,
        format: u32,
    ) -> Result<Handle, TextureError> {
        let limit = CUBE_TEXTURE_SIZE.min(self.max_size);
        if size > limit {
            return Err(TextureError::TooLarge { limit });
        }
        let images = format == format::RGBA8_UNORM_SRGB && levels == 1;
        if !images && !matches!(format, format::RGB9E5_UFLOAT | format::RGBA16_FLOAT) {
            return Err(TextureError::Unsupported);
        }
        let desc = TextureDesc {
            width: size,
            height: size,
            depth: view::CUBE_FACES,
            format,
            mipmaps: false,
            levels,
            sampling: Sampling::default(),
        };
        self.create_in(desc, Kind::Cube, false, Handle::NONE)
    }

    /// Creates a texture that shows the target of view `view`: `width` x `height` texels of a
    /// color `format` that the render graph draws into, read with a linear filter and clamped at
    /// its edges, without mip levels. It draws once [`Self::set_pass_target`] gives the target.
    pub fn create_pass(
        &mut self,
        view: u32,
        width: u32,
        height: u32,
        format: u32,
    ) -> Result<Handle, TextureError> {
        let desc = TextureDesc {
            width,
            height,
            depth: 1,
            format,
            mipmaps: false,
            levels: 1,
            sampling: Sampling {
                wrap: [address::CLAMP_TO_EDGE; 2],
                mag_filter: filter::LINEAR,
                min_filter: filter::LINEAR,
                mip_filter: filter::NEAREST,
                anisotropy: 1,
            },
        };
        // The groups that bind the target bind the white texel until the graph makes it.
        self.placeholder()?;
        let texture = self.create_in(desc, Kind::Pass, false, Handle::NONE)?;
        let array = self.slot(texture)?.array;
        self.arrays[array as usize].pass = Some((view, None));
        self.arrays[array as usize].capacity = 1;
        self.forget_groups_of(array);
        Ok(texture)
    }

    /// Gives the targets of view `view` the GPU id that the render graph made the view's target
    /// under, or none while it has no target, from this frame on. With `remade`, the graph made
    /// its targets again, so the bind groups that bind the target are made again too. A texture of
    /// the target draws only while it has one.
    pub fn set_pass_target(&mut self, view: u32, target: Option<u32>, remade: bool) {
        for index in 0..self.arrays.len() {
            let array = &mut self.arrays[index];
            let Some((of, held)) = array.pass else {
                continue;
            };
            if of != view || array.live == 0 || (held == target && !remade) {
                continue;
            }
            array.pass = Some((view, target));
            self.layers_changed |= held.is_some() != target.is_some();
            self.forget_groups_of(index as u32);
        }
    }

    /// The views whose targets a live texture shows, as a mask of their places.
    pub fn shown_views(&self) -> u32 {
        self.arrays
            .iter()
            .filter(|array| array.live > 0)
            .filter_map(|array| array.pass)
            .fold(0, |mask, (view, _)| mask | (1 << view))
    }

    /// The view whose target a texture shows, as a mask of view places, or 0 for a texture that
    /// shows none.
    pub fn pass_view(&self, texture: Handle) -> u32 {
        self.slot(texture)
            .ok()
            .and_then(|slot| self.arrays[slot.array as usize].pass)
            .map_or(0, |(view, _)| 1 << view)
    }

    /// The views whose targets a bind group of the store binds, as a mask of their places, by the
    /// group's GPU id. A view must not draw with a group that binds its own target.
    pub fn group_pass_views(&self, group: u32) -> u32 {
        let Some(slot) = group
            .checked_sub(self.ids.first_group)
            .and_then(|index| self.groups.get(index as usize))
        else {
            return 0;
        };
        let view_of = |array: u32| {
            self.arrays[array as usize]
                .pass
                .map_or(0, |(view, _)| 1 << view)
        };
        match slot.key {
            GroupKey::Single { array, .. } => view_of(array),
            GroupKey::Maps(key) => key
                .pairs()
                .fold(0, |mask, (array, _)| mask | view_of(array)),
        }
    }

    /// Creates a texture of `desc` that shaders see as `kind`. With an `owner`, it is the hidden
    /// texture that takes the owner's texels of a load again.
    fn create_in(
        &mut self,
        desc: TextureDesc,
        kind: Kind,
        alone: bool,
        owner: Handle,
    ) -> Result<Handle, TextureError> {
        self.check_size(desc.format, desc.width, desc.height)?;
        let sampling = desc.sampling;
        let known = |code: u32, last: u32| code <= last;
        let levels = (1..=format::full_chain(desc.width, desc.height)).contains(&desc.levels)
            && !(desc.mipmaps && desc.levels > 1);
        let supported = (1..=MAX_LAYERS).contains(&desc.depth)
            && levels
            && match desc.format {
                // The render graph makes a pass's target in the scene color's format.
                _ if kind == Kind::Pass => true,
                format::RGBA8_UNORM | format::RGBA8_UNORM_SRGB => true,
                format::RGBA16_FLOAT => !desc.mipmaps,
                format::RGB9E5_UFLOAT => !desc.mipmaps && matches!(kind, Kind::Cube | Kind::Layers),
                code => format::is_compressed(code) && !desc.mipmaps,
            }
            && sampling
                .wrap
                .iter()
                .all(|&mode| known(mode, address::MIRROR_REPEAT))
            && [
                sampling.mag_filter,
                sampling.min_filter,
                sampling.mip_filter,
            ]
            .iter()
            .all(|&mode| known(mode, filter::LINEAR))
            && sampling.anisotropy >= 1;
        if !supported {
            return Err(TextureError::Unsupported);
        }
        self.check_room(1)?;
        let handle = self.handles.reserve().map_err(|_| TextureError::Full)?;
        let sampler = self.sampler_for(sampling);
        let mut slot =
            TextureSlot::new(sampler, desc.mipmaps, desc.levels, desc.width, desc.height);
        slot.seen = self.recorded;
        slot.alone = alone;
        let key = ArrayKey {
            width: desc.width,
            height: desc.height,
            format: desc.format,
            mips: slot.mips(desc.width, desc.height),
            depth: desc.depth,
            kind,
            alone,
        };
        // Where a lost GPU emptied the owner's layer, its texels come back into that same layer.
        let empty = self
            .slot(owner)
            .ok()
            .filter(|owner| owner.state == State::Empty && !owner.moving)
            .map(|owner| (owner.array, owner.layer))
            .filter(|&(array, _)| self.arrays[array as usize].key == key);
        match empty {
            Some(place) => self.seat(&mut slot, key.kind, place),
            None => self.settle(&mut slot, key)?,
        }
        slot.owner = owner;
        let index = handle.slot() as usize;
        if self.textures.len() <= index {
            self.textures.resize(index + 1, slot);
        }
        self.textures[index] = slot;
        Ok(handle)
    }

    /// Gives a texture a layer of an array of `key`, or an array of its own where shaders read it
    /// as a texture array, and the bind group of that array and its sampler, or none for a 3D or a
    /// cube texture. A store with no room for the array refuses and changes nothing.
    fn settle(&mut self, slot: &mut TextureSlot, key: ArrayKey) -> Result<(), TextureError> {
        let alone = slot.alone;
        let (array, layer) = self.place(ArrayKey { alone, ..key })?;
        self.arrays[array as usize].mark(layer, true);
        self.seat(slot, key.kind, (array, layer));
        Ok(())
    }

    /// Gives a texture the layer at `place`, and the bind group of that array and its sampler.
    fn seat(&mut self, slot: &mut TextureSlot, kind: Kind, (array, layer): (u32, u32)) {
        slot.array = array;
        slot.layer = layer;
        slot.on_gpu = false;
        slot.group = if !matches!(kind, Kind::Layers | Kind::Pass) {
            NO_GROUP
        } else {
            self.group_for(array, slot.sampler)
        };
    }

    /// Checks that the store can make `count` more arrays. Every array keeps its ids for good.
    fn check_room(&self, count: u32) -> Result<(), TextureError> {
        if self.arrays.len() as u32 + count > MAX_ARRAYS {
            return Err(TextureError::ArraysFull);
        }
        Ok(())
    }

    /// The array and the layer for a new texture of `key`: the lowest free layer of the first
    /// array of the key with room, or the first layer of a new array.
    fn place(&mut self, key: ArrayKey) -> Result<(u32, u32), TextureError> {
        for (index, array) in self.arrays.iter().enumerate() {
            if array.key == key
                && let Some(layer) = array.free_layer()
            {
                return Ok((index as u32, layer));
            }
        }
        self.check_room(1)?;
        self.arrays.push(TextureArray::new(key));
        Ok((self.arrays.len() as u32 - 1, 0))
    }

    fn sampler_for(&mut self, sampling: Sampling) -> u32 {
        if let Some(index) = self.samplers.iter().position(|s| s.sampling == sampling) {
            return index as u32;
        }
        self.samplers.push(SamplerSlot {
            sampling,
            created: false,
        });
        self.samplers.len() as u32 - 1
    }

    fn group_for(&mut self, array: u32, sampler: u32) -> u32 {
        self.group_of_key(GroupKey::Single { array, sampler })
    }

    /// The index of the bind group of `key`, which is new when no group binds it yet.
    fn group_of_key(&mut self, key: GroupKey) -> u32 {
        if let Some(index) = self.groups.iter().position(|g| g.key == key) {
            return index as u32;
        }
        self.groups.push(GroupSlot {
            key,
            created: false,
        });
        self.groups.len() as u32 - 1
    }

    /// The GPU id of the bind group that samples a material's maps, one per map slot: each live
    /// texture's array with its sampler, and a white texel where a slot has none. Materials whose
    /// maps share arrays and samplers share the group. A texture that moves to another array needs
    /// its material's group again. A material that reads the scene's depth takes a group with the
    /// last slot and the displacement map left out, under a layout of its own.
    pub fn map_set_group(
        &mut self,
        maps: &[Handle; MAP_SET_SLOTS],
        height: Handle,
        parallax: bool,
        scene: bool,
    ) -> Result<u32, TextureError> {
        let empty = self.placeholder()?;
        let mut slots = [empty; MAP_SET_SLOTS];
        for (slot, &map) in slots.iter_mut().zip(maps) {
            if let Some(pair) = self.map_pair(map) {
                *slot = pair;
            }
        }
        let height = self.map_pair(height).unwrap_or(empty);
        let key = MapSetKey {
            slots,
            height,
            parallax,
            scene,
        };
        Ok(self.ids.first_group + self.group_of_key(GroupKey::Maps(key)))
    }

    /// The bind group of a standard material's maps where they share the group's first `units`
    /// bindings, as WebGL2's standard material samples them to keep texture units free, with the
    /// unit of each slot's map. Maps whose textures share an array and a sampler share a unit, and
    /// the slots take units in [`MapSlot::SHARING_ORDER`]. A live map that finds every unit taken
    /// by others gets none, and so does a slot without a live map. The group's other bindings hold
    /// the white texel. Materials whose maps share arrays and samplers in the same order share the
    /// group.
    ///
    /// The displacement map has a binding of its own, which the vertex stage reads. With parallax,
    /// the fragment stage reads it through a shared unit, which it takes after every map, as the
    /// last entry of the returned units.
    pub fn shared_map_group(
        &mut self,
        maps: &[Handle; MAP_SET_SLOTS],
        height: Handle,
        parallax: bool,
        units: usize,
    ) -> Result<(u32, SharedUnits), TextureError> {
        let empty = self.placeholder()?;
        let mut slots = [empty; MAP_SET_SLOTS];
        let mut slot_units = [None; MAP_SET_SLOTS + 1];
        let mut used = 0;
        let order = MapSlot::SHARING_ORDER.map(|slot| (slot as usize, maps[slot as usize]));
        let pixel_height = [(MAP_SET_SLOTS, if parallax { height } else { Handle::NONE })];
        for (slot, map) in order.into_iter().chain(pixel_height) {
            let Some(pair) = self.map_pair(map) else {
                continue;
            };
            let unit = match slots[..used].iter().position(|&taken| taken == pair) {
                Some(unit) => unit,
                None if used < units.min(MAP_SET_SLOTS) => {
                    slots[used] = pair;
                    used += 1;
                    used - 1
                }
                None => continue,
            };
            slot_units[slot] = Some(unit as u8);
        }
        let key = MapSetKey {
            slots,
            height: self.map_pair(height).unwrap_or(empty),
            parallax: false,
            scene: false,
        };
        let group = self.ids.first_group + self.group_of_key(GroupKey::Maps(key));
        Ok((group, slot_units))
    }

    /// The array and the sampler of the white texel that bind groups of maps bind where a slot
    /// has no map, made on first use.
    fn placeholder(&mut self) -> Result<(u32, u32), TextureError> {
        if !self.is_live(self.placeholder) {
            self.placeholder = self.create(TextureDesc {
                width: 1,
                height: 1,
                depth: 1,
                format: format::RGBA8_UNORM,
                mipmaps: false,
                levels: 1,
                sampling: Sampling::default(),
            })?;
            let (texels, _) = self.set_data(self.placeholder, 1, 1)?;
            texels.fill(u32::MAX);
        }
        let empty = self.slot(self.placeholder)?;
        Ok((empty.array, empty.sampler))
    }

    /// The array and the sampler that a live map samples, or `None` for a slot without one.
    /// The GPU texture and sampler that a texture binds with alone: one array texture and its
    /// sampler, or none for a texture that has no group of its own.
    pub fn pair(&self, texture: Handle) -> Option<(u32, u32)> {
        let slot = self.slot(texture).ok()?;
        (slot.group != NO_GROUP).then(|| {
            (
                self.array_id(slot.array),
                self.ids.first_sampler + slot.sampler,
            )
        })
    }

    fn map_pair(&self, map: Handle) -> Option<(u32, u32)> {
        let texture = self.slot(map).ok()?;
        (texture.group != NO_GROUP).then_some((texture.array, texture.sampler))
    }

    /// Gives a texture a new image of `width` x `height` pixels, uploaded with the
    /// `upload_flags` in `flags`, and returns the image's id, with true when the texture moved to
    /// an array of the image's size. The caller sends the image to the thread that draws under
    /// that id, in the order of the ids. Texels that were waiting are released unused.
    pub fn set_image(
        &mut self,
        texture: Handle,
        width: u32,
        height: u32,
        flags: u32,
    ) -> Result<(u32, bool), TextureError> {
        let slot = *self.slot(texture)?;
        let key = self.arrays[slot.array as usize].key;
        let layers = key.kind == Kind::Layers;
        if key.depth > 1 || !layers || !format::makes_mipmaps(key.format) || slot.levels > 1 {
            return Err(TextureError::Unsupported);
        }
        let moved = self.take_texels(texture, width, height)?;
        self.last_image = next_frame(self.last_image);
        let id = self.last_image;
        self.queue_source(
            texture,
            Source::Image {
                id,
                count: 1,
                flags,
            },
            true,
        )?;
        Ok((id, moved))
    }

    /// Gives a cube texture of 8-bit texels and one mip level six images, one for each face from
    /// +X to -Z, uploaded with the `upload_flags` in `flags`, and returns the first image's id.
    /// The caller sends the images to the thread that draws under that id and the five after it,
    /// in the order of the ids. Texels that were waiting are released unused.
    pub fn set_cube_images(&mut self, texture: Handle, flags: u32) -> Result<u32, TextureError> {
        let slot = *self.slot(texture)?;
        let key = self.arrays[slot.array as usize].key;
        if key.kind != Kind::Cube || !format::makes_mipmaps(key.format) || slot.levels > 1 {
            return Err(TextureError::Unsupported);
        }
        // A cube's ids run in a row with no mark between them, so a run that would pass the end
        // of the circle starts again at the first id.
        let mut id = next_frame(self.last_image);
        if id > u32::MAX - view::CUBE_FACES {
            id = FIRST_FRAME;
        }
        self.last_image = id + view::CUBE_FACES - 1;
        self.queue_source(
            texture,
            Source::Image {
                id,
                count: view::CUBE_FACES,
                flags,
            },
            true,
        )?;
        Ok(id)
    }

    /// Gives a cube texture of `format::RGB9E5_UFLOAT` texels that a generator makes on the GPU,
    /// all in the first frame after the generator arrives, and returns the generator's id, which it
    /// takes from the images' ids. The caller sends the generator to the thread that draws under
    /// that id, in the order of the ids, as it sends images. Texels that were waiting are released
    /// unused.
    pub fn set_generated(&mut self, texture: Handle) -> Result<u32, TextureError> {
        let slot = *self.slot(texture)?;
        let key = self.arrays[slot.array as usize].key;
        if key.kind != Kind::Cube || key.format != format::RGB9E5_UFLOAT {
            return Err(TextureError::Unsupported);
        }
        self.last_image = next_frame(self.last_image);
        let id = self.last_image;
        self.queue_source(texture, Source::Generated { id }, true)?;
        Ok(id)
    }

    /// Gives a texture new texels of `width` x `height` in each of its layers, and returns the
    /// words that the caller fills with them, with true when the texture moved to an array of that
    /// size. The texels are tightly packed rows, of blocks in a compressed format, layer after
    /// layer, and level after level when they bring their own mip levels. Texels that were waiting
    /// are released unused.
    pub fn set_data(
        &mut self,
        texture: Handle,
        width: u32,
        height: u32,
    ) -> Result<(&mut [u32], bool), TextureError> {
        let mut slot = *self.slot(texture)?;
        let key = self.arrays[slot.array as usize].key;
        self.check_size(key.format, width, height)?;
        if slot.owner == Handle::NONE && !slot.mipmaps {
            slot.levels = slot.full_levels();
        }
        let levels = if slot.mipmaps {
            1
        } else {
            slot.mips(width, height)
        };
        let bytes = format::layer_bytes(key.format, width, height, levels) * u64::from(key.depth);
        let words = usize::try_from(bytes.div_ceil(4)).map_err(|_| out_of_memory(bytes))?;
        let mut data = Vec::new();
        data.try_reserve_exact(words)
            .map_err(|_| out_of_memory(bytes))?;
        data.resize(words, 0);
        let moved = self.take_texels(texture, width, height)?;
        let slot = match self.data.iter().position(|d| d.capacity() == 0) {
            Some(slot) => slot,
            None => {
                self.data.push(Vec::new());
                self.data.len() - 1
            }
        };
        self.data[slot] = data;
        self.queue_source(texture, Source::Data { slot: slot as u32 }, true)?;
        Ok((&mut self.data[slot], moved))
    }

    /// Gives a rectangle of a texture new texels: `width` x `height` texels at (`x`, `y`) in its
    /// first layer's level 0, and returns the words that the caller fills with them, tightly
    /// packed rows with the rectangle's bottom row first. The texture keeps every texel outside
    /// the rectangle. Returns `None` while the texture still waits for all its texels, because a
    /// rectangle cannot fill the rest. Throws `Unsupported` for a rectangle outside the texture,
    /// an empty one, or a texture that shares no array of one-layer 8-bit texels.
    pub fn set_region(
        &mut self,
        texture: Handle,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<Option<&mut [u32]>, TextureError> {
        let slot = *self.slot(texture)?;
        let key = self.arrays[slot.array as usize].key;
        if key.kind != Kind::Layers
            || key.depth != 1
            || !matches!(key.format, format::RGBA8_UNORM | format::RGBA8_UNORM_SRGB)
        {
            return Err(TextureError::Unsupported);
        }
        if width == 0
            || height == 0
            || x > key.width
            || y > key.height
            || width > key.width - x
            || height > key.height - y
            || slot.owner != Handle::NONE
        {
            return Err(TextureError::Unsupported);
        }
        if !matches!(slot.state, State::Uploaded { .. }) {
            return Ok(None);
        }
        let bytes = u64::from(width) * u64::from(height) * 4;
        let words = usize::try_from(bytes.div_ceil(4)).map_err(|_| out_of_memory(bytes))?;
        let mut data = Vec::new();
        data.try_reserve_exact(words)
            .map_err(|_| out_of_memory(bytes))?;
        data.resize(words, 0);
        let slot = match self.data.iter().position(|d| d.capacity() == 0) {
            Some(slot) => slot,
            None => {
                self.data.push(Vec::new());
                self.data.len() - 1
            }
        };
        self.data[slot] = data;
        self.queue_source(
            texture,
            Source::Region {
                slot: slot as u32,
                x,
                y,
                width,
                height,
            },
            false,
        )?;
        Ok(Some(&mut self.data[slot]))
    }

    /// True while a texture waits for texels to upload.
    pub fn pending(&self, texture: Handle) -> Result<bool, TextureError> {
        Ok(matches!(self.slot(texture)?.state, State::Queued { .. }))
    }

    /// True while a texture has no texels, on the GPU or waiting to go there, as after the loss of
    /// a GPU that held the only copy.
    pub fn empty(&self, texture: Handle) -> Result<bool, TextureError> {
        Ok(matches!(self.slot(texture)?.state, State::Empty))
    }

    /// Readies a texture for new texels of `width` x `height`, and returns true when it moved to an
    /// array of that size. The page's texels give a texture its own size again, with every level:
    /// it can no longer load them again, so a load again under way stops. The texels of a load
    /// again go to the hidden texture, which keeps the size of the levels it loads.
    fn take_texels(
        &mut self,
        texture: Handle,
        width: u32,
        height: u32,
    ) -> Result<bool, TextureError> {
        let slot = *self.slot(texture)?;
        if slot.owner != Handle::NONE {
            let key = self.arrays[slot.array as usize].key;
            return if (width, height) == (key.width, key.height) {
                Ok(false)
            } else {
                Err(TextureError::Unsupported)
            };
        }
        // A progressive texture's first map is the image at its kept levels' size: the held levels
        // stay held, and the hidden full chain keeps its texels.
        if slot.full_pending {
            let key = self.arrays[slot.array as usize].key;
            if (width, height) == (key.width, key.height) {
                return Ok(false);
            }
        }
        // Texels of another size may need a new array, so a store with no room for one refuses them
        // before anything of the texture changes.
        let key = self.arrays[slot.array as usize].key;
        if (width, height) != (key.width, key.height) {
            self.check_room(1)?;
        }
        self.cancel_reload(texture);
        let slot = self.slot_mut(texture)?;
        if !slot.mipmaps {
            slot.levels = slot.full_levels();
        }
        slot.held_back = 0;
        slot.reloadable = false;
        self.forget_dropped(texture);
        let slot = self.slot_mut(texture)?;
        slot.full = [width, height];
        self.resize(texture, width, height)
    }

    /// Moves a texture to an array of `width` x `height` when its size is another, and returns
    /// true when it moved. Its bind group then changes, and its old layer is free.
    fn resize(&mut self, texture: Handle, width: u32, height: u32) -> Result<bool, TextureError> {
        let mut slot = *self.slot(texture)?;
        let key = self.arrays[slot.array as usize].key;
        if (width, height) == (key.width, key.height) && slot.mips(width, height) == key.mips {
            return Ok(false);
        }
        self.check_size(key.format, width, height)?;
        let from = slot;
        let key = ArrayKey {
            width,
            height,
            mips: slot.mips(width, height),
            ..key
        };
        self.settle(&mut slot, key)?;
        self.vacate(&from);
        *self.slot_mut(texture)? = slot;
        self.layers_changed = true;
        Ok(true)
    }

    /// Frees the layer that `slot` leaves, except where its hidden texture or its owner uses the same
    /// one.
    fn vacate(&mut self, slot: &TextureSlot) {
        let shared = [slot.owner, slot.incoming].into_iter().any(|partner| {
            self.slot(partner)
                .is_ok_and(|other| (other.array, other.layer) == (slot.array, slot.layer))
        });
        if !shared {
            self.arrays[slot.array as usize].mark(slot.layer, false);
        }
    }

    /// Notes that a shader reads a texture as a texture array. Such a shader names the layer itself
    /// and knows of one texture only, so the texture moves out of an array that it shares into one
    /// of its own, whose first layer it is. Texels on the GPU move with a copy there, and the
    /// texture keeps drawing. Returns true when it moved, which changes its bind group.
    pub fn read_as_array(&mut self, texture: Handle) -> Result<bool, TextureError> {
        let index = self.handles.resolve(texture).map_err(TextureError::Core)? as usize;
        let mut slot = self.textures[index];
        let from = (slot.array, slot.layer);
        let key = self.arrays[from.0 as usize].key;
        if !key.shared() {
            return Ok(false);
        }
        let old = slot;
        slot.alone = true;
        let on_gpu = slot.on_gpu;
        self.settle(&mut slot, key)?;
        let to = (slot.array, slot.layer);
        // The texels come along with a copy, so the texture draws them at its new place.
        slot.on_gpu = on_gpu && old.draws();
        if slot.moving {
            // The copy under way goes straight to the new place, and the place between is free.
            for step in self.moves.iter_mut().filter(|step| step.texture == texture) {
                step.to = to;
            }
            self.arrays[from.0 as usize].mark(from.1, false);
        } else if old.draws() {
            slot.moving = true;
            self.arrays[from.0 as usize].leaving += key.depth;
            self.moves.push(Move {
                texture,
                from,
                to,
                layers: key.depth,
                level: 0,
            });
        } else {
            self.vacate(&old);
            if let State::Queued { source, .. } = slot.state {
                slot.state = State::Queued { source, rows: 0 };
            }
        }
        self.layers_changed = true;
        self.textures[index] = slot;
        if self.is_live(slot.incoming) {
            self.read_as_array(slot.incoming)?;
        }
        Ok(true)
    }

    /// Makes `source` the texels that a texture uploads next, and releases texels that were
    /// waiting. `relayer` says that the new texels may change the layer that materials sample or
    /// whether they sample one, as a new size does.
    fn queue_source(
        &mut self,
        texture: Handle,
        source: Source,
        relayer: bool,
    ) -> Result<(), TextureError> {
        let slot = self.slot_mut(texture)?;
        let old = slot.state;
        slot.state = State::Queued { source, rows: 0 };
        match old {
            State::Queued { source, .. } => self.release_unused(source),
            State::Uploaded { source, .. } => {
                if self.holds_after_upload(source) {
                    self.release_unused(source);
                }
                if relayer {
                    self.layers_changed = true;
                    self.new_texels.insert(texture.slot());
                }
                self.enqueue(texture);
            }
            State::Empty => self.enqueue(texture),
        }
        Ok(())
    }

    /// Puts a texture into the upload queue at its place in the group's order, and counts the
    /// waiting textures again.
    fn enqueue(&mut self, texture: Handle) {
        let Some(key) = self.order_of(texture) else {
            return;
        };
        let mut at = self.queue.len();
        while at > 0 {
            let Some(previous) = self.order_of(self.queue[at - 1]) else {
                at -= 1;
                continue;
            };
            if previous > key {
                at -= 1;
            } else {
                break;
            }
        }
        self.queue.insert(at, texture);
        self.count_waiting();
    }

    /// Where a texture stands in the queue: its residency group, then whether it is a hidden full
    /// chain (so every first map of the group goes first), then its priority with higher first.
    /// Equal keys keep their arrival order, because a texture is queued after them.
    fn order_of(&self, texture: Handle) -> Option<(u8, u8, i16)> {
        let index = self.handles.resolve(texture).ok()?;
        let slot = &self.textures[index as usize];
        let stage = u8::from(slot.owner != Handle::NONE);
        Some((slot.residency, stage, -i16::from(slot.priority)))
    }

    /// Counts the waiting textures of each residency group again, after the queue or a texture's
    /// state changed. A group's first-map count holds the textures whose texels wait. Its full
    /// count also holds those that still draw a reduced chain while their hidden full chain
    /// uploads. It leaves hidden textures out, since their owner's count stands for them. It also
    /// leaves out a texture whose queued texels replace texels that the GPU holds at its place, as
    /// a page that updates a texture in every frame does, and a texture whose queued texels are a
    /// rectangle that updates it: a rectangle goes only to a texture that already holds every
    /// texel. Either texture stays resident while it waits.
    fn count_waiting(&mut self) {
        self.waiting_in = [0; RESIDENCY_GROUPS as usize];
        self.waiting_full_in = [0; RESIDENCY_GROUPS as usize];
        for slot in self.handles.live().iter_ones() {
            let texture = &self.textures[slot as usize];
            if texture.owner != Handle::NONE {
                continue;
            }
            let group = usize::from(texture.residency);
            if !texture.on_gpu
                && matches!(texture.state, State::Queued { source, .. } if !matches!(source, Source::Region { .. }))
            {
                self.waiting_in[group] += 1;
                self.waiting_full_in[group] += 1;
            } else if texture.full_pending || texture.incoming != Handle::NONE {
                // A hidden full chain waits for its swap, whether a progressive first map or the
                // memory budget's load again asked for it. The first-map count leaves it out.
                self.waiting_full_in[group] += 1;
            }
        }
    }

    /// Puts a texture into residency group `group`, below [`RESIDENCY_GROUPS`]. A waiting texture
    /// moves to its new group's place in the queue, and the hidden texture that loads its texels
    /// again follows it.
    pub fn set_residency(&mut self, texture: Handle, group: u32) -> Result<(), TextureError> {
        let Ok(residency) = u8::try_from(group) else {
            return Err(TextureError::Unsupported);
        };
        if group >= RESIDENCY_GROUPS {
            return Err(TextureError::Unsupported);
        }
        let slot = self.slot_mut(texture)?;
        if slot.residency == residency {
            return Ok(());
        }
        slot.residency = residency;
        let (queued, incoming) = (matches!(slot.state, State::Queued { .. }), slot.incoming);
        if queued {
            self.queue.retain(|&waiting| waiting != texture);
            self.enqueue(texture);
        } else {
            self.count_waiting();
        }
        if self.is_live(incoming) {
            self.set_residency(incoming, group)?;
        }
        Ok(())
    }

    /// The textures of residency group `group` whose first map is not on the GPU yet.
    pub fn waiting_in(&self, group: u32) -> u32 {
        self.waiting_in.get(group as usize).copied().unwrap_or(0)
    }

    /// The textures of residency group `group` whose full chain is not on the GPU yet.
    pub fn waiting_full_in(&self, group: u32) -> u32 {
        self.waiting_full_in
            .get(group as usize)
            .copied()
            .unwrap_or(0)
    }

    /// The residency groups that hold a texture whose texels are not on the GPU yet, as a mask
    /// with bit `n` for group `n`.
    pub fn waiting_groups(&self) -> u32 {
        let mut mask = 0;
        for (group, &waiting) in self.waiting_in.iter().enumerate() {
            if waiting > 0 {
                mask |= 1 << group;
            }
        }
        mask
    }

    /// The residency groups that hold a texture whose full chain is not on the GPU yet, as a mask
    /// with bit `n` for group `n`.
    pub fn waiting_full_groups(&self) -> u32 {
        let mut mask = 0;
        for (group, &waiting) in self.waiting_full_in.iter().enumerate() {
            if waiting > 0 {
                mask |= 1 << group;
            }
        }
        mask
    }

    /// Sets a texture's order among its group's own: a higher priority uploads earlier, from -128
    /// to 127. A waiting texture moves to its place in the queue at once, and a hidden full chain
    /// takes the texture's priority.
    pub fn set_priority(&mut self, texture: Handle, priority: i8) -> Result<(), TextureError> {
        let index = self.handles.resolve(texture).map_err(TextureError::Core)?;
        let slot = &self.textures[index as usize];
        let (incoming, queued, same) = (
            slot.incoming,
            matches!(slot.state, State::Queued { .. }),
            slot.priority == priority,
        );
        if same && !self.is_live(incoming) {
            return Ok(());
        }
        self.textures[index as usize].priority = priority;
        if queued {
            self.queue.retain(|&waiting| waiting != texture);
            self.enqueue(texture);
        }
        if self.is_live(incoming) {
            self.set_priority(incoming, priority)?;
        }
        Ok(())
    }

    /// Makes a texture's first upload progressive: it uploads a chain without its largest
    /// `hold_back` levels, and a hidden texture uploads the full chain behind it and swaps in as a
    /// load again does. The texture's texels must be waiting, from data or a 2D image. Data stays
    /// in engine memory until the full chain is up, and the kept levels upload from it. Returns the
    /// levels held back: fewer for a small texture, and 0 for one that cannot hold a level, which
    /// leaves the texture as it is.
    pub fn set_progressive(
        &mut self,
        texture: Handle,
        hold_back: u32,
    ) -> Result<u32, TextureError> {
        let index = self.handles.resolve(texture).map_err(TextureError::Core)?;
        let slot = self.textures[index as usize];
        if slot.owner != Handle::NONE || slot.full_pending {
            return Err(TextureError::Unsupported);
        }
        let State::Queued { source, .. } = slot.state else {
            return Err(TextureError::Unsupported);
        };
        if !matches!(source, Source::Data { .. } | Source::Image { .. }) {
            return Err(TextureError::Unsupported);
        }
        let key = self.arrays[slot.array as usize].key;
        if key.kind != Kind::Layers || key.depth != 1 {
            return Err(TextureError::Unsupported);
        }
        // The chain that the texels bring. An image's GPU makes its mip levels, so its chain is
        // the full one; data brings only the levels that it holds, and one-level data holds none.
        let chain = match source {
            Source::Image { .. } if slot.mipmaps => format::full_chain(slot.full[0], slot.full[1]),
            _ => slot.full_levels(),
        };
        if chain < 2 {
            return Ok(0);
        }
        let held = hold_back.min(MAX_HOLD_BACK_LEVELS).min(chain - 1);
        if held == 0 {
            return Ok(0);
        }
        let width = format::level_size(slot.full[0], held);
        let height = format::level_size(slot.full[1], held);
        let reduced = ArrayKey {
            width,
            height,
            format: key.format,
            mips: if slot.mipmaps {
                format::full_chain(width, height)
            } else {
                chain - held
            },
            depth: key.depth,
            kind: key.kind,
            alone: key.alone,
        };
        let sampling = self.samplers[slot.sampler as usize].sampling;
        // The hidden texture and the reduced one may each need a new array.
        self.check_room(2)?;
        // The hidden texture holds the full chain, and takes the source that the texture had: an
        // image that is on its way, or the data in engine memory.
        let full = TextureDesc {
            width: slot.full[0],
            height: slot.full[1],
            depth: key.depth,
            format: key.format,
            mipmaps: slot.mipmaps,
            levels: if slot.mipmaps { 1 } else { chain },
            sampling,
        };
        let hidden = self.create_in(full, Kind::Layers, slot.alone, Handle::NONE)?;
        let hidden_index = self.handles.resolve(hidden).map_err(TextureError::Core)?;
        self.textures[hidden_index as usize].owner = texture;
        self.textures[hidden_index as usize].residency = slot.residency;
        self.textures[hidden_index as usize].priority = slot.priority;
        self.textures[hidden_index as usize].state = State::Queued { source, rows: 0 };
        // The visible texture keeps its own size, moves to the array of the kept levels, and reads
        // the data past the held levels, or waits for the caller's image of that size.
        self.queue.retain(|&waiting| waiting != texture);
        self.arrays[slot.array as usize].mark(slot.layer, false);
        let mut slot = self.textures[index as usize];
        self.settle(&mut slot, reduced)?;
        if !slot.mipmaps {
            slot.levels = chain - held;
        }
        slot.reload = Some(0);
        slot.incoming = hidden;
        slot.full_pending = true;
        slot.state = match source {
            Source::Data { slot: data } => {
                let skip = format::layer_bytes(key.format, slot.full[0], slot.full[1], held)
                    * u64::from(key.depth);
                State::Queued {
                    source: Source::ReducedData { slot: data, skip },
                    rows: 0,
                }
            }
            _ => State::Empty,
        };
        self.textures[index as usize] = slot;
        let queued = matches!(self.textures[index as usize].state, State::Queued { .. });
        self.begin_full_chain(texture, held);
        self.layers_changed = true;
        self.enqueue(hidden);
        if queued {
            self.enqueue(texture);
        } else {
            self.count_waiting();
        }
        Ok(held)
    }

    /// Destroys a texture in frame `frame`: its layer is free for the next texture of its key,
    /// and texels that are still waiting are released.
    pub fn destroy(&mut self, texture: Handle, frame: u32) -> Result<(), TextureError> {
        let slot = *self.slot(texture)?;
        self.cancel_reload(texture);
        self.forget_dropped(texture);
        if let Ok(owner) = self.slot_mut(slot.owner) {
            owner.incoming = Handle::NONE;
        }
        self.handles
            .release(texture, frame)
            .map_err(TextureError::Core)?;
        match slot.state {
            State::Queued { source, .. } => {
                self.release_unused(source);
                self.queue.retain(|&queued| queued != texture);
            }
            State::Uploaded { source, .. } => {
                if self.holds_after_upload(source) {
                    self.release_unused(source);
                }
                self.layers_changed = true;
            }
            State::Empty => {}
        }
        self.vacate(&slot);
        self.count_waiting();
        Ok(())
    }

    /// True when the store still holds an uploaded source and must release it if the texture gets
    /// other texels or is destroyed: a generator always, and an image or data while the store keeps
    /// copies.
    fn holds_after_upload(&self, source: Source) -> bool {
        matches!(source, Source::Generated { .. })
            || (self.keep_copies && matches!(source, Source::Image { .. } | Source::Data { .. }))
    }

    /// True when the store owns the texels that a source reads and so releases them. A progressive
    /// texture's kept levels read a buffer that its hidden full chain owns.
    fn owns_source(&self, source: Source) -> bool {
        !matches!(source, Source::ReducedData { .. })
    }

    /// Releases texels that went to no texture: an image in the next frame's list, and data once
    /// the lists recorded so far cannot run again.
    fn release_unused(&mut self, source: Source) {
        self.releases.push(Release {
            source,
            after: match source {
                Source::Image { .. } | Source::Generated { .. } => 0,
                Source::Data { .. } | Source::ReducedData { .. } | Source::Region { .. } => {
                    self.recorded
                }
            },
            texture: Handle::NONE,
        });
    }

    /// True when the handle names a live texture.
    pub fn is_live(&self, texture: Handle) -> bool {
        self.handles.is_live(texture)
    }

    /// True when two textures share a texture array, so a shader that binds the array of one
    /// reads the other at its own layer.
    pub fn same_array(&self, first: Handle, second: Handle) -> bool {
        match (self.slot(first), self.slot(second)) {
            (Ok(a), Ok(b)) => a.array == b.array,
            _ => false,
        }
    }

    /// The layer that a material samples a texture from, once its texels are on the GPU. A texture
    /// keeps its layer while a rectangle of it uploads, over however many frames. A map of a pass's
    /// target takes the first layer of the state that the pass wrote last.
    pub fn ready_layer(&self, texture: Handle) -> Option<u32> {
        let slot = self.slot(texture).ok()?;
        let array = &self.arrays[slot.array as usize];
        let ready = match array.pass {
            Some((_, target)) => target.is_some(),
            None => slot.draws(),
        };
        ready.then_some(slot.layer + array.pass_layer)
    }

    /// Gives the maps of view `view`'s target the first layer of the state that its pass wrote
    /// last, from this frame on.
    pub fn set_pass_layer(&mut self, view: u32, layer: u32) {
        for array in &mut self.arrays {
            if array.live == 0 || array.pass.is_none_or(|(of, _)| of != view) {
                continue;
            }
            if array.pass_layer != layer {
                array.pass_layer = layer;
                self.pass_layers_changed = true;
            }
        }
    }

    /// The GPU array and layer that a shader copies a texture from, once its texels are on the
    /// GPU: a 2D texture's, whose layers a shader samples. A 3D or cube texture has no such array,
    /// and a texture that still uploads has none either. That includes one of which a rectangle
    /// uploads, since the copy is made once and must hold the whole rectangle.
    pub fn copy_source(&self, texture: Handle) -> Option<(u32, u32)> {
        let slot = self.slot(texture).ok()?;
        let array = &self.arrays[slot.array as usize];
        (array.key.kind == Kind::Layers && matches!(slot.state, State::Uploaded { .. }))
            .then(|| (self.array_id(slot.array), slot.layer))
    }

    /// Whether a texture's texels on the GPU come from an image that holds colors multiplied by
    /// their alpha, and in which encoding the colors were multiplied.
    pub fn premultiplied(&self, texture: Handle) -> Premultiplied {
        let Ok(slot) = self.slot(texture) else {
            return Premultiplied::No;
        };
        match slot.state {
            State::Uploaded {
                source: Source::Image { flags, .. },
                ..
            } if flags & upload_flags::PREMULTIPLIED_ALPHA != 0 => {
                if self.arrays[slot.array as usize].key.format == format::RGBA8_UNORM_SRGB {
                    Premultiplied::Srgb
                } else {
                    Premultiplied::Linear
                }
            }
            _ => Premultiplied::No,
        }
    }

    /// The GPU id of the bind group that samples a live texture: its array with its sampler. A 3D
    /// texture has none.
    pub fn group_id(&self, texture: Handle) -> Option<u32> {
        let slot = self.slot(texture).ok()?;
        (slot.group != NO_GROUP).then(|| self.ids.first_group + slot.group)
    }

    /// True when `texture` is a live 3D texture, whether its texels are on the GPU yet or not.
    pub fn is_volume(&self, texture: Handle) -> bool {
        self.slot(texture)
            .is_ok_and(|slot| self.arrays[slot.array as usize].key.kind == Kind::Volume)
    }

    /// The GPU id of a 3D texture and its size in texels along each axis, once its texels are on
    /// the GPU.
    pub fn ready_volume(&self, texture: Handle) -> Option<(u32, [u32; 3])> {
        let slot = self.slot(texture).ok()?;
        let key = self.arrays[slot.array as usize].key;
        (key.kind == Kind::Volume && matches!(slot.state, State::Uploaded { .. })).then(|| {
            (
                self.array_id(slot.array),
                [key.width, key.height, key.depth],
            )
        })
    }

    /// The GPU id of a 3D texture whose texels reached the GPU in its array's current generation,
    /// even while newer texels wait to upload. A picture that reads a table this way keeps the old
    /// table until the new one lands, instead of losing the table for a frame or two.
    pub fn held_volume(&self, texture: Handle) -> Option<u32> {
        let slot = self.slot(texture).ok()?;
        let array = &self.arrays[slot.array as usize];
        (array.key.kind == Kind::Volume && slot.shown_now(array.generation))
            .then(|| self.array_id(slot.array))
    }

    /// The GPU id of a cube texture and its mip levels, once its texels are on the GPU.
    pub fn ready_cube(&self, texture: Handle) -> Option<(u32, u32)> {
        let slot = self.slot(texture).ok()?;
        let key = self.arrays[slot.array as usize].key;
        (key.kind == Kind::Cube && matches!(slot.state, State::Uploaded { .. }))
            .then(|| (self.array_id(slot.array), key.mips))
    }

    /// The GPU id, the mip levels and the generator id of a cube texture whose generator has run,
    /// or `None` for any other texture.
    pub fn generated_cube(&self, texture: Handle) -> Option<(u32, u32, u32)> {
        let slot = self.slot(texture).ok()?;
        let key = self.arrays[slot.array as usize].key;
        match slot.state {
            State::Uploaded {
                source: Source::Generated { id },
                ..
            } if key.kind == Kind::Cube => Some((self.array_id(slot.array), key.mips, id)),
            _ => None,
        }
    }

    /// The GPU bytes of a texture: its layers, with every mip level that the GPU holds.
    pub fn bytes(&self, texture: Handle) -> Result<u64, TextureError> {
        let key = self.arrays[self.slot(texture)?.array as usize].key;
        Ok(key.layer_bytes() * u64::from(key.depth))
    }

    /// The GPU bytes that every array holds, its free layers included, with the GPU textures that
    /// arrays left, until the next frame's list destroys them. The targets of views are the render
    /// graph's, so they do not count.
    pub fn memory_bytes(&self) -> u64 {
        let arrays: u64 = self
            .arrays
            .iter()
            .filter(|array| array.key.kind != Kind::Pass)
            .map(|array| array.bytes(array.capacity))
            .sum();
        arrays + self.retired.iter().map(|&(_, bytes)| bytes).sum::<u64>()
    }

    /// The GPU bytes of the targets that render passes draw into, which [`Self::memory_bytes`] leaves
    /// out.
    pub fn pass_bytes(&self) -> u64 {
        self.arrays
            .iter()
            .filter(|array| array.key.kind == Kind::Pass)
            .map(|array| array.bytes(array.capacity))
            .sum()
    }

    /// The GPU bytes of the layers that hold a texture that stays, in the GPU textures that the
    /// arrays hold now. It leaves out what [`Self::memory_bytes`] adds: the free layers, the layers
    /// of textures that move to a smaller array, and the GPU textures that arrays left. A texture
    /// whose array has not grown to take it yet counts from the frame that grows it.
    pub fn used_bytes(&self) -> UsedBytes {
        let mut used = UsedBytes::default();
        for array in &self.arrays {
            let bytes = array.bytes(array.staying().min(array.capacity));
            match array.key.kind {
                Kind::Layers => used.maps += bytes,
                Kind::Cube => used.cubes += bytes,
                Kind::Volume => used.volumes += bytes,
                Kind::Pass => {}
            }
        }
        used
    }

    /// Sets the bytes that one frame may upload.
    pub fn set_budget(&mut self, bytes: u32) {
        self.budget = bytes;
    }

    /// The bytes that one frame may upload.
    pub fn budget(&self) -> u32 {
        self.budget
    }

    /// Makes the next recorded frame upload every texel that is ready, whatever its budget, as a
    /// held frame, the only one drawn, must.
    pub fn upload_all_next_frame(&mut self) {
        self.unbudgeted = true;
    }

    /// Uploads compressed texels in whole layers of a level (`whole`), for a device that refuses a
    /// part of one. A frame can then pass its budget by one layer.
    pub fn set_whole_compressed_layers(&mut self, whole: bool) {
        self.whole_compressed_layers = whole;
    }

    /// Keeps each texture's texels after its upload (`keep`), so that a new GPU device uploads
    /// them again, or frees them once no list can read them. The engine sets this once, before a
    /// sketch runs. A change to false releases the copies that the store still holds, as if each
    /// upload had just finished.
    pub fn set_keep_copies(&mut self, keep: bool) {
        if keep == self.keep_copies {
            return;
        }
        self.keep_copies = keep;
        if keep {
            return;
        }
        let recorded = self.recorded;
        for slot in 0..self.textures.len() {
            let State::Uploaded {
                source,
                released_in: 0,
            } = self.textures[slot].state
            else {
                continue;
            };
            if !matches!(source, Source::Image { .. } | Source::Data { .. }) {
                continue;
            }
            let generation = u32::from(self.handles.generations()[slot]);
            self.releases.push(Release {
                source,
                after: match source {
                    Source::Data { .. } => recorded,
                    _ => 0,
                },
                texture: Handle::new(slot as u32, generation),
            });
        }
    }

    /// True while the store keeps each texture's texels after its upload.
    pub fn keep_copies(&self) -> bool {
        self.keep_copies
    }

    /// Holds every hidden full chain until `held` is false, so a scene's first frame draws its
    /// reduced first maps and the full chains upload after it. The engine sets it before a setup
    /// and clears it once the first frame has drawn.
    pub fn set_hold_full_chains(&mut self, held: bool) {
        self.hold_full_chains = held;
    }

    /// True while hidden full chains wait for the first frame.
    pub fn hold_full_chains(&self) -> bool {
        self.hold_full_chains
    }

    /// Caps the anisotropy of every sampler, which the GPU makes again when the cap changes.
    pub fn set_max_anisotropy(&mut self, cap: u32) {
        let cap = cap.max(1);
        if cap == self.max_anisotropy {
            return;
        }
        self.max_anisotropy = cap;
        for sampler in &mut self.samplers {
            sampler.created = false;
        }
        for group in &mut self.groups {
            group.created = false;
        }
    }

    /// The largest anisotropy that samplers use.
    pub fn max_anisotropy(&self) -> u32 {
        self.max_anisotropy
    }

    /// Notes what the thread that draws has: the newest image id it received, and the newest frame
    /// it took.
    pub fn sync(&mut self, images_arrived: u32, frames_taken: u32) {
        self.arrived = images_arrived;
        self.frames_taken = frames_taken;
    }

    /// Takes the next image id for a generator whose code the thread that draws runs on textures
    /// that the store does not hold, such as the reflection probes' maps. The caller sends the
    /// generator under that id, in the order of the ids, as it sends images.
    pub fn take_image_id(&mut self) -> u32 {
        self.last_image = next_frame(self.last_image);
        self.last_image
    }

    /// True once the thread that draws holds the image or generator of id `id`.
    pub fn has_arrived(&self, id: u32) -> bool {
        id != 0 && !frame_after(id, self.arrived)
    }

    /// The last image id handed out, or 0 before the first.
    pub fn images_sent(&self) -> u32 {
        self.last_image
    }

    /// What the uploads did.
    pub fn stats(&self) -> UploadStats {
        UploadStats {
            waiting: self.queue.len() as u32,
            ..self.stats
        }
    }

    /// True once after a map became ready to draw or stopped drawing, so the maps table uploads
    /// again.
    pub fn take_layers_changed(&mut self) -> bool {
        std::mem::take(&mut self.layers_changed)
    }

    /// The slots of the textures that read as other texels since
    /// [`Self::forget_new_texels`]: new ones reached the GPU, or the texture stopped drawing until
    /// its next ones do, as [`Self::ready_layer`] says. A layer that stays the same hides neither. A
    /// texture that only moves, or that changes its largest level, comes with new draw tables and
    /// does not count. A pass's target does not count either: the render graph knows when a pass
    /// writes it.
    pub(crate) fn new_texels(&self) -> &Bitset {
        &self.new_texels
    }

    /// Forgets which textures got other texels, once every reader knows.
    pub(crate) fn forget_new_texels(&mut self) {
        self.new_texels.clear_all();
    }

    /// Says which textures only overlays draw, by slot, as the draw tables found them.
    pub(crate) fn set_overlay_only(&mut self, only: &Bitset) {
        self.overlay_only.clear_all();
        for slot in only.iter_ones() {
            self.overlay_only.insert(slot);
        }
    }

    /// Notes that the scene shows `texture` too, so its new texels reach a resting view.
    pub(crate) fn take_from_overlays(&mut self, texture: Handle) {
        if !texture.is_none() {
            self.overlay_only.clear(texture.slot());
        }
    }

    /// True when the last recorded texture work did more than give new texels to textures that
    /// only overlays draw, such as an upload of a texture that the scene shows, or an array that
    /// grew.
    pub(crate) fn scene_work(&self) -> bool {
        self.scene_work
    }

    /// True once after the newest state of a pass moved to its target's other layers, so the maps
    /// of the target read another layer. A pass with an odd count of steps moves it in each frame
    /// that it runs. An even count writes both states and leaves the newest in the same layers, and
    /// a pass without history has one state, so this says nothing about whether a pass ran.
    pub fn take_pass_layers_changed(&mut self) -> bool {
        std::mem::take(&mut self.pass_layers_changed)
    }

    /// Records the frame's texture work: arrays made, grown or shrunk, textures that move to a
    /// smaller array, releases, uploads within the budget, mip levels, samplers and bind groups.
    /// Returns true when it made a bind group again, which render bundles that bind it must see.
    /// While load-only frames upload apart, it records nothing until a frame uploads everything,
    /// which ends that.
    pub fn record(&mut self, list: &mut DrawList, frame: u32) -> Result<bool, RecordError> {
        if self.apart && !self.unbudgeted {
            return Ok(false);
        }
        self.record_work(list, frame)?;
        self.apart = false;
        self.create_groups(list)
    }

    /// Records the texture work alone, for a frame that only loads. With `apart`, the lists of the
    /// other frames never draw, so they leave the textures alone, and the hidden full chains wait
    /// for the first one that draws. The frame makes no bind group, as nothing draws with one, and a
    /// group may bind a target that no frame has made yet. A frame that fails leaves its list empty,
    /// so the store no longer knows what the GPU holds, and the next reset starts every texture again.
    pub fn record_loads(
        &mut self,
        list: &mut DrawList,
        frame: u32,
        apart: bool,
    ) -> Result<(), RecordError> {
        self.apart |= apart;
        self.record_work(list, frame)
            .inspect_err(|_| self.apart = false)
    }

    /// The bytes of the texels in engine memory that the next frame can start to upload.
    pub fn waiting_bytes(&self) -> u64 {
        self.queue
            .iter()
            .filter_map(|&handle| self.slot(handle).ok())
            .filter(|slot| slot.owner == Handle::NONE)
            .map(|slot| match slot.state {
                State::Queued {
                    source: Source::Data { slot } | Source::Region { slot, .. },
                    ..
                } => std::mem::size_of_val(&self.data[slot as usize][..]) as u64,
                _ => 0,
            })
            .sum()
    }

    /// Records everything but the bind groups.
    fn record_work(&mut self, list: &mut DrawList, frame: u32) -> Result<(), RecordError> {
        self.recorded = frame;
        let start = list.len();
        for &(id, _) in &self.retired {
            list.push(Op::DestroyTexture, &[id])?;
        }
        self.retired.clear();
        let grown = self.grow_arrays(list, frame)?;
        let moved = self.record_moves(list, frame)?;
        let shrunk = self.shrink_arrays(list, frame)?;
        if grown || moved || shrunk {
            // The copies land before the uploads that follow, which WebGPU would otherwise run
            // first, and which may fill layers that the copies write.
            list.push(Op::Submit, &[])?;
        }
        self.record_releases(list, frame)?;
        self.scene_work = list.len() != start;
        self.upload(list, frame)?;
        for &(id, layer) in &self.finished {
            list.push(Op::GenerateMipmaps, &[id, layer])?;
        }
        self.create_samplers(list)
    }

    /// Makes a GPU texture of `capacity` layers for an array, under its other texture id when it
    /// has one already, which then retires with its bytes. Returns the old id and the new one.
    fn remake_array(
        &mut self,
        index: u32,
        capacity: u32,
        list: &mut DrawList,
    ) -> Result<(u32, u32), RecordError> {
        let array = &self.arrays[index as usize];
        let (key, old_capacity) = (array.key, array.capacity);
        let old_id = self.array_id(index);
        let new_id = if old_capacity > 0 {
            self.retired.push((old_id, array.bytes(old_capacity)));
            self.arrays[index as usize].generation ^= 1;
            self.array_id(index)
        } else {
            old_id
        };
        // Images upload into and mip levels draw into a texture that textures share, and a
        // texture that changes size copies its layers. Images upload into a cube texture of 8-bit
        // texels too. A texture of a format that takes writes only, a 3D texture and a cube
        // texture of floats take writes only.
        let usage = if format::writes_only(key.format) || key.kind == Kind::Volume {
            texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST
        } else if key.kind == Kind::Cube {
            let images = if format::makes_mipmaps(key.format) {
                texture_usage::RENDER_ATTACHMENT
            } else {
                0
            };
            texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST | images
        } else {
            texture_usage::TEXTURE_BINDING
                | texture_usage::COPY_DST
                | texture_usage::COPY_SRC
                | texture_usage::RENDER_ATTACHMENT
        };
        list.push(
            Op::CreateTexture,
            &[
                new_id,
                key.width,
                key.height,
                capacity,
                key.format,
                usage,
                1,
                key.mips,
                key.view(),
            ],
        )?;
        self.arrays[index as usize].capacity = capacity;
        self.forget_groups_of(index);
        Ok((old_id, new_id))
    }

    /// Copies `layers` layers of every mip level of an array of `key` from `from` (texture id,
    /// first level, first layer) into `to`.
    fn copy_layers(
        list: &mut DrawList,
        key: ArrayKey,
        from: (u32, u32, u32),
        to: (u32, u32, u32),
        layers: u32,
    ) -> Result<(), RecordError> {
        for level in 0..key.mips {
            list.push(
                Op::CopyTextureToTexture,
                &[
                    from.0,
                    from.1 + level,
                    0,
                    0,
                    from.2,
                    to.0,
                    to.1 + level,
                    0,
                    0,
                    to.2,
                    format::level_size(key.width, level),
                    format::level_size(key.height, level),
                    layers,
                ],
            )?;
        }
        Ok(())
    }

    /// Makes each array's GPU texture big enough for its layers in use, copying what a smaller
    /// one held. Returns true when it copied.
    fn grow_arrays(&mut self, list: &mut DrawList, frame: u32) -> Result<bool, RecordError> {
        let mut copied = false;
        for index in 0..self.arrays.len() as u32 {
            let array = &self.arrays[index as usize];
            let (key, old_capacity) = (array.key, array.capacity);
            if array.live == 0 || array.layers_in_use() <= old_capacity {
                continue;
            }
            let capacity = array.layers_needed();
            let (old_id, new_id) = self.remake_array(index, capacity, list)?;
            self.arrays[index as usize].grown_in = frame;
            if old_capacity > 0 {
                Self::copy_layers(list, key, (old_id, 0, 0), (new_id, 0, 0), old_capacity)?;
                copied = true;
            }
        }
        Ok(copied)
    }

    /// Copies the levels that each moving texture takes along into its new layers, and frees the
    /// layers it left. Returns true when it copied.
    fn record_moves(&mut self, list: &mut DrawList, frame: u32) -> Result<bool, RecordError> {
        let mut copied = false;
        for k in 0..self.moves.len() {
            let Move {
                texture,
                from,
                to,
                layers,
                level,
            } = self.moves[k];
            if let Ok(slot) = self.slot(texture)
                && (slot.array, slot.layer) == to
                && slot.draws()
            {
                let key = self.arrays[to.0 as usize].key;
                let source = (self.array_id(from.0), level, from.1);
                let target = (self.array_id(to.0), 0, to.1);
                Self::copy_layers(list, key, source, target, layers)?;
                copied = true;
            }
            if let Ok(slot) = self.slot_mut(texture) {
                slot.moving = false;
            }
            let array = &mut self.arrays[from.0 as usize];
            array.mark(from.1, false);
            array.leaving -= layers;
            array.left_in = frame;
        }
        self.moves.clear();
        Ok(copied)
    }

    /// Releases the GPU texture of each array that holds no texture, and makes each array whose
    /// GPU texture holds more free layers than it keeps smaller, its textures in its lowest
    /// layers. Returns true when it copied.
    fn shrink_arrays(&mut self, list: &mut DrawList, frame: u32) -> Result<bool, RecordError> {
        let mut copied = false;
        for index in 0..self.arrays.len() as u32 {
            let array = &self.arrays[index as usize];
            let (key, old_capacity) = (array.key, array.capacity);
            if key.kind == Kind::Pass {
                // The render graph owns the target, so the store only stops binding it.
                if array.live == 0 && old_capacity > 0 {
                    self.arrays[index as usize].capacity = 0;
                    self.arrays[index as usize].pass = None;
                    self.forget_groups_of(index);
                }
                continue;
            }
            if array.live == 0 {
                if old_capacity > 0 {
                    // A list never destroys what it reads itself, as a capture replays it: the
                    // texture that this frame's moves copy from goes with the next frame's list.
                    let id = self.array_id(index);
                    if array.left_in == frame {
                        self.retired.push((id, array.bytes(old_capacity)));
                    } else {
                        list.push(Op::DestroyTexture, &[id])?;
                    }
                    self.arrays[index as usize].capacity = 0;
                    self.forget_groups_of(index);
                }
                self.arrays[index as usize].compact = false;
                continue;
            }
            let capacity = array.target_capacity();
            // An array that grew in this frame shrinks in the next, so its retired texture is
            // gone before its id comes back.
            if capacity >= old_capacity || array.grown_in == frame {
                continue;
            }
            let used = array.used;
            let in_use = array.layers_in_use();
            let (old_id, new_id) = self.remake_array(index, capacity, list)?;
            let mut next = 0;
            let mut layer = 0;
            while layer < in_use {
                let start = layer;
                while layer < in_use && self.arrays[index as usize].is_used(layer) {
                    layer += 1;
                }
                if layer > start {
                    let run = layer - start;
                    Self::copy_layers(list, key, (old_id, 0, start), (new_id, 0, next), run)?;
                    next += run;
                } else {
                    layer += 1;
                }
            }
            for slot in self.handles.live().iter_ones() {
                let texture = &mut self.textures[slot as usize];
                if texture.array == index {
                    texture.layer = rank(&used, texture.layer);
                }
            }
            let array = &mut self.arrays[index as usize];
            array.used = [0; (MAX_LAYERS / 64) as usize];
            let live = array.live;
            array.mark_run(live);
            array.compact = false;
            self.layers_changed = true;
            copied = true;
        }
        Ok(copied)
    }

    /// Releases the texels that no list of this frame or a later one reads, and notes the frame
    /// of the release on their texture. The thread that draws must hold an image before a list
    /// releases it, and must have taken a frame after the last list that reads data before the
    /// data is freed.
    fn record_releases(&mut self, list: &mut DrawList, frame: u32) -> Result<(), RecordError> {
        let (arrived, taken) = (self.arrived, self.frames_taken);
        let due = |r: &Release| match r.source.last_image() {
            Some(last) => {
                !frame_after(last, arrived) && (r.after == 0 || frame_after(frame, r.after))
            }
            None => frame_after(taken, r.after),
        };
        for release in self.releases.iter().filter(|r| due(r)) {
            match release.source {
                Source::Image { id, count, .. } => {
                    for image in id..id + count {
                        list.push(Op::ReleaseImage, &[image])?;
                    }
                }
                Source::Generated { id, .. } => list.push(Op::ReleaseImage, &[id])?,
                Source::Data { slot } | Source::Region { slot, .. } => {
                    self.data[slot as usize] = Vec::new()
                }
                // A progressive texture's kept levels never own the buffer.
                Source::ReducedData { .. } => {}
            }
            if let Ok(slot) = self.handles.resolve(release.texture) {
                let state = &mut self.textures[slot as usize].state;
                if let State::Uploaded { source, .. } = *state
                    && source == release.source
                {
                    *state = State::Uploaded {
                        source,
                        released_in: frame,
                    };
                }
            }
        }
        self.releases.retain(|r| !due(r));
        Ok(())
    }

    fn forget_groups_of(&mut self, array: u32) {
        for group in self.groups.iter_mut().filter(|g| g.key.binds_array(array)) {
            group.created = false;
        }
        // Targets of views that the graph has not made yet bind the white texel's array.
        let white = self.slot(self.placeholder).map(|white| white.array);
        if white == Ok(array) {
            for index in 0..self.arrays.len() {
                if matches!(self.arrays[index].pass, Some((_, None))) {
                    let pass = index as u32;
                    for group in self.groups.iter_mut().filter(|g| g.key.binds_array(pass)) {
                        group.created = false;
                    }
                }
            }
        }
    }

    /// Uploads waiting texels in the queue's order, by residency group and then in the order the
    /// textures got them, until the frame's budget is spent: a band of rows of blocks of one layer
    /// of one mip level at a time. Each frame uploads at least one row, or one whole layer where the
    /// device takes no less, so a budget below it still makes progress. A whole layer that other
    /// uploads left no room for goes up in the next frame, so uploads in every frame cannot hold it
    /// back. Notes each layer of a
    /// texture whose last rows went up, and whose GPU makes its mip levels, in [`Self::finished`].
    fn upload(&mut self, list: &mut DrawList, frame: u32) -> Result<(), RecordError> {
        self.finished.clear();
        let budget = if self.unbudgeted {
            u64::MAX
        } else {
            u64::from(self.budget)
        };
        self.unbudgeted = false;
        let mut spent: u64 = 0;
        let mut spent_all = false;
        let mut waited = std::mem::replace(&mut self.waited, Handle::NONE);
        for k in 0..self.queue.len() {
            if spent_all {
                break;
            }
            let handle = self.queue[k];
            let Ok(index) = self.handles.resolve(handle) else {
                continue;
            };
            let slot = self.textures[index as usize];
            let State::Queued { source, mut rows } = slot.state else {
                continue;
            };
            // A hidden full chain waits for its texture's first map, so the full chain never
            // arrives before the reduced chain that the texture draws, and never in the frame
            // that the first map lands. The first view's full chains also wait until every one of
            // the first view's first maps is up, so the first drawn frame draws every reduced
            // chain.
            if slot.owner != Handle::NONE {
                if self.hold_full_chains || self.apart {
                    continue;
                }
                let owner = self.slot(slot.owner).ok();
                if owner.is_none_or(|owner| owner.first_map_due() || owner.uploaded_in == frame) {
                    continue;
                }
                if owner.is_some_and(|owner| owner.residency == 0) && self.waiting_in[0] > 0 {
                    continue;
                }
            }
            if source
                .last_image()
                .is_some_and(|last| frame_after(last, self.arrived))
            {
                continue;
            }
            self.scene_work |= !self.overlay_only.get(index);
            let key = self.arrays[slot.array as usize].key;
            let id = self.array_id(slot.array);
            let levels = slot.source_levels(key);
            let block = format::block_size(key.format);
            let total = if let Source::Region { height, .. } = source {
                height
            } else if matches!(source, Source::Generated { .. }) {
                1
            } else {
                key.rows(levels)
            };
            if let Source::Region {
                slot: data,
                x,
                y,
                width,
                ..
            } = source
            {
                // A rectangle's rows sit tightly packed at its own width, and go to their place in
                // level 0 of the texture's layer.
                let row_bytes = u64::from(width) * 4;
                while rows < total {
                    let left = budget.saturating_sub(spent);
                    let mut take = u64::from(total - rows).min(left / row_bytes) as u32;
                    if take == 0 {
                        if spent > 0 {
                            spent_all = true;
                            break;
                        }
                        take = 1;
                    }
                    let bytes = words_as_bytes(&self.data[data as usize]);
                    let offset = u64::from(rows) * row_bytes;
                    let length = u64::from(take) * row_bytes;
                    let texels = &bytes[offset as usize..(offset + length) as usize];
                    list.push(
                        Op::WriteTexture,
                        &[
                            id,
                            0,
                            x,
                            y + rows,
                            slot.layer,
                            width,
                            take,
                            1,
                            memory_address(texels),
                            length as u32,
                        ],
                    )?;
                    spent += length;
                    rows += take;
                }
            } else {
                if let Source::Generated { id: generator } = source {
                    // The generator makes the whole map in one command, outside the upload budget,
                    // so the frame that records it already draws with the map.
                    list.push(Op::GenerateTexture, &[id, generator])?;
                    rows = total;
                }
                let whole = self.whole_compressed_layers && format::is_compressed(key.format);
                while rows < total {
                    let band = key.band(rows, levels);
                    let least = if whole { band.rows_left } else { 1 };
                    let left = budget.saturating_sub(spent);
                    let mut take = u64::from(band.rows_left).min(left / band.row_bytes) as u32;
                    if take < least {
                        if spent > 0 && waited != handle {
                            if whole {
                                self.waited = handle;
                            }
                            spent_all = true;
                            break;
                        }
                        waited = Handle::NONE;
                        take = least;
                    }
                    let layer = slot.layer + band.layer;
                    let y = band.row * block;
                    if let Source::Image {
                        id: first, flags, ..
                    } = source
                    {
                        let image = first + band.layer;
                        list.push(
                            Op::UploadImage,
                            &[id, 0, 0, y, layer, key.width, take, image, flags, 0, y],
                        )?;
                    } else if let Some((data, skip)) = data_source(source) {
                        let bytes = words_as_bytes(&self.data[data as usize]);
                        let length = u64::from(take) * band.row_bytes;
                        let start = (skip + band.offset) as usize;
                        let texels = &bytes[start..start + length as usize];
                        // The last row of blocks may reach past the level's edge.
                        let level_height = format::level_size(key.height, band.level);
                        list.push(
                            Op::WriteTexture,
                            &[
                                id,
                                band.level,
                                0,
                                y,
                                layer,
                                format::level_size(key.width, band.level),
                                (take * block).min(level_height - y),
                                1,
                                memory_address(texels),
                                length as u32,
                            ],
                        )?;
                    }
                    spent += u64::from(take) * band.row_bytes;
                    rows += take;
                }
            }
            self.textures[index as usize].state = if rows == total {
                if slot.mipmaps && key.mips > 1 {
                    for layer in slot.layer..slot.layer + key.depth {
                        self.finished.push((id, layer));
                    }
                }
                // A generator stays for a new GPU device, which runs it again. So does every source
                // while the store keeps copies, which is what a new device uploads again. A
                // rectangle is left out: it cannot fill the rest of a texture by itself. The
                // kept levels of a progressive texture are left out too: the hidden full chain's
                // source owns the buffer.
                if self.owns_source(source) && !self.holds_after_upload(source) {
                    self.releases.push(Release {
                        source,
                        after: frame,
                        texture: handle,
                    });
                }
                self.layers_changed = true;
                self.new_texels.insert(index);
                self.textures[index as usize].shown =
                    Some(self.arrays[slot.array as usize].generation);
                self.textures[index as usize].uploaded_in = frame;
                self.textures[index as usize].on_gpu = true;
                State::Uploaded {
                    source,
                    released_in: 0,
                }
            } else {
                State::Queued { source, rows }
            };
        }
        let handles = &self.handles;
        let textures = &self.textures;
        let before = self.queue.len();
        self.queue.retain(|&handle| {
            handles
                .resolve(handle)
                .is_ok_and(|index| matches!(textures[index as usize].state, State::Queued { .. }))
        });
        if self.queue.len() != before {
            self.count_waiting();
        }
        let spent = spent.min(u64::from(u32::MAX)) as u32;
        self.stats.last_frame_bytes = spent;
        self.stats.largest_frame_bytes = self.stats.largest_frame_bytes.max(spent);
        Ok(())
    }

    fn create_samplers(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        let cap = self.max_anisotropy;
        for (index, sampler) in self.samplers.iter_mut().enumerate() {
            if sampler.created {
                continue;
            }
            let s = sampler.sampling;
            let linear = [s.mag_filter, s.min_filter, s.mip_filter]
                .iter()
                .all(|&f| f == filter::LINEAR);
            let anisotropy = if linear { s.anisotropy.min(cap) } else { 1 };
            list.push(
                Op::CreateSampler,
                &[
                    self.ids.first_sampler + index as u32,
                    s.wrap[0],
                    s.wrap[1],
                    address::CLAMP_TO_EDGE,
                    s.mag_filter,
                    s.min_filter,
                    s.mip_filter,
                    0f32.to_bits(),
                    32f32.to_bits(),
                    compare::NONE,
                    anisotropy,
                ],
            )?;
            sampler.created = true;
        }
        Ok(())
    }

    /// Makes each bind group of an array whose GPU texture exists, when the GPU lacks it or holds
    /// it for an older texture. Returns true when it made any.
    fn create_groups(&mut self, list: &mut DrawList) -> Result<bool, RecordError> {
        let mut made = false;
        for index in 0..self.groups.len() {
            let group = self.groups[index];
            let without_texture = |array: u32| self.arrays[array as usize].capacity == 0;
            let id = self.ids.first_group + index as u32;
            match group.key {
                _ if group.created => continue,
                GroupKey::Single { array, sampler } => {
                    if without_texture(array) {
                        continue;
                    }
                    list.push(
                        Op::CreateBindGroup,
                        &[
                            id,
                            layout::TEXTURES,
                            2,
                            0,
                            resource_kind::TEXTURE,
                            self.array_id(array),
                            0,
                            0,
                            1,
                            resource_kind::SAMPLER,
                            self.ids.first_sampler + sampler,
                            0,
                            0,
                        ],
                    )?;
                }
                GroupKey::Maps(key) => {
                    if key.pairs().any(|(array, _)| without_texture(array)) {
                        continue;
                    }
                    // Each slot's array at the binding of its slot, then each slot's sampler
                    // after every array, then the displacement map's array and sampler. A
                    // material that reads the scene's depth leaves out the last slot and the
                    // displacement map, under a layout of its own.
                    let mut words = [0; 3 + (2 * MAP_SET_SLOTS + 2) * 5];
                    let slots = if key.scene {
                        MAP_SET_SLOTS - 1
                    } else {
                        MAP_SET_SLOTS
                    };
                    let layout = if key.scene {
                        layout::MATERIAL_MAPS_SCENE
                    } else if key.parallax {
                        layout::MATERIAL_MAPS_PARALLAX
                    } else {
                        layout::MATERIAL_MAPS
                    };
                    let count = if key.scene { 2 * slots } else { 2 * slots + 2 };
                    words[..3].copy_from_slice(&[id, layout, count as u32]);
                    if !key.scene {
                        let (array, sampler) = key.height;
                        let height = 3 + 5 * 2 * slots;
                        words[height..height + 10].copy_from_slice(&[
                            HEIGHT_BINDING,
                            resource_kind::TEXTURE,
                            self.array_id(array),
                            0,
                            0,
                            HEIGHT_BINDING + 1,
                            resource_kind::SAMPLER,
                            self.ids.first_sampler + sampler,
                            0,
                            0,
                        ]);
                    }
                    for (k, &(array, sampler)) in key.slots[..slots].iter().enumerate() {
                        let texture = 3 + 5 * k;
                        words[texture..texture + 5].copy_from_slice(&[
                            k as u32,
                            resource_kind::TEXTURE,
                            self.array_id(array),
                            0,
                            0,
                        ]);
                        let at = 3 + 5 * (slots + k);
                        words[at..at + 5].copy_from_slice(&[
                            (MAP_SET_SLOTS + k) as u32,
                            resource_kind::SAMPLER,
                            self.ids.first_sampler + sampler,
                            0,
                            0,
                        ]);
                    }
                    list.push(Op::CreateBindGroup, &words[..3 + 5 * count])?;
                }
            }
            self.groups[index].created = true;
            made = true;
        }
        Ok(made)
    }

    /// Forgets every GPU object after the thread that draws replaced the GPU. Textures whose
    /// images the thread still holds, or whose data the store still holds, upload again from the
    /// start; the rest wait for new texels.
    #[optimize(size)]
    pub fn reset_gpu(&mut self) {
        if self.apart {
            // The GPU holds what the load-only frames made. Only the render graph's targets are new.
            for index in 0..self.arrays.len() {
                let array = &mut self.arrays[index];
                if let Some((view, _)) = array.pass {
                    array.pass = Some((view, None));
                    array.capacity = u32::from(array.live > 0);
                    self.forget_groups_of(index as u32);
                }
            }
            self.layers_changed = true;
            return;
        }
        self.retired.clear();
        for array in &mut self.arrays {
            array.capacity = 0;
            array.generation = 0;
            if let Some((view, _)) = array.pass {
                array.pass = Some((view, None));
                array.capacity = u32::from(array.live > 0);
            }
        }
        for sampler in &mut self.samplers {
            sampler.created = false;
        }
        for group in &mut self.groups {
            group.created = false;
        }
        let taken = self.frames_taken;
        for slot in self.handles.live().iter_ones() {
            let texture = &mut self.textures[slot as usize];
            texture.on_gpu = false;
            let held = |source: Source, released_in: u32| match source {
                // The list that releases the image never ran, so the image is still there.
                Source::Image { .. } => released_in == 0 || frame_after(released_in, taken),
                // The store frees data as it records the release.
                Source::Data { .. } => released_in == 0,
                // A rectangle cannot fill the rest of a texture whose texels the GPU lost.
                Source::Region { .. } => false,
                // The store keeps a generator until the texture no longer uses it.
                Source::Generated { .. } => true,
                // The kept levels of a progressive texture belong to its hidden full chain.
                Source::ReducedData { .. } => false,
            };
            texture.state = match texture.state {
                State::Queued {
                    source: source @ Source::Region { .. },
                    ..
                } => {
                    self.releases.push(Release {
                        source,
                        after: self.recorded,
                        texture: Handle::NONE,
                    });
                    State::Empty
                }
                State::Queued { source, .. } => State::Queued { source, rows: 0 },
                State::Uploaded {
                    source,
                    released_in,
                } if held(source, released_in) => {
                    self.releases.retain(|release| release.source != source);
                    let generation = u32::from(self.handles.generations()[slot as usize]);
                    self.queue.push(Handle::new(slot, generation));
                    State::Queued { source, rows: 0 }
                }
                State::Uploaded { .. } | State::Empty => State::Empty,
            };
        }
        let (handles, textures) = (&self.handles, &self.textures);
        self.queue.retain(|&handle| {
            let index = handles.resolve(handle);
            index.is_ok_and(|index| textures[index as usize].state != State::Empty)
        });
        // The textures that upload again join the queue in slot order: a stable sort in place puts
        // them back in the queue's order of group, first map before full chain, priority and
        // arrival.
        for k in 1..self.queue.len() {
            let mut at = k;
            while at > 0 {
                let previous = self.order_of(self.queue[at - 1]);
                let current = self.order_of(self.queue[at]);
                if previous > current {
                    self.queue.swap(at - 1, at);
                    at -= 1;
                } else {
                    break;
                }
            }
        }
        self.count_waiting();
        self.layers_changed = true;
        self.reset_budget();
    }
}

/// The used layers below `layer` in a bit set of layers.
fn rank(used: &[u64; (MAX_LAYERS / 64) as usize], layer: u32) -> u32 {
    let word = (layer / 64) as usize;
    let below: u32 = used[..word].iter().map(|bits| bits.count_ones()).sum();
    below + (used[word] & ((1u64 << (layer % 64)) - 1)).count_ones()
}

/// The data slot and byte offset that a source of tightly packed texels reads, or `None` for a
/// source that is not data.
fn data_source(source: Source) -> Option<(u32, u64)> {
    match source {
        Source::Data { slot } => Some((slot, 0)),
        Source::ReducedData { slot, skip } => Some((slot, skip)),
        _ => None,
    }
}

fn out_of_memory(bytes: u64) -> TextureError {
    TextureError::Core(CoreError::OutOfMemory {
        bytes: u32::try_from(bytes).unwrap_or(u32::MAX),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_gpu::caps::Capabilities;
    use null3d_gpu::drawlist::{Command, decode, upload_flags};
    use null3d_gpu::mock::MockBackend;

    pub(super) const IDS: TextureIds = TextureIds {
        first_texture: 100,
        first_sampler: 1,
        first_group: 50,
    };

    pub(super) fn desc(width: u32, height: u32) -> TextureDesc {
        TextureDesc {
            width,
            height,
            depth: 1,
            format: format::RGBA8_UNORM_SRGB,
            mipmaps: true,
            levels: 1,
            sampling: Sampling::default(),
        }
    }

    pub(super) fn layer_bytes(width: u32, height: u32) -> u64 {
        let mips = format::full_chain(width, height);
        format::layer_bytes(format::RGBA8_UNORM_SRGB, width, height, mips)
    }

    /// The store with a mock backend that replays each frame's list twice, as a capture does, and
    /// the images that the thread that draws holds.
    pub(super) struct Harness {
        pub(super) store: TextureStore,
        gpu: MockBackend,
        list: DrawList,
        pub(super) frame: u32,
        /// Each image's size, in id order.
        pub(super) images: Vec<(u32, u32)>,
        arrived: u32,
    }

    impl Harness {
        pub(super) fn new() -> Self {
            Self::with_capabilities(Capabilities::empty())
        }

        /// A harness whose mock GPU offers `caps`, such as a compressed format's family.
        pub(super) fn with_capabilities(caps: Capabilities) -> Self {
            Self {
                store: TextureStore::new(IDS, 4096),
                gpu: MockBackend::with_capabilities(caps),
                list: DrawList::with_capacity(4096),
                frame: 0,
                images: Vec::new(),
                arrived: 0,
            }
        }

        pub(super) fn texture(&mut self, width: u32, height: u32) -> Handle {
            self.store.create(desc(width, height)).unwrap()
        }

        /// Makes arrays of a size that no test asks for, until `left` more fit the store.
        pub(super) fn fill_arrays(&mut self, left: u32) {
            let key = ArrayKey {
                width: 3,
                height: 5,
                ..self.store.arrays[0].key
            };
            let arrays = &mut self.store.arrays;
            arrays.resize_with((MAX_ARRAYS - left) as usize, || TextureArray::new(key));
        }

        /// Gives a texture an image of its size, which is on its way to the thread that draws.
        pub(super) fn image(&mut self, texture: Handle, width: u32, height: u32) -> u32 {
            let (image, _) = self.store.set_image(texture, width, height, 0).unwrap();
            assert_eq!(image as usize, self.images.len() + 1, "image ids count up");
            self.images.push((width, height));
            image
        }

        /// The thread that draws receives the images up to `count`.
        pub(super) fn arrive(&mut self, count: u32) {
            for id in self.arrived + 1..=count {
                let (width, height) = self.images[id as usize - 1];
                self.gpu.provide_image(id, width, height);
            }
            self.arrived = count;
        }

        /// Loses the GPU, after the page told the store which frame was drawn last.
        pub(super) fn lose_gpu(&mut self) {
            self.store.sync(self.arrived, self.frame);
            self.store.reset_gpu();
        }

        /// Records one frame and replays it twice, and returns its commands and whether it made
        /// bind groups again.
        pub(super) fn frame(&mut self) -> (Vec<(Op, Vec<u32>)>, bool) {
            // The thread that draws took the frame recorded before this one, if any.
            let taken = self.frame;
            self.frame = null3d_core::frames::next_frame(self.frame);
            self.list.clear();
            self.store.sync(self.arrived, taken);
            self.store.fit_memory();
            let groups = self.store.record(&mut self.list, self.frame).unwrap();
            self.list.push(Op::Submit, &[]).unwrap();
            for _ in 0..2 {
                self.gpu.replay(self.list.words()).unwrap();
            }
            let commands = decode(self.list.words())
                .map(Result::unwrap)
                .map(|Command { op, operands }| (op, operands.to_vec()))
                .collect();
            (commands, groups)
        }
    }

    /// Records and replays one load-only frame, and returns the texel bytes that it uploads.
    fn load(h: &mut Harness, apart: bool) -> u32 {
        let taken = h.frame;
        h.frame = null3d_core::frames::next_frame(h.frame);
        h.list.clear();
        h.store.sync(h.arrived, taken);
        h.store.record_loads(&mut h.list, h.frame, apart).unwrap();
        h.gpu.replay(h.list.words()).unwrap();
        h.store.stats().last_frame_bytes
    }

    #[test]
    fn load_only_frames_upload_within_the_budget_and_free_the_texels_as_they_go() {
        let mut h = Harness::new();
        h.store.set_budget(16 * 16 * 4);
        let textures: Vec<Handle> = (0..6)
            .map(|_| {
                let texture = h.store.create(data_desc(16, 16, 1)).unwrap();
                fill(&mut h.store, texture, 16, 16);
                texture
            })
            .collect();
        let group = h.store.group_id(textures[0]).unwrap();
        let bytes = u64::from(h.store.budget());
        for up in 1..=6 {
            assert_eq!(h.store.waiting_bytes(), (7 - up) * bytes);
            assert_eq!(load(&mut h, false), bytes as u32);
            // The texels of the last two uploads stay, as a list that reads them may still run.
            assert_eq!(data_held(&h.store), (8 - up).min(6) as usize);
        }
        assert_eq!(h.store.waiting_bytes(), 0);
        // The next full frame uploads nothing, and makes the group.
        let (commands, made) = h.frame();
        assert!(ops(&commands, Op::WriteTexture).is_empty());
        assert!(bound_texture(&commands, group).is_some() && made);
        assert!(!h.frame().1);
        for texture in textures {
            assert!(h.store.ready_layer(texture).is_some());
        }
    }

    #[test]
    fn a_frame_that_never_draws_leaves_textures_to_the_load_only_frames() {
        let mut h = Harness::new();
        let sent = h.store.create(data_desc(4, 4, 1)).unwrap();
        fill(&mut h.store, sent, 4, 4);
        for _ in 0..3 {
            load(&mut h, true);
        }
        assert_eq!(data_held(&h.store), 0, "the GPU alone holds the texels");
        // Frames that record while nothing draws take no texture work.
        let late = h.store.create(data_desc(4, 4, 1)).unwrap();
        fill(&mut h.store, late, 4, 4);
        for _ in 0..3 {
            assert!(ops(&h.frame().0, Op::WriteTexture).is_empty());
        }
        // The first frame that draws starts the other GPU objects again and uploads the rest.
        h.store.reset_gpu();
        assert!(h.store.ready_layer(sent).is_some());
        h.store.upload_all_next_frame();
        assert_eq!(ops(&h.frame().0, Op::WriteTexture).len(), 1);
        assert!(h.store.ready_layer(sent).is_some() && h.store.ready_layer(late).is_some());
        // From then on, frames do their own texture work, and a lost GPU takes the textures.
        h.store.reset_gpu();
        assert_eq!(h.store.ready_layer(sent), None);
    }

    #[test]
    fn load_only_frames_leave_a_group_that_binds_a_target_to_the_frame_that_draws() {
        let mut h = Harness::new();
        let pass = h.store.create_pass(3, 8, 8, format::RGBA16_FLOAT).unwrap();
        let group = h.store.group_id(pass).unwrap();
        // A frame that never draws planned the target, so no list that ran made it.
        h.store.set_pass_target(3, Some(900), true);
        for _ in 0..2 {
            let map = h.store.create(data_desc(4, 4, 1)).unwrap();
            fill(&mut h.store, map, 4, 4);
            load(&mut h, true);
        }
        h.store.reset_gpu();
        h.store.upload_all_next_frame();
        let white = bound_texture(&h.frame().0, group);
        assert!(white.is_some_and(|id| id != 900));
    }

    #[test]
    fn a_load_only_frame_that_failed_makes_the_next_reset_start_every_texture_again() {
        let mut h = Harness::new();
        let map = h.store.create(data_desc(4, 4, 1)).unwrap();
        fill(&mut h.store, map, 4, 4);
        let mut full = DrawList::with_limit(1, 1);
        assert!(h.store.record_loads(&mut full, 1, true).is_err());
        h.store.reset_gpu();
        h.store.upload_all_next_frame();
        let commands = h.frame().0;
        assert!(!ops(&commands, Op::CreateTexture).is_empty());
    }

    /// The texture that a group binds in its first slot, by the group's GPU id.
    fn bound_texture(commands: &[(Op, Vec<u32>)], group: u32) -> Option<u32> {
        ops(commands, Op::CreateBindGroup)
            .into_iter()
            .find(|o| o[0] == group)
            .map(|o| o[5])
    }

    #[test]
    fn a_pass_texture_binds_the_white_texel_until_the_graph_gives_its_target() {
        let mut h = Harness::new();
        let texture = h.store.create_pass(3, 8, 8, format::RGBA16_FLOAT).unwrap();
        let group = h.store.group_id(texture).unwrap();
        assert_eq!(h.store.group_pass_views(group), 1 << 3);
        assert_eq!(h.store.shown_views(), 1 << 3);
        let (commands, _) = h.frame();
        let white = bound_texture(&commands, group).expect("the group is made at once");
        assert_eq!(
            h.store.ready_layer(texture),
            None,
            "it samples as no texture"
        );
        assert_eq!(
            ops(&commands, Op::CreateTexture).len(),
            1,
            "the store makes only the white texel's array, never the target"
        );

        // The graph makes the target: the group binds it, and the texture draws.
        let target = 900;
        let mut graph = DrawList::with_capacity(64);
        let usage = texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING;
        let shape = [8, 8, 1, format::RGBA16_FLOAT, usage, 1, 1, view::D2_ARRAY];
        graph
            .push(Op::CreateTexture, &[&[target][..], &shape].concat())
            .unwrap();
        h.gpu.replay(graph.words()).unwrap();
        h.store.set_pass_target(3, Some(target), false);
        assert!(h.store.take_layers_changed());
        assert_eq!(h.store.ready_layer(texture), Some(0));
        let (commands, made) = h.frame();
        assert!(made);
        assert_eq!(bound_texture(&commands, group), Some(target));
        // The same target makes nothing again, but a target that the graph made again does.
        h.store.set_pass_target(3, Some(target), false);
        let (commands, made) = h.frame();
        assert!(!made && bound_texture(&commands, group).is_none());
        h.store.set_pass_target(3, Some(target), true);
        let (commands, _) = h.frame();
        assert_eq!(bound_texture(&commands, group), Some(target));
        // Other views' targets leave it alone.
        h.store.set_pass_target(4, None, true);
        assert_eq!(h.store.ready_layer(texture), Some(0));

        // Without its target, it binds the white texel again.
        h.store.set_pass_target(3, None, false);
        assert_eq!(h.store.ready_layer(texture), None);
        let (commands, _) = h.frame();
        assert_eq!(bound_texture(&commands, group), Some(white));

        // Destroyed, it shows no view, and the store destroys no texture of the graph's.
        h.store.destroy(texture, h.frame).unwrap();
        assert_eq!(h.store.shown_views(), 0);
        let (commands, _) = h.frame();
        assert!(ops(&commands, Op::DestroyTexture).is_empty());
        // The white texel's array alone counts: its first four layers of one texel.
        assert_eq!(h.store.memory_bytes(), 4 * 4);
    }

    #[test]
    fn images_and_data_are_released_across_the_wrap_of_the_frame_count() {
        let mut h = Harness::new();
        h.frame = u32::MAX - 3;
        let texture = h.texture(4, 4);
        h.image(texture, 4, 4);
        h.arrive(1);
        let data = h.texture(4, 4);
        let (_, _) = h.store.set_data(data, 4, 4).unwrap();
        let mut released = Vec::new();
        for _ in 0..6 {
            let (commands, _) = h.frame();
            released.extend(ops(&commands, Op::ReleaseImage));
        }
        assert_eq!(
            h.frame, 4,
            "the frames went round past the last of the count"
        );
        assert_eq!(released, [vec![1]]);
        assert_eq!(h.store.ready_layer(texture), Some(0));
        // The data's texels are freed once a frame after the list that read them was taken.
        assert!(h.store.data.iter().all(Vec::is_empty));
    }

    #[test]
    fn after_a_gpu_reset_an_image_whose_release_never_ran_uploads_again_across_the_wrap() {
        use null3d_core::frames::{FIRST_FRAME, previous_frame};
        let mut h = Harness::new();
        let last = previous_frame(FIRST_FRAME);
        h.frame = previous_frame(last);
        let texture = h.texture(8, 8);
        h.image(texture, 8, 8);
        h.arrive(1);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::UploadImage).len(), 1);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::ReleaseImage), [vec![1]]);
        assert_eq!(h.frame, FIRST_FRAME);
        // The thread that draws took the last frame of the count, but not the first, whose list
        // releases the image, so the thread still holds it.
        h.store.sync(1, last);
        h.store.reset_gpu();
        h.gpu = MockBackend::default();
        h.gpu.provide_image(1, 8, 8);
        let (commands, _) = h.frame();
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(uploads.len(), 1, "the image uploads again");
        assert_eq!(uploads[0][7], 1);
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    #[test]
    fn image_ids_go_round_and_wait_for_their_image_across_the_wrap() {
        let mut h = Harness::new();
        h.store.last_image = u32::MAX - 2;
        let (early, late) = (h.texture(8, 8), h.texture(8, 8));
        let (before, _) = h.store.set_image(early, 8, 8, 0).unwrap();
        let (after, _) = h.store.set_image(late, 8, 8, 0).unwrap();
        assert_eq!((before, after), (u32::MAX - 1, 1), "ids skip the two marks");
        assert_eq!(h.store.images_sent(), 1);
        h.gpu.provide_image(before, 8, 8);
        h.arrived = before;
        let (commands, _) = h.frame();
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(uploads.len(), 1, "image 1 has not arrived");
        assert_eq!(uploads[0][7], before);
        h.gpu.provide_image(after, 8, 8);
        h.arrived = after;
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::UploadImage)[0][7], after);
        assert_eq!(ops(&commands, Op::ReleaseImage), [vec![before]]);
        assert_eq!(h.store.ready_layer(late), Some(1));
    }

    #[test]
    fn a_cube_takes_six_ids_in_a_row_that_never_pass_the_end_of_the_circle() {
        let mut h = Harness::new();
        let cube = h.store.create_cube(8, 1, format::RGBA8_UNORM_SRGB).unwrap();
        h.store.last_image = u32::MAX - 4;
        assert_eq!(h.store.set_cube_images(cube, 0).unwrap(), FIRST_FRAME);
        assert_eq!(h.store.images_sent(), FIRST_FRAME + 5);
        h.store.last_image = 41;
        assert_eq!(h.store.set_cube_images(cube, 0).unwrap(), 42);
        assert_eq!(h.store.images_sent(), 47);
    }

    pub(super) fn ops(commands: &[(Op, Vec<u32>)], op: Op) -> Vec<Vec<u32>> {
        commands
            .iter()
            .filter(|(o, _)| *o == op)
            .map(|(_, operands)| operands.clone())
            .collect()
    }

    #[test]
    fn textures_of_one_size_and_format_share_an_array_and_a_group_per_sampler() {
        let mut store = TextureStore::new(IDS, 4096);
        let a = store.create(desc(64, 32)).unwrap();
        let b = store.create(desc(64, 32)).unwrap();
        let linear = store
            .create(TextureDesc {
                format: format::RGBA8_UNORM,
                ..desc(64, 32)
            })
            .unwrap();
        let repeat = store
            .create(TextureDesc {
                sampling: Sampling {
                    wrap: [address::REPEAT; 2],
                    ..Sampling::default()
                },
                ..desc(64, 32)
            })
            .unwrap();
        let flat = store
            .create(TextureDesc {
                mipmaps: false,
                ..desc(64, 32)
            })
            .unwrap();
        let slot = |t: Handle| *store.slot(t).unwrap();
        assert_eq!((slot(a).array, slot(a).layer), (0, 0));
        assert_eq!((slot(b).array, slot(b).layer), (0, 1));
        assert_eq!((slot(repeat).array, slot(repeat).layer), (0, 2));
        assert_eq!(
            slot(linear).array,
            1,
            "a data format has an array of its own"
        );
        assert_eq!(slot(flat).array, 2, "so does a texture without mip levels");
        assert_eq!(store.group_id(a), Some(IDS.first_group));
        assert_eq!(store.group_id(a), store.group_id(b));
        assert_ne!(store.group_id(a), store.group_id(repeat));
        assert_ne!(store.group_id(a), store.group_id(linear));
    }

    #[test]
    fn maps_of_one_array_and_sampler_share_a_unit_and_late_maps_lose_theirs() {
        let mut store = TextureStore::new(IDS, 4096);
        let color = store.create(desc(64, 64)).unwrap();
        let emissive = store.create(desc(64, 64)).unwrap();
        let data = |store: &mut TextureStore, size: u32| {
            store
                .create(TextureDesc {
                    format: format::RGBA8_UNORM,
                    ..desc(size, size)
                })
                .unwrap()
        };
        let normal = data(&mut store, 64);
        let metal_rough = data(&mut store, 64);
        let occlusion = data(&mut store, 32);
        let mut maps = [Handle::NONE; MAP_SET_SLOTS];
        maps[MapSlot::BaseColor as usize] = color;
        maps[MapSlot::Emissive as usize] = emissive;
        maps[MapSlot::Normal as usize] = normal;
        maps[MapSlot::MetalRough as usize] = metal_rough;
        maps[MapSlot::Occlusion as usize] = occlusion;
        let (group, units) = store
            .shared_map_group(&maps, Handle::NONE, false, 6)
            .unwrap();
        let unit = |slot: MapSlot| units[slot as usize];
        // The sRGB maps share unit 0, the two linear maps of one size unit 1, and the smaller map
        // takes a unit of its own.
        assert_eq!(unit(MapSlot::BaseColor), Some(0));
        assert_eq!(unit(MapSlot::Emissive), Some(0));
        assert_eq!(unit(MapSlot::Normal), Some(1));
        assert_eq!(unit(MapSlot::MetalRough), Some(1));
        assert_eq!(unit(MapSlot::Occlusion), Some(2));
        assert_eq!(
            unit(MapSlot::Light),
            None,
            "a slot without a map has no unit"
        );
        let again = store
            .shared_map_group(&maps, Handle::NONE, false, 6)
            .unwrap();
        assert_eq!(again, (group, units), "the same maps share the group");
        // With two units, the maps that come last in the sharing order lose theirs.
        let (fewer, units) = store
            .shared_map_group(&maps, Handle::NONE, false, 2)
            .unwrap();
        assert_ne!(fewer, group);
        assert_eq!(units[MapSlot::BaseColor as usize], Some(0));
        assert_eq!(units[MapSlot::MetalRough as usize], Some(1));
        assert_eq!(units[MapSlot::Occlusion as usize], None);
        assert_eq!(units[MapSlot::Emissive as usize], Some(0));
    }

    #[test]
    fn a_store_with_no_room_for_an_array_refuses_and_keeps_its_textures() {
        let mut h = Harness::new();
        let kept = h.texture(64, 64);
        let held = h.store.create(level_desc(16, 16, 5)).unwrap();
        fill(&mut h.store, held, 16, 16);
        h.fill_arrays(1);
        let refused = Err(TextureError::ArraysFull);
        assert_eq!(
            h.store.set_progressive(held, 1),
            refused,
            "a texture that holds levels back needs two arrays"
        );
        h.texture(32, 32);
        assert_eq!(h.store.arrays.len() as u32, MAX_ARRAYS);
        assert_eq!(h.store.create(desc(8, 8)), Err(TextureError::ArraysFull));
        let slot = |store: &TextureStore| {
            let slot = store.slot(kept).unwrap();
            (slot.array, slot.layer, slot.full)
        };
        let before = slot(&h.store);
        assert!(matches!(
            h.store.set_image(kept, 128, 128, 0),
            Err(TextureError::ArraysFull)
        ));
        assert_eq!(slot(&h.store), before, "a refused size changes nothing");
        assert_eq!(h.store.arrays.len() as u32, MAX_ARRAYS);
        // Texels of its own size still fit the texture.
        h.store.set_image(kept, 64, 64, 0).unwrap();
        assert_eq!(h.store.held_back_levels(held), Ok(0));
    }

    #[test]
    fn a_texture_the_store_cannot_hold_is_refused() {
        let mut store = TextureStore::new(IDS, 2048);
        assert_eq!(
            store.create(desc(4096, 16)),
            Err(TextureError::TooLarge { limit: 2048 })
        );
        assert_eq!(store.create(desc(0, 16)), Err(TextureError::Unsupported));
        let float = TextureDesc {
            format: format::RGBA32_FLOAT,
            ..desc(16, 16)
        };
        assert_eq!(store.create(float), Err(TextureError::Unsupported));
        let half_float = TextureDesc {
            format: format::RGBA16_FLOAT,
            ..desc(16, 16)
        };
        assert_eq!(
            store.create(half_float),
            Err(TextureError::Unsupported),
            "half floats make no mip levels"
        );
        for depth in [0, MAX_LAYERS + 1] {
            let layers = TextureDesc {
                depth,
                ..desc(16, 16)
            };
            assert_eq!(store.create(layers), Err(TextureError::Unsupported));
        }
        let texture = store.create(desc(16, 16)).unwrap();
        assert_eq!(
            store.set_image(texture, 4096, 8, 0),
            Err(TextureError::TooLarge { limit: 2048 }),
            "an image past the limit"
        );
        let data = store
            .create(TextureDesc {
                mipmaps: false,
                ..half_float
            })
            .unwrap();
        assert_eq!(
            store.set_image(data, 16, 16, 0),
            Err(TextureError::Unsupported),
            "images fill 8-bit textures"
        );
        store.destroy(texture, 3).unwrap();
        assert!(matches!(
            store.set_image(texture, 16, 16, 0),
            Err(TextureError::Core(CoreError::StaleHandle { .. }))
        ));
    }

    #[test]
    fn uploads_wait_for_their_images_then_go_up_in_bands_within_the_budget() {
        let mut h = Harness::new();
        // Rows of 64 texels take 256 bytes, so a budget of 1,000 bytes takes 3 rows a frame.
        assert_eq!(h.store.budget(), DEFAULT_UPLOAD_BUDGET);
        h.store.set_budget(1000);
        assert_eq!(h.store.budget(), 1000);
        let first = h.texture(64, 16);
        let second = h.texture(64, 16);
        h.image(first, 64, 16);
        h.image(second, 64, 16);
        let (commands, groups) = h.frame();
        assert!(groups, "the first frame makes the array's bind group");
        assert!(
            ops(&commands, Op::UploadImage).is_empty(),
            "no image arrived"
        );
        assert_eq!(h.store.ready_layer(first), None);
        assert_eq!(h.store.stats().waiting, 2);

        h.arrive(1);
        let mut bands = Vec::new();
        for _ in 0..6 {
            let (commands, _) = h.frame();
            let uploads = ops(&commands, Op::UploadImage);
            let bytes: u32 = uploads.iter().map(|u| u[5] * u[6] * 4).sum();
            assert!(bytes <= 1000, "a frame uploads {bytes} bytes");
            assert_eq!(h.store.stats().last_frame_bytes, bytes);
            assert!(ops(&commands, Op::ReleaseImage).is_empty());
            bands.extend(uploads.iter().map(|u| (u[7], u[3], u[6], u[8], u[10])));
        }
        // Image 1 goes up in bands of 3 rows, and image 2 has not arrived.
        let expected: Vec<(u32, u32, u32, u32, u32)> = (0..6)
            .map(|k| (1, k * 3, if k == 5 { 1 } else { 3 }, 0, k * 3))
            .collect();
        assert_eq!(bands, expected);
        assert_eq!(h.store.ready_layer(first), Some(0));
        assert_eq!(h.store.ready_layer(second), None);
        assert!(h.store.take_layers_changed());
        assert!(!h.store.take_layers_changed());
        assert_eq!(h.store.stats().largest_frame_bytes, 768);
        assert_eq!(h.store.stats().waiting, 1);
        // The next frame's list releases the image, after every list that uploads it.
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::ReleaseImage), [vec![1]]);
    }

    #[test]
    fn a_later_residency_group_uploads_after_the_first_view_and_counts_its_own_waiting() {
        let mut h = Harness::new();
        // Rows of 64 texels take 256 bytes: one texture of 16 rows a frame.
        h.store.set_budget(64 * 4 * 16);
        let first = h.texture(64, 16);
        let later = h.texture(64, 16);
        h.store.set_residency(later, 1).unwrap();
        let last = h.texture(64, 16);
        let images: Vec<u32> = [first, later, last]
            .into_iter()
            .map(|texture| h.image(texture, 64, 16))
            .collect();
        assert_eq!((h.store.waiting_in(0), h.store.waiting_in(1)), (2, 1));
        assert_eq!(h.store.waiting_groups(), 0b11);
        h.arrive(3);
        let mut order = Vec::new();
        for _ in 0..3 {
            let (commands, _) = h.frame();
            order.extend(ops(&commands, Op::UploadImage).iter().map(|u| u[7]));
            order.dedup();
            if order.len() == 2 {
                assert_eq!(
                    (h.store.waiting_in(0), h.store.waiting_in(1)),
                    (0, 1),
                    "the first view is up while the later group waits"
                );
                assert_eq!(h.store.waiting_groups(), 0b10);
            }
        }
        assert_eq!(
            order,
            [images[0], images[2], images[1]],
            "the first view's textures go first, then the later group's"
        );
        assert_eq!(h.store.waiting_groups(), 0);
        assert_eq!(h.store.stats().waiting, 0);
    }

    #[test]
    fn a_texture_that_changes_group_moves_in_the_queue_and_a_destroy_frees_its_count() {
        let mut h = Harness::new();
        let textures: Vec<Handle> = (0..3).map(|_| h.texture(8, 8)).collect();
        for &texture in &textures {
            h.image(texture, 8, 8);
        }
        assert_eq!(h.store.waiting_in(0), 3);
        h.store.set_residency(textures[0], 2).unwrap();
        assert_eq!(h.store.queue, [textures[1], textures[2], textures[0]]);
        assert_eq!((h.store.waiting_in(0), h.store.waiting_in(2)), (2, 1));
        h.store.set_residency(textures[0], 0).unwrap();
        assert_eq!(
            h.store.queue,
            [textures[1], textures[2], textures[0]],
            "a texture that joins an earlier group goes after the group's own"
        );
        assert_eq!(h.store.waiting_groups(), 0b1);
        h.store.set_residency(textures[1], 5).unwrap();
        h.store.destroy(textures[1], 1).unwrap();
        assert_eq!((h.store.waiting_in(0), h.store.waiting_in(5)), (2, 0));
        assert_eq!(
            h.store.set_residency(textures[2], RESIDENCY_GROUPS),
            Err(TextureError::Unsupported)
        );
        assert!(matches!(
            h.store.set_residency(textures[1], 1),
            Err(TextureError::Core(CoreError::StaleHandle { .. }))
        ));
    }

    #[test]
    fn a_region_uploads_only_its_rows_within_the_budget_and_keeps_the_rest() {
        let mut h = Harness::new();
        let texture = h.texture(8, 8);
        let (words, _) = h.store.set_data(texture, 8, 8).unwrap();
        words.fill(0x11223344);
        h.frame();
        h.store.take_layers_changed();
        assert_eq!(h.store.ready_layer(texture), Some(0));
        // Rows of 4 texels take 16 bytes, so a budget of 40 bytes takes 2 rows a frame.
        h.store.set_budget(40);
        let region = h
            .store
            .set_region(texture, 2, 3, 4, 4)
            .unwrap()
            .expect("the texture holds its texels");
        region.fill(0x55667788);
        assert!(h.store.pending(texture).unwrap());
        let mut bands = Vec::new();
        for frame in 0..2 {
            let (commands, _) = h.frame();
            let uploads = ops(&commands, Op::WriteTexture);
            let bytes: u32 = uploads.iter().map(|u| u[9]).sum();
            assert!(bytes <= 40, "a frame uploads {bytes} bytes");
            bands.extend(uploads.iter().map(|u| (u[1], u[2], u[3], u[5], u[6], u[7])));
            // The whole map makes its mip levels again once the rectangle is up.
            assert_eq!(
                ops(&commands, Op::GenerateMipmaps).len(),
                usize::from(frame == 1)
            );
        }
        // Two rows at a time, at the rectangle's place in level 0 of the texture's layer.
        assert_eq!(bands, [(0, 2, 3, 4, 2, 1), (0, 2, 5, 4, 2, 1)]);
        assert!(!h.store.pending(texture).unwrap());
        assert_eq!(h.store.ready_layer(texture), Some(0));
        // The whole map makes its mip levels again once the rectangle is up.
        assert!(h.store.take_layers_changed());
    }

    #[test]
    fn a_region_waits_until_the_texture_holds_all_its_texels() {
        let mut h = Harness::new();
        let texture = h.texture(8, 8);
        assert_eq!(h.store.set_region(texture, 0, 0, 4, 4).unwrap(), None);
        let (words, _) = h.store.set_data(texture, 8, 8).unwrap();
        words.fill(0);
        assert_eq!(h.store.set_region(texture, 0, 0, 4, 4).unwrap(), None);
        h.frame();
        assert!(h.store.set_region(texture, 0, 0, 4, 4).unwrap().is_some());
        // The texture keeps every texel while its rectangle waits, so its group stays resident.
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (0, 0));
        assert_eq!(h.store.waiting_groups() | h.store.waiting_full_groups(), 0);
        // A rectangle waits for the one before it, and a frame uploads that one.
        assert!(h.store.set_region(texture, 4, 4, 2, 2).unwrap().is_none());
        h.frame();
        // A rectangle outside the texture, or an empty one, is refused.
        assert_eq!(
            h.store.set_region(texture, 6, 0, 4, 4),
            Err(TextureError::Unsupported)
        );
        assert_eq!(
            h.store.set_region(texture, 0, 0, 0, 4),
            Err(TextureError::Unsupported)
        );
        // A rectangle never changes the size, so it never moves the texture.
        assert!(h.store.set_region(texture, 6, 6, 2, 2).unwrap().is_some());
        // The map keeps drawing its old texels until the frame that records the rectangle.
        assert_eq!(h.store.ready_layer(texture), Some(0));
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::WriteTexture).len(), 1);
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    /// A texture of 16 x 16 texels on the GPU whose rectangle of the same size goes up at 4 rows a
    /// frame, 4 frames in all.
    fn region_in_bands(h: &mut Harness) -> Handle {
        let texture = h.texture(16, 16);
        h.store.set_data(texture, 16, 16).unwrap().0.fill(0);
        h.frame();
        h.store.set_budget(16 * 4 * 4);
        let words = h.store.set_region(texture, 0, 0, 16, 16).unwrap().unwrap();
        words.fill(1);
        texture
    }

    #[test]
    fn a_texture_keeps_its_layer_while_a_region_uploads_over_several_frames() {
        let mut h = Harness::new();
        let texture = region_in_bands(&mut h);
        for frame in 0..4 {
            assert!(h.store.pending(texture).unwrap(), "frame {frame}");
            assert_eq!(h.store.ready_layer(texture), Some(0), "frame {frame}");
            // A copy is made once, so it waits for the last row.
            assert_eq!(h.store.copy_source(texture), None, "frame {frame}");
            let (commands, _) = h.frame();
            let rows = ops(&commands, Op::WriteTexture);
            assert_eq!(rows.len(), 1, "frame {frame}");
            assert_eq!((rows[0][3], rows[0][6]), (frame * 4, 4), "frame {frame}");
        }
        assert!(!h.store.pending(texture).unwrap());
        assert_eq!(h.store.ready_layer(texture), Some(0));
        assert!(h.store.copy_source(texture).is_some());
    }

    #[test]
    fn a_texture_that_moves_while_a_region_uploads_takes_its_texels_along() {
        let mut h = Harness::new();
        let texture = region_in_bands(&mut h);
        let beside = h.texture(16, 16);
        h.store.set_data(beside, 16, 16).unwrap().0.fill(2);
        h.frame();
        let from = h.store.slot(texture).unwrap().array;
        assert!(h.store.read_as_array(texture).unwrap());
        let to = h.store.slot(texture).unwrap().array;
        assert_ne!(from, to);
        assert_eq!(h.store.ready_layer(texture), Some(0));
        let (commands, _) = h.frame();
        // The rows that went up before the move come along, and the next rows follow them.
        let copies = ops(&commands, Op::CopyTextureToTexture);
        assert!(!copies.is_empty(), "the texels move with a copy");
        let id = h.store.array_id(to);
        let rows = ops(&commands, Op::WriteTexture);
        assert_eq!((rows[0][0], rows[0][3]), (id, 4), "the second band");
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    #[test]
    fn a_region_that_waits_as_its_texture_moves_leaves_the_copy_in_place() {
        let mut h = Harness::new();
        let texture = h.texture(16, 16);
        h.store.set_data(texture, 16, 16).unwrap().0.fill(0);
        h.frame();
        assert!(h.store.read_as_array(texture).unwrap());
        let region = h.store.set_region(texture, 0, 0, 4, 4).unwrap();
        region.unwrap().fill(1);
        assert_eq!(h.store.ready_layer(texture), Some(0));
        let (commands, _) = h.frame();
        assert!(!ops(&commands, Op::CopyTextureToTexture).is_empty());
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    #[test]
    fn a_texture_that_moves_as_new_texels_wait_leaves_its_old_ones_behind() {
        let mut h = Harness::new();
        let texture = h.texture(16, 16);
        h.store.set_data(texture, 16, 16).unwrap().0.fill(0);
        h.frame();
        h.store.set_data(texture, 16, 16).unwrap().0.fill(1);
        assert_eq!(h.store.waiting_in(0), 0, "it holds the old texels");
        assert!(h.store.read_as_array(texture).unwrap());
        // Another group counts the textures that wait again.
        h.store.set_residency(texture, 1).unwrap();
        assert_eq!(h.store.waiting_in(1), 1, "its new place holds none");
        let (commands, _) = h.frame();
        assert!(ops(&commands, Op::CopyTextureToTexture).is_empty());
        assert_eq!(h.store.waiting_in(1), 0);
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    #[test]
    fn a_region_does_not_fill_a_texture_whose_texels_the_gpu_lost() {
        for frames in [0, 1, 4] {
            let mut h = Harness::new();
            let texture = region_in_bands(&mut h);
            for _ in 0..frames {
                h.frame();
            }
            h.lose_gpu();
            assert_eq!(h.store.ready_layer(texture), None, "{frames} frames");
            assert!(h.store.empty(texture).unwrap(), "{frames} frames");
            let (commands, _) = h.frame();
            assert!(ops(&commands, Op::WriteTexture).is_empty(), "{frames}");
            for _ in 0..3 {
                h.frame();
            }
            assert_eq!(data_held(&h.store), 0, "{frames} frames: the data goes");
            // The page's texels fill it again.
            h.store.set_data(texture, 16, 16).unwrap().0.fill(3);
            for _ in 0..8 {
                h.frame();
            }
            assert_eq!(h.store.ready_layer(texture), Some(0), "{frames} frames");
        }
    }

    #[test]
    fn new_texels_for_a_texture_on_the_gpu_leave_its_group_resident() {
        let mut h = Harness::new();
        let texture = h.texture(4, 4);
        h.store.set_data(texture, 4, 4).unwrap().0.fill(0);
        // The first texels hold the group until a frame uploads them.
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (1, 1));
        h.frame();
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (0, 0));
        // A page that gives the texture new texels in every frame, before the frame uploads them,
        // never sees its group wait again.
        for _ in 0..3 {
            h.store.set_data(texture, 4, 4).unwrap().0.fill(0);
            assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (0, 0));
            assert_eq!(h.store.waiting_groups() | h.store.waiting_full_groups(), 0);
            h.frame();
        }
        // Texels of another size go to another place, which holds none yet, so the group waits.
        h.store.set_data(texture, 8, 8).unwrap().0.fill(0);
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (1, 1));
        h.frame();
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (0, 0));
        // A new GPU device holds none of the old device's texels, so the group waits again.
        h.store.set_data(texture, 8, 8).unwrap().0.fill(0);
        h.store.reset_gpu();
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (1, 1));
    }

    #[test]
    fn a_video_frame_for_a_texture_on_the_gpu_leaves_its_group_resident() {
        let mut h = Harness::new();
        let texture = h.texture(8, 8);
        h.image(texture, 8, 8);
        // The first picture holds the group until it arrives and a frame uploads it.
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (1, 1));
        h.arrive(1);
        h.frame();
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (0, 0));
        // Each later picture of the same size replaces a whole picture that the GPU holds, so the
        // group stays resident while the picture travels to the thread that draws and uploads.
        for count in 2..5 {
            h.image(texture, 8, 8);
            assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (0, 0));
            h.frame();
            assert_eq!(h.store.waiting_groups() | h.store.waiting_full_groups(), 0);
            h.arrive(count);
            h.frame();
        }
        // A picture of another size goes to another place, which holds none yet.
        h.image(texture, 16, 16);
        assert_eq!((h.store.waiting_in(0), h.store.waiting_full_in(0)), (1, 1));
    }

    #[test]
    fn a_finished_upload_makes_its_mip_levels_after_the_frame_uploads() {
        let mut h = Harness::new();
        let first = h.texture(32, 32);
        let second = h.texture(32, 32);
        h.image(first, 32, 32);
        h.image(second, 32, 32);
        h.arrive(2);
        let (commands, _) = h.frame();
        let order: Vec<Op> = commands
            .iter()
            .map(|(op, _)| *op)
            .filter(|op| matches!(op, Op::UploadImage | Op::GenerateMipmaps))
            .collect();
        assert_eq!(
            order,
            [
                Op::UploadImage,
                Op::UploadImage,
                Op::GenerateMipmaps,
                Op::GenerateMipmaps
            ]
        );
        let array = IDS.first_texture;
        assert_eq!(
            ops(&commands, Op::GenerateMipmaps),
            [vec![array, 0], vec![array, 1]]
        );
        // A texture without mip levels makes none.
        let flat = h
            .store
            .create(TextureDesc {
                mipmaps: false,
                ..desc(8, 8)
            })
            .unwrap();
        h.image(flat, 8, 8);
        h.arrive(3);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::UploadImage).len(), 1);
        assert!(ops(&commands, Op::GenerateMipmaps).is_empty());
    }

    #[test]
    fn a_frame_uploads_a_row_at_least_and_a_held_frame_uploads_everything() {
        let mut h = Harness::new();
        h.store.set_budget(16);
        let texture = h.texture(64, 4);
        h.image(texture, 64, 4);
        h.arrive(1);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::UploadImage)[0][6], 1, "one row a frame");
        h.store.upload_all_next_frame();
        let (commands, _) = h.frame();
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(uploads.len(), 1);
        assert_eq!(
            (uploads[0][3], uploads[0][6]),
            (1, 3),
            "the other rows at once"
        );
        // The frame after keeps the budget again.
        let other = h.texture(64, 4);
        h.image(other, 64, 4);
        h.arrive(2);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::UploadImage)[0][6], 1);
    }

    #[test]
    fn an_array_grows_by_copying_every_mip_level_into_a_texture_twice_its_size() {
        let mut h = Harness::new();
        for k in 0..FIRST_LAYERS {
            let texture = h.texture(16, 8);
            h.image(texture, 16, 8);
            h.arrive(k + 1);
        }
        let (commands, _) = h.frame();
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!(created.len(), 1);
        assert_eq!((created[0][0], created[0][3], created[0][7]), (100, 4, 5));
        assert_eq!(h.store.memory_bytes(), 4 * layer_bytes(16, 8));

        let fifth = h.texture(16, 8);
        h.image(fifth, 16, 8);
        h.arrive(5);
        let (commands, groups) = h.frame();
        assert!(groups, "the group binds the new texture");
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!((created[0][0], created[0][3]), (101, 8));
        let copies = ops(&commands, Op::CopyTextureToTexture);
        assert_eq!(copies.len(), 5, "one copy per mip level");
        assert_eq!(copies[0], [100, 0, 0, 0, 0, 101, 0, 0, 0, 0, 16, 8, 4]);
        assert_eq!(copies[4], [100, 4, 0, 0, 0, 101, 4, 0, 0, 0, 1, 1, 4]);
        assert!(
            ops(&commands, Op::DestroyTexture).is_empty(),
            "the copies' source stays"
        );
        // A submit comes between the copies and the upload, so the copies land first.
        let at = |op: Op| commands.iter().position(|(o, _)| *o == op).unwrap();
        assert!(at(Op::CopyTextureToTexture) < at(Op::Submit));
        assert!(at(Op::Submit) < at(Op::UploadImage));
        assert_eq!(ops(&commands, Op::UploadImage)[0][0], 101);
        assert_eq!(ops(&commands, Op::CreateBindGroup)[0][5], 101);
        assert_eq!(h.store.ready_layer(fifth), Some(4));
        assert_eq!(
            h.store.memory_bytes(),
            (8 + 4) * layer_bytes(16, 8),
            "the old texture counts until it is destroyed"
        );
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::DestroyTexture), [vec![100]]);
        assert_eq!(h.store.memory_bytes(), 8 * layer_bytes(16, 8));
        // Growing again takes the first id back.
        for _ in 0..4 {
            let texture = h.texture(16, 8);
            h.image(texture, 16, 8);
        }
        h.arrive(9);
        let (commands, _) = h.frame();
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!((created[0][0], created[0][3]), (100, 16));
        assert_eq!(ops(&commands, Op::CopyTextureToTexture)[0][12], 8);
    }

    #[test]
    fn a_large_texture_starts_an_array_of_one_layer_and_arrays_stop_at_their_byte_cap() {
        let mut h = Harness::new();
        let first = h.texture(1024, 1024);
        h.image(first, 1024, 1024);
        h.arrive(1);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::CreateTexture)[0][3], 1, "no free layer");
        assert_eq!(h.store.memory_bytes(), layer_bytes(1024, 1024));
        // 24 layers of 5,592,404 bytes fit under the cap of 128 MiB.
        let textures: Vec<Handle> = (0..24).map(|_| h.texture(1024, 1024)).collect();
        let slot = |h: &Harness, t: Handle| *h.store.slot(t).unwrap();
        assert_eq!(slot(&h, textures[22]).array, slot(&h, first).array);
        assert_eq!(
            (slot(&h, textures[23]).array, slot(&h, textures[23]).layer),
            (1, 0)
        );
    }

    #[test]
    fn an_array_shrinks_once_under_a_quarter_of_its_layers_stay_and_packs_its_textures_low() {
        let mut h = Harness::new();
        let textures: Vec<Handle> = (0..16)
            .map(|k| {
                let texture = h.texture(16, 8);
                h.image(texture, 16, 8);
                h.arrive(k + 1);
                texture
            })
            .collect();
        h.frame();
        assert_eq!(h.store.memory_bytes(), 16 * layer_bytes(16, 8));
        // Four of sixteen layers stay: no shrink yet.
        for (k, &texture) in textures.iter().enumerate() {
            if ![3, 9, 14, 15].contains(&k) {
                h.store.destroy(texture, h.frame).unwrap();
            }
        }
        let (commands, _) = h.frame();
        assert!(ops(&commands, Op::CreateTexture).is_empty());
        h.store.destroy(textures[14], h.frame).unwrap();
        let (commands, groups) = h.frame();
        assert!(groups, "the group binds the smaller texture");
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!((created[0][0], created[0][3]), (101, 4));
        let copies = ops(&commands, Op::CopyTextureToTexture);
        let runs: Vec<(u32, u32, u32)> = copies
            .iter()
            .filter(|c| c[1] == 0)
            .map(|c| (c[4], c[9], c[12]))
            .collect();
        assert_eq!(
            runs,
            [(3, 0, 1), (9, 1, 1), (15, 2, 1)],
            "each run of layers, low"
        );
        let layer = |t: Handle| h.store.ready_layer(t).unwrap();
        assert_eq!(
            [layer(textures[3]), layer(textures[9]), layer(textures[15])],
            [0, 1, 2]
        );
        assert!(h.store.take_layers_changed());
        assert_eq!(
            h.store.memory_bytes(),
            (4 + 16) * layer_bytes(16, 8),
            "the old texture counts until the next list destroys it"
        );
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::DestroyTexture), [vec![100]]);
        assert_eq!(h.store.memory_bytes(), 4 * layer_bytes(16, 8));
    }

    #[test]
    fn used_bytes_count_the_layers_that_hold_textures_by_kind_and_leave_out_free_layers() {
        // The sums by hand, at four bytes a texel. The 16 x 8 map's full chain holds 16 x 8, 8 x 4,
        // 4 x 2, 2 x 1 and 1 x 1 texels: 171 texels. The cube holds six faces of 8 x 8 texels, the
        // volume 4 x 4 x 4 texels, and the white texel one.
        const MAP: u64 = 171 * 4;
        const CUBE: u64 = 6 * 64 * 4;
        const VOLUME: u64 = 64 * 4;
        const WHITE: u64 = 4;
        let mut h = Harness::new();
        let map = h.texture(16, 8);
        h.image(map, 16, 8);
        h.arrive(1);
        let cube = h.store.create_cube(8, 1, format::RGBA8_UNORM_SRGB).unwrap();
        let volume = h.store.create_volume(4, 4, 4, format::RGBA8_UNORM).unwrap();
        assert_eq!(
            h.store.used_bytes(),
            UsedBytes::default(),
            "no GPU texture holds them before a frame sizes the arrays"
        );
        h.frame();
        assert_eq!(
            h.store.used_bytes(),
            UsedBytes {
                maps: MAP,
                cubes: CUBE,
                volumes: VOLUME,
            }
        );
        // The map's array starts with four layers, three of them free, which only the resident
        // figure counts.
        assert_eq!(h.store.memory_bytes(), 4 * MAP + CUBE + VOLUME);

        // The target of a view is the render graph's, so neither figure counts it. The white texel
        // that its groups bind until the graph makes the target is a map of the store's.
        h.store.create_pass(0, 32, 32, format::RGBA8_UNORM).unwrap();
        h.frame();
        assert_eq!(h.store.used_bytes().maps, MAP + WHITE);

        // A destroyed map stops counting at once, and its array's GPU texture counts as resident
        // until the next list destroys it.
        h.store.destroy(map, h.frame).unwrap();
        h.store.destroy(cube, h.frame).unwrap();
        h.store.destroy(volume, h.frame).unwrap();
        let only_white = UsedBytes {
            maps: WHITE,
            ..UsedBytes::default()
        };
        assert_eq!(h.store.used_bytes(), only_white);
        h.frame();
        assert!(
            h.store.memory_bytes() > h.store.used_bytes().maps,
            "the GPU textures that arrays left count until the next list destroys them"
        );
        h.frame();
        assert_eq!(h.store.used_bytes(), only_white);
        // The white texel's array keeps its four layers, three of them free.
        assert_eq!(h.store.memory_bytes(), 4 * WHITE);
    }

    #[test]
    fn a_full_array_leaves_more_textures_of_its_key_to_another() {
        let mut store = TextureStore::new(IDS, 4096);
        let textures: Vec<Handle> = (0..=MAX_LAYERS)
            .map(|_| store.create(desc(1, 1)).unwrap())
            .collect();
        let last = *store.slot(textures[MAX_LAYERS as usize]).unwrap();
        assert_eq!((last.array, last.layer), (1, 0));
        // A freed layer takes the next texture of the key.
        store.destroy(textures[7], 1).unwrap();
        let next = store.create(desc(1, 1)).unwrap();
        let slot = *store.slot(next).unwrap();
        assert_eq!((slot.array, slot.layer), (0, 7));
    }

    #[test]
    fn destroying_a_texture_frees_its_layer_and_releases_its_image_once_it_arrived() {
        let mut h = Harness::new();
        let kept = h.texture(8, 8);
        let dropped = h.texture(8, 8);
        h.image(kept, 8, 8);
        h.image(dropped, 8, 8);
        h.arrive(1);
        h.store.destroy(dropped, 1).unwrap();
        let (commands, _) = h.frame();
        assert!(
            ops(&commands, Op::ReleaseImage).is_empty(),
            "image 2 is on its way"
        );
        assert_eq!(ops(&commands, Op::UploadImage).len(), 1);
        h.arrive(2);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::ReleaseImage), [vec![2], vec![1]]);
        assert!(ops(&commands, Op::UploadImage).is_empty());
        // The array's last texture goes, and its GPU texture with it.
        h.store.take_layers_changed();
        h.store.destroy(kept, 3).unwrap();
        assert!(h.store.take_layers_changed());
        let (commands, _) = h.frame();
        assert_eq!(
            ops(&commands, Op::DestroyTexture),
            [vec![IDS.first_texture]]
        );
        assert_eq!(h.store.memory_bytes(), 0);
        assert!(!h.store.is_live(kept));
    }

    #[test]
    fn a_new_image_replaces_one_that_waits_and_stops_the_map_until_it_is_up() {
        let mut h = Harness::new();
        let texture = h.texture(8, 8);
        h.image(texture, 8, 8);
        h.image(texture, 8, 8);
        h.arrive(2);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::ReleaseImage), [vec![1]]);
        assert_eq!(ops(&commands, Op::UploadImage)[0][7], 2);
        assert!(h.store.take_layers_changed());
        h.image(texture, 8, 8);
        assert!(h.store.take_layers_changed());
        assert_eq!(h.store.ready_layer(texture), None);
        h.arrive(3);
        h.frame();
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    #[test]
    fn after_a_gpu_reset_textures_upload_again_from_images_the_thread_still_holds() {
        let mut h = Harness::new();
        let early = h.texture(8, 8);
        h.image(early, 8, 8);
        h.arrive(1);
        h.frame();
        let late = h.texture(8, 8);
        h.image(late, 8, 8);
        h.arrive(2);
        h.frame();
        // The thread that draws took frame 2, which released image 1, but not frame 3, whose list
        // releases image 2.
        h.frame();
        h.store.sync(2, 2);
        h.store.reset_gpu();
        assert_eq!(h.store.ready_layer(early), None);
        assert_eq!(h.store.ready_layer(late), None);
        assert!(h.store.take_layers_changed());
        h.gpu = MockBackend::default();
        h.gpu.provide_image(2, 8, 8);
        let (commands, groups) = h.frame();
        assert!(groups);
        assert_eq!(ops(&commands, Op::CreateTexture).len(), 1);
        assert_eq!(ops(&commands, Op::CreateSampler).len(), 1);
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(uploads.len(), 1);
        assert_eq!(
            uploads[0][7], 2,
            "image 1 is gone, and image 2 uploads again"
        );
        assert_eq!(h.store.ready_layer(late), Some(1));
        assert_eq!(h.store.ready_layer(early), None);
        // The texture that lost its image uploads once it gets a new one.
        let image = h.image(early, 8, 8);
        h.arrive(image);
        h.frame();
        assert_eq!(h.store.ready_layer(early), Some(0));
    }

    #[test]
    fn samplers_follow_the_textures_settings_under_the_anisotropy_cap() {
        let mut h = Harness::new();
        let sharp = h
            .store
            .create(TextureDesc {
                sampling: Sampling {
                    anisotropy: 8,
                    ..Sampling::default()
                },
                ..desc(8, 8)
            })
            .unwrap();
        let pixelated = h
            .store
            .create(TextureDesc {
                sampling: Sampling {
                    wrap: [address::REPEAT, address::MIRROR_REPEAT],
                    mag_filter: filter::NEAREST,
                    anisotropy: 8,
                    ..Sampling::default()
                },
                ..desc(8, 8)
            })
            .unwrap();
        assert_eq!(h.store.max_anisotropy(), DEFAULT_MAX_ANISOTROPY);
        h.store.set_max_anisotropy(4);
        assert_eq!(h.store.max_anisotropy(), 4);
        let (commands, _) = h.frame();
        let samplers = ops(&commands, Op::CreateSampler);
        assert_eq!(samplers.len(), 2);
        assert_eq!(samplers[0][10], 4, "the cap lowers the anisotropy");
        assert_eq!(samplers[1][10], 1, "a nearest filter takes no anisotropy");
        assert_eq!(
            samplers[1][1..5],
            [
                address::REPEAT,
                address::MIRROR_REPEAT,
                address::CLAMP_TO_EDGE,
                filter::NEAREST
            ]
        );
        assert_ne!(h.store.group_id(sharp), h.store.group_id(pixelated));
        // A new cap makes the samplers and their groups again.
        h.store.set_max_anisotropy(16);
        let (commands, groups) = h.frame();
        assert!(groups);
        assert_eq!(ops(&commands, Op::CreateSampler)[0][10], 8);
        assert_eq!(ops(&commands, Op::CreateBindGroup).len(), 2);
        let (commands, groups) = h.frame();
        assert!(!groups);
        assert_eq!(commands.len(), 1, "a steady frame records only its submit");
    }

    #[test]
    fn each_texture_counts_its_layer_with_every_mip_level() {
        let mut store = TextureStore::new(IDS, 4096);
        let texture = store.create(desc(256, 128)).unwrap();
        let expected: u64 = (0..9)
            .map(|level| {
                let width = format::level_size(256, level);
                let height = format::level_size(128, level);
                u64::from(width * height * 4)
            })
            .sum();
        assert_eq!(store.bytes(texture), Ok(expected));
        assert_eq!(store.memory_bytes(), 0, "no GPU texture yet");
        let mut list = DrawList::with_capacity(256);
        store.record(&mut list, 1).unwrap();
        assert_eq!(store.memory_bytes(), u64::from(FIRST_LAYERS) * expected);
    }

    /// A texture for data: RGBA8 without mip levels, in `depth` layers.
    fn data_desc(width: u32, height: u32, depth: u32) -> TextureDesc {
        TextureDesc {
            depth,
            format: format::RGBA8_UNORM,
            mipmaps: false,
            ..desc(width, height)
        }
    }

    /// Gives a texture data of its size, each word its index, and returns the data's address.
    pub(super) fn fill(store: &mut TextureStore, texture: Handle, width: u32, height: u32) -> u32 {
        let (words, _) = store.set_data(texture, width, height).unwrap();
        for (k, word) in words.iter_mut().enumerate() {
            *word = k as u32;
        }
        memory_address(words_as_bytes(words))
    }

    /// The data slots that hold memory.
    fn data_held(store: &TextureStore) -> usize {
        store.data.iter().filter(|d| d.capacity() > 0).count()
    }

    #[test]
    fn data_uploads_in_bands_from_engine_memory_and_is_freed_once_a_later_frame_was_taken() {
        let mut h = Harness::new();
        // Rows of 16 texels take 64 bytes, so a budget of 200 bytes takes 3 rows a frame.
        h.store.set_budget(200);
        let texture = h.store.create(data_desc(16, 4, 1)).unwrap();
        let at = fill(&mut h.store, texture, 16, 4);
        let (commands, _) = h.frame();
        assert_eq!(
            ops(&commands, Op::WriteTexture),
            [vec![IDS.first_texture, 0, 0, 0, 0, 16, 3, 1, at, 192]],
            "data waits for no image: its first band goes up at once"
        );
        assert_eq!(h.store.ready_layer(texture), None);
        let (commands, _) = h.frame();
        let writes = ops(&commands, Op::WriteTexture);
        assert_eq!(writes[0][3..], [3, 0, 16, 1, 1, at + 192, 64]);
        assert_eq!(h.store.ready_layer(texture), Some(0));
        assert!(ops(&commands, Op::GenerateMipmaps).is_empty());
        // Frame 2's list is the last that reads the data. The thread that draws has taken frame
        // 3 once frame 4 records, which frees it.
        h.frame();
        assert_eq!(data_held(&h.store), 1);
        let (commands, _) = h.frame();
        assert_eq!(data_held(&h.store), 0, "freed");
        assert!(ops(&commands, Op::ReleaseImage).is_empty());
        // Data that replaces data waiting for its turn frees it once no list can read it.
        let first = fill(&mut h.store, texture, 16, 4);
        let second = fill(&mut h.store, texture, 16, 4);
        assert_ne!(first, second);
        let (commands, _) = h.frame();
        assert_eq!(ops(&commands, Op::WriteTexture)[0][8], second);
        assert_eq!(data_held(&h.store), 2);
        for _ in 0..3 {
            h.frame();
        }
        assert_eq!(data_held(&h.store), 0);
    }

    /// A texture in ASTC with the mip levels that its data brings, as a KTX2 file's.
    pub(super) fn astc_desc(width: u32, height: u32, levels: u32) -> TextureDesc {
        TextureDesc {
            format: format::ASTC_4X4_UNORM_SRGB,
            mipmaps: false,
            levels,
            ..desc(width, height)
        }
    }

    #[test]
    fn compressed_textures_upload_whole_layers_where_the_device_refuses_a_part() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_ASTC);
        h.store.set_whole_compressed_layers(true);
        let texture = h.store.create(astc_desc(16, 8, 5)).unwrap();
        let at = fill(&mut h.store, texture, 16, 8);
        let boxes = |commands: &[_]| -> Vec<[u32; 4]> {
            ops(commands, Op::WriteTexture)
                .iter()
                .map(|w| [w[1], w[3], w[6], w[8]])
                .collect()
        };
        // Level 0 takes 128 bytes, past the budget, so it goes up alone. No level starts below its
        // top edge.
        h.store.set_budget(100);
        let (commands, _) = h.frame();
        assert_eq!(boxes(&commands), [[0, 0, 8, at]]);
        assert_eq!(h.store.ready_layer(texture), None);
        let (commands, _) = h.frame();
        assert_eq!(
            boxes(&commands),
            [
                [1, 0, 4, at + 128],
                [2, 0, 2, at + 160],
                [3, 0, 1, at + 176],
                [4, 0, 1, at + 192]
            ]
        );
        assert_eq!(h.store.ready_layer(texture), Some(0));
        // Plain texels still go up in parts.
        let plain = h.store.create(data_desc(16, 4, 1)).unwrap();
        fill(&mut h.store, plain, 16, 4);
        let (commands, _) = h.frame();
        assert_eq!(boxes(&commands)[0][..3], [0, 0, 1]);
    }

    #[test]
    fn a_whole_layer_goes_up_although_another_texture_uploads_in_every_frame() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_ASTC);
        h.store.set_whole_compressed_layers(true);
        h.store.set_budget(128);
        let live = h.store.create(data_desc(1, 1, 1)).unwrap();
        fill(&mut h.store, live, 1, 1);
        let texture = h.store.create(astc_desc(16, 8, 5)).unwrap();
        h.store.set_residency(texture, 1).unwrap();
        fill(&mut h.store, texture, 16, 8);
        let mut writes = Vec::new();
        for _ in 0..3 {
            let (commands, _) = h.frame();
            writes.push(ops(&commands, Op::WriteTexture).len());
            fill(&mut h.store, live, 1, 1);
        }
        // The first frame has no room left for level 0. The second uploads it past the budget, and
        // the third the four levels below it.
        assert_eq!(writes, [1, 2, 5]);
        assert_eq!(h.store.ready_layer(texture), Some(0));
    }

    #[test]
    fn compressed_textures_upload_every_level_of_their_data_in_rows_of_blocks() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_ASTC);
        let texture = h.store.create(astc_desc(16, 8, 5)).unwrap();
        let other = h.store.create(astc_desc(16, 8, 5)).unwrap();
        let array = |h: &Harness, t: Handle| h.store.slot(t).unwrap().array;
        assert_ne!(
            array(&h, texture),
            array(&h, other),
            "compressed textures never share an array, which could not grow"
        );
        h.store.destroy(other, 0).unwrap();
        // Levels of 16 x 8, 8 x 4, 4 x 2, 2 x 1 and 1 x 1 texels: 4 x 2, 2 x 1 and then single
        // blocks of 16 bytes.
        let bytes = (8 + 2 + 1 + 1 + 1) * 16;
        assert_eq!(h.store.bytes(texture), Ok(bytes));
        let at = fill(&mut h.store, texture, 16, 8);
        assert_eq!(h.store.data[0].len() as u64 * 4, bytes);
        // A row of blocks of level 0 takes 64 bytes, so a budget of 100 bytes takes one row, then
        // the rows of the smaller levels that fit.
        h.store.set_budget(100);
        let (commands, _) = h.frame();
        let created = ops(&commands, Op::CreateTexture);
        let id = created[0][0];
        assert_eq!(
            created[0][1..],
            [
                16,
                8,
                1,
                format::ASTC_4X4_UNORM_SRGB,
                texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                1,
                5,
                view::D2_ARRAY
            ],
            "a compressed texture is sampled and written, never drawn into or copied"
        );
        assert_eq!(
            ops(&commands, Op::WriteTexture),
            [vec![id, 0, 0, 0, 0, 16, 4, 1, at, 64]]
        );
        let (commands, _) = h.frame();
        assert_eq!(
            ops(&commands, Op::WriteTexture),
            [
                vec![id, 0, 0, 4, 0, 16, 4, 1, at + 64, 64],
                vec![id, 1, 0, 0, 0, 8, 4, 1, at + 128, 32]
            ],
        );
        assert_eq!(h.store.ready_layer(texture), None);
        let (commands, _) = h.frame();
        assert_eq!(
            ops(&commands, Op::WriteTexture),
            [
                vec![id, 2, 0, 0, 0, 4, 2, 1, at + 160, 16],
                vec![id, 3, 0, 0, 0, 2, 1, 1, at + 176, 16],
                vec![id, 4, 0, 0, 0, 1, 1, 1, at + 192, 16]
            ],
            "a level smaller than a block writes one block"
        );
        assert!(
            ops(&commands, Op::GenerateMipmaps).is_empty(),
            "the data brought its mip levels"
        );
        assert_eq!(h.store.ready_layer(texture), Some(0));
        assert_eq!(h.store.memory_bytes(), bytes);
    }

    #[test]
    fn high_dynamic_range_textures_from_files_take_writes_only() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_BC);
        let hdr = |format| TextureDesc {
            format,
            mipmaps: false,
            levels: 3,
            ..desc(8, 8)
        };
        let shared_exponent = h.store.create(hdr(format::RGB9E5_UFLOAT)).unwrap();
        let other = h.store.create(hdr(format::RGB9E5_UFLOAT)).unwrap();
        let bc6h = h.store.create(hdr(format::BC6H_RGB_UFLOAT)).unwrap();
        let array = |h: &Harness, t: Handle| h.store.slot(t).unwrap().array;
        assert_ne!(
            array(&h, shared_exponent),
            array(&h, other),
            "no path copies rgb9e5ufloat, so its arrays could not grow"
        );
        // Levels of 8 x 8, 4 x 4 and 2 x 2 texels: 4 bytes a texel, or 2 x 2, 1 x 1 and 1 x 1
        // blocks of 16 bytes.
        assert_eq!(h.store.bytes(shared_exponent), Ok((64 + 16 + 4) * 4));
        assert_eq!(h.store.bytes(bc6h), Ok((4 + 1 + 1) * 16));
        assert_eq!(
            h.store.create(TextureDesc {
                mipmaps: true,
                levels: 1,
                ..hdr(format::RGB9E5_UFLOAT)
            }),
            Err(TextureError::Unsupported),
            "no path draws the mip levels of rgb9e5ufloat"
        );
        assert_eq!(
            h.store.set_image(shared_exponent, 8, 8, 0),
            Err(TextureError::Unsupported),
            "images upload into RGBA8 textures only"
        );
        for texture in [shared_exponent, other, bc6h] {
            fill(&mut h.store, texture, 8, 8);
        }
        let (commands, _) = h.frame();
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!(created.len(), 3);
        for made in &created {
            assert_eq!(
                made[5],
                texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                "sampled and written, never drawn into or copied"
            );
        }
        assert!(ops(&commands, Op::GenerateMipmaps).is_empty());
    }

    #[test]
    fn data_with_its_own_mip_levels_shares_an_array_and_makes_none() {
        let mut h = Harness::new();
        let made = h.texture(4, 4);
        let brought = h
            .store
            .create(TextureDesc {
                mipmaps: false,
                levels: 3,
                ..desc(4, 4)
            })
            .unwrap();
        let slot = |h: &Harness, t: Handle| *h.store.slot(t).unwrap();
        assert_eq!(
            slot(&h, made).array,
            slot(&h, brought).array,
            "one key: 4 x 4 in 3 levels"
        );
        let image = h.image(made, 4, 4);
        h.arrive(image);
        let at = fill(&mut h.store, brought, 4, 4);
        assert_eq!(
            h.store.set_image(brought, 4, 4, 0),
            Err(TextureError::Unsupported),
            "an image brings level 0 alone"
        );
        let (commands, _) = h.frame();
        let id = ops(&commands, Op::CreateTexture)[0][0];
        assert_eq!(
            ops(&commands, Op::WriteTexture),
            [
                vec![id, 0, 0, 0, 1, 4, 4, 1, at, 64],
                vec![id, 1, 0, 0, 1, 2, 2, 1, at + 64, 16],
                vec![id, 2, 0, 0, 1, 1, 1, 1, at + 80, 4]
            ]
        );
        assert_eq!(
            ops(&commands, Op::GenerateMipmaps),
            [vec![id, 0]],
            "only the texture from an image makes its levels"
        );
    }

    #[test]
    fn a_cube_of_8_bit_texels_takes_six_images_and_a_cube_of_floats_none() {
        let mut store = TextureStore::new(IDS, 4096);
        let cube = store.create_cube(16, 1, format::RGBA8_UNORM_SRGB).unwrap();
        assert_eq!(store.set_cube_images(cube, 0), Ok(1));
        let other = store.create_cube(16, 1, format::RGBA8_UNORM_SRGB).unwrap();
        assert_eq!(
            store.set_cube_images(other, 0),
            Ok(7),
            "after the first six"
        );
        let floats = store.create_cube(16, 5, format::RGB9E5_UFLOAT).unwrap();
        assert_eq!(
            store.set_cube_images(floats, 0),
            Err(TextureError::Unsupported)
        );
        assert_eq!(
            store.create_cube(16, 2, format::RGBA8_UNORM_SRGB),
            Err(TextureError::Unsupported),
            "images bring one level"
        );
        let flat = store.create(desc(16, 16)).unwrap();
        assert_eq!(
            store.set_cube_images(flat, 0),
            Err(TextureError::Unsupported)
        );
    }

    #[test]
    fn the_store_refuses_compressed_textures_it_cannot_hold() {
        let mut store = TextureStore::new(IDS, 4096);
        for (desc, why) in [
            (astc_desc(6, 8, 1), "WebGPU needs whole blocks at level 0"),
            (
                TextureDesc {
                    mipmaps: true,
                    ..astc_desc(8, 8, 1)
                },
                "the GPU draws no mip levels of compressed texels",
            ),
            (
                astc_desc(8, 8, 5),
                "an 8 x 8 texture has at most 4 mip levels",
            ),
            (
                TextureDesc {
                    levels: 2,
                    ..desc(8, 8)
                },
                "levels that the GPU makes come from level 0 alone",
            ),
        ] {
            assert_eq!(store.create(desc), Err(TextureError::Unsupported), "{why}");
        }
        let astc = store.create(astc_desc(8, 8, 4)).unwrap();
        assert_eq!(
            store.set_image(astc, 8, 8, 0),
            Err(TextureError::Unsupported),
            "images upload into RGBA8 textures only"
        );
        assert_eq!(
            store.set_data(astc, 10, 8).err(),
            Some(TextureError::Unsupported),
            "new data keeps whole blocks"
        );
    }

    #[test]
    fn a_texture_of_several_layers_has_an_array_of_its_own() {
        let mut h = Harness::new();
        let shared = h.store.create(data_desc(8, 8, 1)).unwrap();
        let layers = h.store.create(data_desc(8, 8, 3)).unwrap();
        let other = h.store.create(data_desc(8, 8, 3)).unwrap();
        let place = |h: &Harness, t: Handle| {
            let s = h.store.slot(t).unwrap();
            (s.array, s.layer)
        };
        assert_eq!(place(&h, shared), (0, 0));
        assert_eq!(place(&h, layers), (1, 0));
        assert_eq!(place(&h, other), (2, 0), "no two textures of layers share");
        let layer_bytes = 8 * 8 * 4;
        assert_eq!(h.store.bytes(layers), Ok(3 * layer_bytes));
        // A band stays within a layer: a budget of 32 rows takes the 3 layers of 8 rows.
        h.store.set_budget(8 * 32 * 4);
        fill(&mut h.store, layers, 8, 8);
        let (commands, _) = h.frame();
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!(
            created.iter().map(|c| c[3]).collect::<Vec<_>>(),
            [FIRST_LAYERS, 3, 3],
            "an array of one texture has exactly its layers"
        );
        let writes = ops(&commands, Op::WriteTexture);
        let bands: Vec<(u32, u32, u32)> = writes.iter().map(|w| (w[4], w[3], w[6])).collect();
        assert_eq!(bands, [(0, 0, 8), (1, 0, 8), (2, 0, 8)]);
        assert_eq!(h.store.ready_layer(layers), Some(0));
        assert_eq!(
            h.store.memory_bytes(),
            u64::from(FIRST_LAYERS) * layer_bytes + 6 * layer_bytes
        );
        // A texture of layers with mip levels makes them for each layer.
        let mipped = h
            .store
            .create(TextureDesc {
                depth: 2,
                ..desc(4, 4)
            })
            .unwrap();
        fill(&mut h.store, mipped, 4, 4);
        let (commands, _) = h.frame();
        let array = ops(&commands, Op::CreateTexture)[0][0];
        assert_eq!(
            ops(&commands, Op::GenerateMipmaps),
            [vec![array, 0], vec![array, 1]]
        );
        assert_eq!(
            h.store.set_image(mipped, 4, 4, 0),
            Err(TextureError::Unsupported),
            "an image fills one layer"
        );
    }

    #[test]
    fn texels_of_another_size_move_the_texture_to_an_array_of_that_size() {
        let mut h = Harness::new();
        let texture = h.texture(8, 8);
        let neighbour = h.texture(8, 8);
        h.image(texture, 8, 8);
        h.arrive(1);
        h.frame();
        let group = h.store.group_id(texture);
        assert_eq!(h.store.ready_layer(texture), Some(0));
        h.store.take_layers_changed();

        let (image, moved) = h
            .store
            .set_image(texture, 16, 4, upload_flags::PREMULTIPLIED_ALPHA)
            .unwrap();
        h.images.push((16, 4));
        assert!(moved);
        assert!(h.store.take_layers_changed());
        assert_ne!(h.store.group_id(texture), group, "another array's group");
        assert_eq!(h.store.ready_layer(texture), None);
        assert_eq!(
            h.store.bytes(texture),
            Ok(layer_bytes(16, 4)),
            "a whole chain of mip levels at the new size"
        );
        h.arrive(image);
        let (commands, _) = h.frame();
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(
            (uploads[0][5], uploads[0][6], uploads[0][8]),
            (16, 4, upload_flags::PREMULTIPLIED_ALPHA)
        );
        assert_eq!(h.store.ready_layer(texture), Some(0));
        // The old layer is free for the next texture of its size.
        let next = h.texture(8, 8);
        assert_eq!(h.store.slot(next).unwrap().layer, 0);
        assert_eq!(h.store.slot(neighbour).unwrap().layer, 1);
        let (_, moved) = h.store.set_image(texture, 16, 4, 0).unwrap();
        assert!(!moved, "the same size stays");
    }

    #[test]
    fn after_a_gpu_reset_data_uploads_again_until_it_is_freed() {
        let mut h = Harness::new();
        let kept = h.store.create(data_desc(4, 4, 1)).unwrap();
        let freed = h.store.create(data_desc(4, 4, 1)).unwrap();
        fill(&mut h.store, freed, 4, 4);
        for _ in 0..3 {
            h.frame();
        }
        fill(&mut h.store, kept, 4, 4);
        h.frame();
        h.store.reset_gpu();
        h.gpu = MockBackend::default();
        let (commands, _) = h.frame();
        let writes = ops(&commands, Op::WriteTexture);
        assert_eq!(writes.len(), 1, "only the data still held uploads again");
        assert_eq!(h.store.ready_layer(kept), Some(0));
        assert_eq!(h.store.ready_layer(freed), None);
    }

    /// A texture whose data brings `levels` mip levels, with a short upload budget's worth of
    /// texels.
    fn level_desc(width: u32, height: u32, levels: u32) -> TextureDesc {
        TextureDesc {
            mipmaps: false,
            levels,
            ..data_desc(width, height, 1)
        }
    }

    #[test]
    fn the_queue_orders_by_group_then_first_map_then_priority_then_arrival() {
        let mut h = Harness::new();
        let first = h.store.create(level_desc(8, 8, 1)).unwrap();
        let second = h.store.create(level_desc(8, 8, 1)).unwrap();
        let later = h.store.create(level_desc(8, 8, 1)).unwrap();
        h.store.set_residency(later, 1).unwrap();
        h.store.set_priority(second, 5).unwrap();
        for texture in [first, second, later] {
            fill(&mut h.store, texture, 8, 8);
        }
        assert_eq!(
            h.store.queue,
            [second, first, later],
            "the higher priority goes first, and the later group after the first view"
        );
        // A higher priority moves a waiting texture at once, ahead of equal groups and stages.
        h.store.set_priority(first, 10).unwrap();
        assert_eq!(h.store.queue, [first, second, later]);
        // A hidden full chain is queued after every first map of its group, even a later group's.
        let progressive = h.store.create(level_desc(16, 16, 5)).unwrap();
        fill(&mut h.store, progressive, 16, 16);
        assert_eq!(h.store.set_progressive(progressive, 1), Ok(1));
        let hidden = h.store.slot(progressive).unwrap().incoming;
        assert_eq!(
            h.store.queue,
            [first, second, progressive, hidden, later],
            "the hidden full chain follows the group's first maps"
        );
        // A priority on the later group's texture keeps it behind the first view's full chain.
        h.store.set_priority(later, 127).unwrap();
        assert_eq!(h.store.queue, [first, second, progressive, hidden, later]);
    }

    #[test]
    fn a_progressive_texture_uploads_its_kept_levels_from_the_held_copy_then_swaps() {
        let mut h = Harness::new();
        // 32 x 32 with six levels: 4,096 + 1,024 + 256 + 64 + 16 + 4 bytes.
        let texture = h.store.create(level_desc(32, 32, 6)).unwrap();
        fill(&mut h.store, texture, 32, 32);
        assert_eq!(h.store.set_progressive(texture, 2), Ok(2));
        let slot = *h.store.slot(texture).unwrap();
        let State::Queued {
            source: Source::ReducedData { slot: data, skip },
            ..
        } = slot.state
        else {
            panic!("the kept levels wait in the queue");
        };
        // Two levels of 32 x 32 and 16 x 16 texels stay in the buffer for the full chain.
        assert_eq!(skip, 4096 + 1024);
        assert_eq!(h.store.held_back_levels(texture), Ok(2));
        assert_eq!(h.store.dropped_levels(texture), Ok(0));
        assert_eq!(
            (h.store.waiting_in(0), h.store.waiting_full_in(0)),
            (1, 1),
            "the reduced count and the full count each hold the visible texture once"
        );
        assert_eq!(
            h.store.queue,
            [texture, slot.incoming],
            "the hidden full chain follows its first map"
        );
        // The first map uploads the kept levels from past the held ones. The hidden full chain
        // waits a frame, so the frame after the first map lands draws the reduced chain.
        let (commands, _) = h.frame();
        let writes = ops(&commands, Op::WriteTexture);
        let base = memory_address(words_as_bytes(&h.store.data[data as usize])) as u64;
        assert_eq!(writes.len(), 4, "only the first map uploads this frame");
        let first_map = &writes[..4];
        assert_eq!(
            first_map
                .iter()
                .map(|w| w[8] as u64 - base)
                .collect::<Vec<_>>(),
            [skip, skip + 256, skip + 320, skip + 336],
            "the kept levels start past the held levels"
        );
        assert_eq!(
            first_map.iter().map(|w| w[5]).collect::<Vec<_>>(),
            [8, 4, 2, 1],
            "the kept chain is the reduced one"
        );
        assert_eq!(
            h.store.ready_layer(texture),
            Some(0),
            "the first map draws at once"
        );
        assert_eq!(
            (h.store.waiting_in(0), h.store.waiting_full_in(0)),
            (0, 1),
            "the first map is up while the full chain still uploads"
        );
        // The next frame uploads the full chain's texels from the whole buffer, including the held
        // levels, and the frame after swaps it in.
        let (commands, _) = h.frame();
        let writes = ops(&commands, Op::WriteTexture);
        let full: u32 = writes.iter().map(|w| w[5] * w[6] * 4).sum();
        assert_eq!(full as u64, 4096 + 1024 + 256 + 64 + 16 + 4);
        assert_eq!(
            h.store.ready_layer(texture),
            Some(0),
            "the reduced chain still draws while the full chain lands"
        );
        h.frame();
        assert_eq!(h.store.held_back_levels(texture), Ok(0));
        assert_eq!(h.store.waiting_full_groups(), 0);
        assert_eq!(h.store.bytes(texture), Ok(4096 + 1024 + 256 + 64 + 16 + 4));
        // The held copy leaves engine memory once no list reads it.
        for _ in 0..3 {
            h.frame();
        }
        assert_eq!(data_held(&h.store), 0);
        assert!(h.store.dropped() == (0, 0));
    }

    #[test]
    fn a_progressive_image_waits_for_its_reduced_image_before_the_full_chain_uploads() {
        let mut h = Harness::new();
        let texture = h.texture(32, 32);
        let full = h.image(texture, 32, 32);
        assert_eq!(h.store.set_progressive(texture, 1), Ok(1));
        assert_eq!(
            (h.store.waiting_in(0), h.store.waiting_full_in(0)),
            (0, 1),
            "the reduced map waits for its image, and the full chain is not up"
        );
        // The caller gives the reduced image, a 16 x 16 resize of the original.
        let (reduced, _) = h.store.set_image(texture, 16, 16, 0).unwrap();
        h.images.push((16, 16));
        assert_eq!(
            (h.store.waiting_in(0), h.store.waiting_full_in(0)),
            (1, 1),
            "the hidden full chain stays out of the reduced count"
        );
        // The full image arrives first, but the hidden chain must wait for the first map.
        h.arrive(full);
        let (commands, _) = h.frame();
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(uploads.len(), 0, "the hidden full chain never goes first");
        assert_eq!(h.store.ready_layer(texture), None);
        // The reduced image arrives: the first map uploads, and the full chain follows a frame
        // later, so the frame after the first map lands draws the reduced chain.
        h.arrive(reduced);
        let (commands, _) = h.frame();
        let uploads = ops(&commands, Op::UploadImage);
        assert_eq!(uploads[0][5], 16, "the first map is the reduced image");
        assert_eq!(h.store.ready_layer(texture), Some(0));
        assert_eq!(h.store.held_back_levels(texture), Ok(1));
        assert_eq!(h.store.dropped_levels(texture), Ok(0));
        h.frame();
        h.frame();
        assert_eq!(h.store.held_back_levels(texture), Ok(0));
        assert_eq!(h.store.waiting_full_groups(), 0);
        assert_eq!(h.store.bytes(texture), Ok(layer_bytes(32, 32)));
        for _ in 0..3 {
            h.frame();
        }
        assert!(
            h.store.ready_layer(texture).is_some(),
            "it keeps drawing after the swap"
        );
    }

    #[test]
    fn the_first_view_full_chains_wait_until_every_first_map_is_up() {
        let mut h = Harness::new();
        // A 16 x 16 kept chain of four levels takes 340 bytes: one frame's budget.
        h.store.set_budget(340);
        let one = h.store.create(level_desc(16, 16, 5)).unwrap();
        let two = h.store.create(level_desc(16, 16, 5)).unwrap();
        fill(&mut h.store, one, 16, 16);
        fill(&mut h.store, two, 16, 16);
        assert_eq!(h.store.set_progressive(one, 1), Ok(1));
        assert_eq!(h.store.set_progressive(two, 1), Ok(1));
        // The engine holds every full chain until its first frame has drawn.
        h.store.set_hold_full_chains(true);
        // Each frame uploads one reduced chain, and no full chain while a first map waits.
        for _ in 0..2 {
            let (commands, _) = h.frame();
            let widths: Vec<u32> = ops(&commands, Op::WriteTexture)
                .iter()
                .map(|w| w[5])
                .collect();
            assert_eq!(widths, [8, 4, 2, 1], "a reduced chain alone uploads");
        }
        assert_eq!(
            (h.store.waiting_in(0), h.store.waiting_full_in(0)),
            (0, 2),
            "both first maps are up while both full chains wait"
        );
        // The hold keeps the full chains back even with every first map up.
        let (commands, _) = h.frame();
        assert!(ops(&commands, Op::WriteTexture).is_empty());
        // The frame after the first frame releases them.
        h.store.set_hold_full_chains(false);
        let (commands, _) = h.frame();
        let widths: Vec<u32> = ops(&commands, Op::WriteTexture)
            .iter()
            .map(|w| w[5])
            .collect();
        assert_eq!(widths.first(), Some(&16), "a full chain starts now");
        // Both swap in after their full chains land.
        for _ in 0..12 {
            h.frame();
        }
        assert_eq!(h.store.held_back_levels(one), Ok(0));
        assert_eq!(h.store.held_back_levels(two), Ok(0));
        assert_eq!(h.store.waiting_full_groups(), 0);
    }

    #[test]
    fn a_tight_memory_budget_leaves_a_progressive_texture_and_its_copy_alone() {
        let mut h = Harness::new();
        let texture = h.store.create(level_desc(64, 64, 7)).unwrap();
        fill(&mut h.store, texture, 64, 64);
        assert_eq!(h.store.set_progressive(texture, 2), Ok(2));
        // The first map reads the kept levels from the whole copy, which the full chain reads too.
        assert_eq!(data_held(&h.store), 1);
        let words: usize = h.store.data.iter().map(Vec::len).sum();
        assert_eq!(words as u64 * 4, layer_bytes(64, 64));
        // The budget is far below the texture's bytes, so the budget would drop levels if it
        // could. It must not touch the progressive hold or the shared copy.
        h.store.set_memory_budget(1024);
        for _ in 0..8 {
            h.frame();
            assert_eq!(h.store.dropped(), (0, 0), "the hold is not a budget drop");
        }
        assert_eq!(h.store.held_back_levels(texture), Ok(0));
        assert_eq!(h.store.dropped_levels(texture), Ok(0));
        assert_eq!(h.store.bytes(texture), Ok(layer_bytes(64, 64)));
        for _ in 0..3 {
            h.frame();
        }
        assert_eq!(data_held(&h.store), 0, "the copy is freed after the swap");
    }

    #[test]
    fn one_level_data_holds_no_progressive_level_even_when_the_gpu_makes_its_mips() {
        let mut h = Harness::new();
        // Data whose GPU makes the mip levels brings one level, so it can hold none.
        let texture = h
            .store
            .create(TextureDesc {
                mipmaps: true,
                levels: 1,
                ..data_desc(8, 8, 1)
            })
            .unwrap();
        fill(&mut h.store, texture, 8, 8);
        assert_eq!(h.store.set_progressive(texture, 2), Ok(0));
        assert!(!h.store.slot(texture).unwrap().full_pending);
        assert_eq!(h.store.held_back_levels(texture), Ok(0));
    }

    #[test]
    fn a_progressive_texture_holds_back_what_it_can_and_refuses_what_it_cannot_use() {
        let mut h = Harness::new();
        // A one-level texture has no level to hold back.
        let single = h.store.create(level_desc(8, 8, 1)).unwrap();
        fill(&mut h.store, single, 8, 8);
        assert_eq!(h.store.set_progressive(single, 3), Ok(0));
        assert!(!h.store.slot(single).unwrap().full_pending);
        // A small chain holds back at most one level, and at most the most it may.
        let small = h.store.create(level_desc(4, 4, 3)).unwrap();
        fill(&mut h.store, small, 4, 4);
        assert_eq!(h.store.set_progressive(small, 3), Ok(2));
        // At most the most that the engine holds back.
        let wide = h.store.create(level_desc(64, 64, 7)).unwrap();
        fill(&mut h.store, wide, 64, 64);
        assert_eq!(h.store.set_progressive(wide, 9), Ok(3));
        // A texture with no waiting texels, and a hidden full chain, take none.
        let empty = h.store.create(level_desc(8, 8, 2)).unwrap();
        assert_eq!(
            h.store.set_progressive(empty, 1),
            Err(TextureError::Unsupported),
            "the texels must be waiting"
        );
        let hidden = h.store.slot(small).unwrap().incoming;
        assert_eq!(
            h.store.set_progressive(hidden, 1),
            Err(TextureError::Unsupported),
            "a hidden full chain takes no progressive setup"
        );
        // A second setup on the same texture is refused; its held levels stay.
        assert_eq!(
            h.store.set_progressive(small, 1),
            Err(TextureError::Unsupported)
        );
    }
}
