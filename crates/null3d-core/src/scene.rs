//! Scene objects: per-slot transform inputs, structural commands, the hierarchy order, and the
//! transform update that writes world matrices and world bounding spheres.
//!
//! # Data
//!
//! Every field is an array indexed by slot (see [`crate::handle`]), with room for `capacity + 1`
//! rows because slot 0 is never used. TypeScript reads and writes these arrays through typed-array
//! views: positions (3 floats per slot), rotations (a quaternion, 4 floats), scales (3 floats),
//! local bounding radii, and the dirty bitset. The engine writes the rest.
//!
//! # Growth
//!
//! [`SceneStorage::try_grow`] raises the capacity between frame steps. Every array moves, so
//! TypeScript makes its views again. The world buffers move to new arrays, and the old pair stays
//! allocated until two frames have begun: the draw list of the frame before the growth points at
//! its matrices, and the thread that draws can still be replaying it. Before it frees them, it
//! marks every row hidden, so a reader that held them too long draws nothing.
//!
//! # Static and dynamic objects
//!
//! A dynamic object ([`flags::DYNAMIC`]) is recomputed every frame with no checks. A static
//! object is recomputed only when its dirty bit is set (by a setter, by TypeScript, or by a
//! command), or when its parent's world matrix changed in the same frame. Every recomputed
//! object records the frame number in its changed stamp; [`SceneStorage::changed`] turns this
//! frame's stamps into a bitset for uploads, and a recomputed object's children read its stamp to
//! know that they recompute too. A recomputed row that holds what its parity already has also
//! leaves [`SceneStorage::rows_changed`] clear, so a dynamic object that keeps its pose does not
//! read as moved.
//!
//! # Hidden subtrees
//!
//! An object below a hidden ancestor draws nothing, so the update leaves it alone, dynamic or
//! not, once both world buffers hold it hidden. Its rows then keep the hidden radius, and its
//! stamp stays old, so the frame uploads nothing for it. Until then it is recomputed as usual,
//! which writes the hidden radius into each buffer in turn and tells the renderer once. When the
//! ancestor shows again, its recompute stamps it with the frame, so every object below it is
//! recomputed in that frame: dynamic ones always, static ones because their parent changed.
//!
//! A [`flags::TRACKED`] object and its ancestors are the exception: they keep updating while
//! hidden, as a camera below a hidden object still gives its view. [`SceneStorage::absolute_world_matrix`]
//! composes the world matrix of an object below a hidden parent from the local transforms, since
//! its row can be old.
//!
//! # Hierarchy order
//!
//! Roots form level 0; the children of level `n` objects form level `n + 1`. Within each level,
//! dynamic objects come first, so their loop needs no branch. Levels update in order, so parents
//! finish before their children; a level with at least [`PARALLEL_LEVEL_THRESHOLD`] objects runs
//! as one parallel loop, and a smaller level runs on the calling thread. After any structural
//! change the next update rebuilds the whole order with a breadth-first pass over a child list
//! built by counting sort (linear in the object count).
//!
//! # Late updates
//!
//! Sketch code can move objects after the frame's transform update, as a camera that follows an
//! object does. [`SceneStorage::update_late_transforms`] then recomputes the objects moved since
//! the update, and the objects below them, before culling. A moved object without children
//! updates alone. Below the shallowest moved object with children, levels update in order, and an
//! object updates when it moved or its parent updated in the late update.
//!
//! # Double-buffered world output
//!
//! Frame `f` writes world buffer `f & 1`. A static object that changed in frame `f - 1` but not in
//! frame `f` has its row copied from the other buffer, so both buffers hold every change, and
//! each changed matrix is written once into each buffer. See [`crate::snapshot`] for the handoff
//! to the render worker.
//!
//! # Cells
//!
//! World matrices and spheres are relative to the center of the object's grid cell (see
//! [`crate::cells`]). A root object takes the cell that holds its position; a child takes its
//! parent's cell, so a whole tree shares its root's cell. The update finds the objects that
//! changed cells in each level's loop, and moves them in the table between levels, one thread
//! alone, so each level's children read their parents' final cells.
//!
//! In large-world mode ([`SceneStorage::with_large_world`]) each position has two parts: a whole
//! number of cells in [`SceneStorage::position_cells`], and the rest in the 32-bit positions. A
//! 64-bit position splits into the two when it is written, so it keeps its precision at any
//! distance: a root's cell is its whole cells plus the cell of the rest. Without the mode, a
//! position is its 32-bit part alone, which moves in steps of about 0.5 m at the Earth's radius.
//!
//! # Layers
//!
//! Each object has a 32-bit layer mask (see [`crate::layers`]), which a view tests against its own
//! mask when it culls. The mask belongs to the object alone: its children keep their own. A
//! layer change marks the object dirty, as a visibility change does, so the frame's uploads name
//! it and the renderer updates its draw membership without rebuilding its tables.
//!
//! # Commands
//!
//! Structural changes arrive as 16-byte [`Command`] records, applied in one batch per frame by
//! [`SceneStorage::apply_commands`]. The operation word holds the operation number in its low
//! byte; for [`op::CREATE`] the next two bytes hold the object's [`flags`].
//!
//! | Operation | `a` | `b` |
//! | --- | --- | --- |
//! | [`op::CREATE`] (flags in bits 8 to 23 of `op`) | parent handle, or 0 | mesh id |
//! | [`op::DESTROY`] | unused | unused |
//! | [`op::SET_PARENT`] | parent handle, or 0 | [`op::KEEP_WORLD`], or 0 |
//! | [`op::SET_MESH`] | mesh id | unused |
//! | [`op::SET_MATERIAL`] | material id | unused |
//! | [`op::SET_DYNAMIC`] | 1 for dynamic, 0 for static | unused |
//! | [`op::SET_VISIBLE`] | 1 for visible, 0 for hidden | unused |
//! | [`op::SET_LAYERS`] | layer mask | unused |
//! | [`op::SET_FLAGS`] | the [`flags::SETTABLE`] bits to change | their new values |
//! | [`op::SET_RENDER_ORDER`] | the order's 32-bit float bits | unused |
//! | [`op::SET_LEVEL_BIAS`] | the bias's 32-bit float bits | unused |
//! | [`op::SET_DRAW_RANGE`] | the start distance's 32-bit float bits | the end distance's |
//! | [`op::SET_SKIN`] | the animated instance's id plus one, or 0 | unused |
//! | [`op::SET_MORPH`] | the morph weight block's id plus one, or 0 | unused |
//!
//! The handle is reserved with [`SceneStorage::reserve`] before its create command, so TypeScript
//! can write the object's position, rotation, scale and local bounds straight away. Destroying an
//! object whose children live on makes them roots, keeping their local transforms.
//!
//! # Bounds
//!
//! Culling tests each object's world bounding sphere, which the object's world matrix moves from
//! its local sphere: a centre in the local centre array and a radius in the local radius array.
//! By default TypeScript writes the mesh's own sphere there, centred on the box around its
//! vertices. An object with [`flags::CUSTOM_BOUNDS`] has a sphere of its own, which the page or
//! the animation step writes. An object with [`flags::UNCULLED`] gets a world radius of
//! [`UNBOUNDED_RADIUS`], so culling keeps it wherever it is.

use std::collections::TryReserveError;
use std::ops::Range;
use std::simd::prelude::*;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use crate::alloc::reserve_len;
use crate::arena::Pod;
use crate::bitset::Bitset;
use crate::cells::{self, CELL_SIZE, CellCoords, CellPosition, CellTable, ORIGIN_CELL};
use crate::error::{CoreError, Resource};
use crate::handle::{Handle, SlotAllocator};
use crate::jobs::JobSystem;
use crate::layers::{DEFAULT_LAYERS, shares_layer};
use crate::math::{self, Affine, Affine64, IDENTITY_ROTATION, IDENTITY64};
use crate::memory::{MemoryRegister, MemoryUse, area, vec_bytes};
use crate::shared::SharedMut;
use crate::world::{HIDDEN_RADIUS, UNBOUNDED_RADIUS, WorldArrays, WorldPtrs, free_retired};

/// Bits of an object's flags word.
pub mod flags {
    /// Recomputed every frame, with no dirty checks.
    pub const DYNAMIC: u32 = 1 << 0;
    /// Drawn and culled. An object is hidden when this bit is clear on it or on any ancestor.
    pub const VISIBLE: u32 = 1 << 1;
    /// Casts shadows: the object draws into the shadow maps of the lights that cast them.
    pub const CAST_SHADOWS: u32 = 1 << 2;
    /// Receives shadows: the object's shader reads the shadow maps.
    pub const RECEIVE_SHADOWS: u32 = 1 << 3;
    /// Never culled: the object's world bounding sphere covers all of space.
    pub const UNCULLED: u32 = 1 << 4;
    /// Culled with a bounding sphere of its own, whose centre the local centre array holds,
    /// instead of its mesh's sphere.
    pub const CUSTOM_BOUNDS: u32 = 1 << 5;
    /// Outlined: the object draws into the outline effect's mask, so the final pass draws an
    /// outline around it while the sketch turns the effect on.
    pub const OUTLINED: u32 = 1 << 6;
    /// The bits that change an object's world bounding sphere.
    pub const BOUNDS: u32 = UNCULLED | CUSTOM_BOUNDS;
    /// The bits that choose where an object draws besides its views: the shadow maps it draws
    /// into, and the shaders that read them.
    pub const SHADOWS: u32 = CAST_SHADOWS | RECEIVE_SHADOWS;
    /// Blocks the view on the WebGL2 path: software occlusion culling draws the object's mesh
    /// into a small depth buffer, and hides what lies wholly behind it.
    pub const OCCLUDER: u32 = 1 << 7;
    /// Never blocks the view on the WebGPU path, where GPU occlusion culling otherwise chooses its
    /// occluders among every opaque object by their size on the screen.
    pub const NOT_OCCLUDER: u32 = 1 << 9;
    /// The bits that mark an object for occlusion culling, or opt it out.
    pub const OCCLUSION: u32 = OCCLUDER | NOT_OCCLUDER;
    /// The bits that choose the draw tables an object joins, so a change rebuilds them.
    pub const TABLES: u32 = SHADOWS | OUTLINED;
    /// The bits that [`super::op::SET_FLAGS`] changes. The other bits have operations of their own.
    pub const SETTABLE: u32 = TABLES | BOUNDS | OCCLUSION;
    /// Keeps its world transform current while an ancestor hides it, because the frame reads it
    /// even then, as a view reads its camera's. Set at creation only. Its ancestors stay current
    /// too, since its transform needs theirs.
    pub const TRACKED: u32 = 1 << 8;
    /// The bits that a create command carries.
    pub const CREATE: u32 = 0xFFFF;
}

/// Operation numbers of [`Command`] records (the low byte of [`Command::op`]).
pub mod op {
    /// Creates a reserved object. `a`: parent handle or 0. `b`: mesh id. Bits 8 to 23 of the
    /// operation word: the object's flags.
    pub const CREATE: u32 = 1;
    /// Destroys an object and frees its slot.
    pub const DESTROY: u32 = 2;
    /// Moves an object under a new parent. `a`: parent handle, or 0 for none. `b`: [`KEEP_WORLD`]
    /// keeps the object's place in the world, else 0 keeps its local transform.
    pub const SET_PARENT: u32 = 3;
    /// Sets the mesh id, and the object takes the mesh's bounds again. `a`: mesh id. The object is
    /// recomputed, so write the mesh's local radius and a zero local centre first.
    pub const SET_MESH: u32 = 4;
    /// Sets the material id. `a`: material id.
    pub const SET_MATERIAL: u32 = 5;
    /// Makes an object dynamic (`a` = 1) or static (`a` = 0).
    pub const SET_DYNAMIC: u32 = 6;
    /// Shows (`a` = 1) or hides (`a` = 0) an object and its descendants.
    pub const SET_VISIBLE: u32 = 7;
    /// Sets an object's layer mask. `a`: the mask. Its descendants keep their own.
    pub const SET_LAYERS: u32 = 8;
    /// Changes flags. `a`: the [`super::flags::SETTABLE`] bits to change; other bits are ignored.
    /// `b`: their new values. A change of the [`super::flags::BOUNDS`] bits recomputes the object,
    /// so write its local bounds first.
    pub const SET_FLAGS: u32 = 9;
    /// Sets the render order. `a`: the order's bits as a 32-bit float.
    pub const SET_RENDER_ORDER: u32 = 10;
    /// Skins an object's mesh with an animated instance's joints, or with `a` = 0, stops. `a`: the
    /// animated instance's id plus one. A skinned object has a bounding sphere of its own
    /// ([`super::flags::CUSTOM_BOUNDS`]), which the animation step writes each frame. Stopping
    /// gives the object its mesh's bounds again, so write the mesh's local sphere first.
    pub const SET_SKIN: u32 = 11;
    /// Shapes an object's mesh by its morph targets with a block of morph weights, or with `a` =
    /// 0, stops. `a`: the block's id plus one (see [`crate::morph`]). A morphed object has a
    /// bounding sphere of its own ([`super::flags::CUSTOM_BOUNDS`]), which each frame writes from
    /// its weights. Stopping gives the object its mesh's bounds again, unless it is skinned, so
    /// write the mesh's local sphere first.
    pub const SET_MORPH: u32 = 12;
    /// Sets the threshold bias that picks the object's levels of detail. `a`: the bias's bits as a
    /// 32-bit float, above 0. A bias of 1 picks the levels that the quality settings give, a larger
    /// one draws coarser levels, and a smaller one draws finer levels. A change rebuilds the draw
    /// tables, as the bias is part of the object's bucket.
    pub const SET_LEVEL_BIAS: u32 = 13;
    /// Sets the distances between which the object draws. `a`: the start distance's bits as a
    /// 32-bit float, 0 for none, and `b`: the end distance's, infinite for none. A change rebuilds
    /// the draw tables, as the range decides the object's fade buckets.
    pub const SET_DRAW_RANGE: u32 = 14;
    /// The `b` of [`SET_PARENT`] that keeps the object's place in the world.
    pub const KEEP_WORLD: u32 = 1;
}

/// The parent value of an object with no parent.
pub const NO_PARENT: u32 = u32::MAX;
/// Levels with at least this many objects update as a parallel loop.
pub const PARALLEL_LEVEL_THRESHOLD: u32 = 256;
/// Objects per chunk when a level updates in parallel.
pub const LEVEL_CHUNK: u32 = 128;
/// The work of one object's transform update, counted as the rows of an instance batch's update
/// that take as long on one thread, in the core's benchmarks. The host counts handed-out work in
/// rows.
const NODE_WORK: u32 = 3;
/// The bytes of engine memory that each object's row takes across the storage's arrays, the slot
/// allocator and both world buffers, outside large-world mode, which adds 12.
pub const ROW_BYTES: u32 = 275;
/// Slots at or past this count build the changed bitset as a parallel loop.
const PARALLEL_BITS_THRESHOLD: u32 = 1 << 16;

/// A structural change: 16 bytes, written by TypeScript into a [`CommandRing`]. See the module
/// documentation for the meaning of each field.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Command {
    /// The operation number in the low byte; operation-specific bits above it.
    pub op: u32,
    /// The object's raw handle.
    pub handle: u32,
    /// The first argument.
    pub a: u32,
    /// The second argument.
    pub b: u32,
}

// SAFETY: four `u32` fields in a `repr(C)` struct have no padding, and any bits are valid.
unsafe impl Pod for Command {}

impl Command {
    /// Creates `handle` under `parent` ([`Handle::NONE`] for a root) with a mesh and flags.
    pub const fn create(handle: Handle, parent: Handle, mesh: u32, flags: u32) -> Command {
        Command {
            op: op::CREATE | ((flags & flags::CREATE) << 8),
            handle: handle.raw(),
            a: parent.raw(),
            b: mesh,
        }
    }

    /// Destroys `handle`.
    pub const fn destroy(handle: Handle) -> Command {
        Command {
            op: op::DESTROY,
            handle: handle.raw(),
            a: 0,
            b: 0,
        }
    }

    /// Moves `handle` under `parent` ([`Handle::NONE`] makes it a root). It keeps its local
    /// transform, so its place in the world changes with the new parent.
    pub const fn set_parent(handle: Handle, parent: Handle) -> Command {
        Command {
            op: op::SET_PARENT,
            handle: handle.raw(),
            a: parent.raw(),
            b: 0,
        }
    }

    /// Moves `handle` under `parent` ([`Handle::NONE`] makes it a root), with the local transform
    /// that keeps its place in the world.
    pub const fn set_parent_keeping_world(handle: Handle, parent: Handle) -> Command {
        Command {
            op: op::SET_PARENT,
            handle: handle.raw(),
            a: parent.raw(),
            b: op::KEEP_WORLD,
        }
    }

    /// Sets the mesh id of `handle`.
    pub const fn set_mesh(handle: Handle, mesh: u32) -> Command {
        Command {
            op: op::SET_MESH,
            handle: handle.raw(),
            a: mesh,
            b: 0,
        }
    }

    /// Sets the material id of `handle`.
    pub const fn set_material(handle: Handle, material: u32) -> Command {
        Command {
            op: op::SET_MATERIAL,
            handle: handle.raw(),
            a: material,
            b: 0,
        }
    }

    /// Makes `handle` dynamic or static.
    pub const fn set_dynamic(handle: Handle, dynamic: bool) -> Command {
        Command {
            op: op::SET_DYNAMIC,
            handle: handle.raw(),
            a: dynamic as u32,
            b: 0,
        }
    }

    /// Shows or hides `handle` and its descendants.
    pub const fn set_visible(handle: Handle, visible: bool) -> Command {
        Command {
            op: op::SET_VISIBLE,
            handle: handle.raw(),
            a: visible as u32,
            b: 0,
        }
    }

    /// Sets the layer mask of `handle`.
    pub const fn set_layers(handle: Handle, mask: u32) -> Command {
        Command {
            op: op::SET_LAYERS,
            handle: handle.raw(),
            a: mask,
            b: 0,
        }
    }

    /// Sets the flags of `handle` in `mask` to their values in `values`.
    pub const fn set_flags(handle: Handle, mask: u32, values: u32) -> Command {
        Command {
            op: op::SET_FLAGS,
            handle: handle.raw(),
            a: mask,
            b: values,
        }
    }

    /// Skins the mesh of `handle` with the joints of animated instance `instance`, or with `None`,
    /// stops skinning it.
    pub const fn set_skin(handle: Handle, instance: Option<u32>) -> Command {
        Command {
            op: op::SET_SKIN,
            handle: handle.raw(),
            a: match instance {
                Some(instance) => instance + 1,
                None => 0,
            },
            b: 0,
        }
    }

    /// Shapes the mesh of `handle` by its morph targets with the weights of block `block`, or with
    /// `None`, stops.
    pub const fn set_morph(handle: Handle, block: Option<u32>) -> Command {
        Command {
            op: op::SET_MORPH,
            handle: handle.raw(),
            a: match block {
                Some(block) => block + 1,
                None => 0,
            },
            b: 0,
        }
    }

    /// Sets the render order of `handle`.
    pub const fn set_render_order(handle: Handle, order: f32) -> Command {
        Command {
            op: op::SET_RENDER_ORDER,
            handle: handle.raw(),
            a: order.to_bits(),
            b: 0,
        }
    }

    /// Sets the distances between which `handle` draws, with a fade at each edge.
    pub const fn set_draw_range(handle: Handle, start: f32, end: f32) -> Command {
        Command {
            op: op::SET_DRAW_RANGE,
            handle: handle.raw(),
            a: start.to_bits(),
            b: end.to_bits(),
        }
    }

    /// Sets the threshold bias of `handle` that picks its levels of detail.
    pub const fn set_level_bias(handle: Handle, bias: f32) -> Command {
        Command {
            op: op::SET_LEVEL_BIAS,
            handle: handle.raw(),
            a: bias.to_bits(),
            b: 0,
        }
    }

    /// The operation number: the low byte of the operation word.
    pub const fn opcode(&self) -> u32 {
        self.op & 0xFF
    }

    /// True for a change that keeps the scene's structure, so the renderer updates what it draws
    /// without rebuilding its tables: showing or hiding an object, its layers, a render order, and
    /// flags that leave the object's bounds and the draw tables it joins alone.
    pub const fn keeps_structure(&self) -> bool {
        match self.opcode() {
            op::SET_VISIBLE | op::SET_LAYERS | op::SET_RENDER_ORDER => true,
            op::SET_FLAGS => self.a & (flags::BOUNDS | flags::TABLES) == 0,
            _ => false,
        }
    }
}

/// A command that failed: its position (in the slice, or the ring's sequence number) and the
/// error. The other commands of the batch are still applied.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommandError {
    /// The failing command's index in the slice, or its sequence number in the ring.
    pub index: u32,
    /// Why it failed.
    pub error: CoreError,
}

/// A fixed-capacity ring of [`Command`] records in shared memory.
///
/// TypeScript writes record `write % capacity`, then advances the write index with
/// `Atomics.store`. The ring is full when `write - read` equals the capacity (both indices wrap
/// around at 2^32). [`SceneStorage::apply_ring`] applies every pending record in order and
/// advances the read index.
#[derive(Debug)]
pub struct CommandRing {
    records: Vec<Command>,
    write: AtomicU32,
    read: AtomicU32,
}

impl CommandRing {
    /// A ring with room for `capacity` records, rounded up to a power of two.
    pub fn with_capacity(capacity: u32) -> Self {
        let size = capacity.clamp(1, 1 << 30).next_power_of_two();
        Self {
            records: vec![Command::default(); size as usize],
            write: AtomicU32::new(0),
            read: AtomicU32::new(0),
        }
    }

    /// The number of records the ring holds.
    pub fn capacity(&self) -> u32 {
        self.records.len() as u32
    }

    /// The record array, for TypeScript views. Its address never changes.
    pub fn records(&self) -> &[Command] {
        &self.records
    }

    /// The write index TypeScript advances.
    pub fn write_index(&self) -> &AtomicU32 {
        &self.write
    }

    /// The read index the core advances.
    pub fn read_index(&self) -> &AtomicU32 {
        &self.read
    }

    /// The number of records written but not applied.
    pub fn pending(&self) -> u32 {
        self.write
            .load(Ordering::Acquire)
            .wrapping_sub(self.read.load(Ordering::Acquire))
    }

    /// Appends a record, as TypeScript does. Fails with [`CoreError::CapacityExceeded`] when
    /// the ring is full.
    pub fn push(&mut self, command: Command) -> Result<(), CoreError> {
        if self.pending() >= self.capacity() {
            return Err(CoreError::CapacityExceeded {
                resource: Resource::Commands,
                capacity: self.capacity(),
            });
        }
        let write = self.write.load(Ordering::Relaxed);
        let mask = self.capacity() - 1;
        self.records[(write & mask) as usize] = command;
        self.write.store(write.wrapping_add(1), Ordering::Release);
        Ok(())
    }
}

/// One level of the hierarchy order: `order[start..end]`, dynamic objects in
/// `order[start..dynamic_end]`.
#[derive(Clone, Copy, Debug, Default)]
struct Level {
    start: u32,
    dynamic_end: u32,
    end: u32,
}

/// The context of a transform update of `$scene`'s current frame, which writes frame parity
/// `$parity`'s buffer. It borrows the scene field by field, so the caller can still use the
/// scene's other fields, such as the late update's bitset, while the context lives.
macro_rules! update_context {
    ($scene:expr, $parity:expr) => {
        UpdateContext {
            frame: $scene.frame,
            order: &$scene.order,
            positions: &$scene.positions,
            position_cells: &$scene.position_cells,
            rotations: &$scene.rotations,
            scales: &$scene.scales,
            local_radii: &$scene.local_radii,
            local_centers: &$scene.local_centers,
            parents: &$scene.parents,
            flags: &$scene.flags,
            dirty: $scene.dirty.words(),
            changed_frames: SharedMut::new(&mut $scene.changed_frames),
            rows_changed: SharedMut::new($scene.rows_changed.words_mut()),
            mirrored: SharedMut::new($scene.mirrored.words_mut()),
            mirror_changed: &$scene.mirror_changed,
            out: $scene.world[$parity].ptrs(),
            previous: $scene.world[$parity ^ 1].ptrs(),
            cells: &$scene.cells,
            cell_coords: $scene.table.all_coords(),
            origin_only: $scene.table.origin_only(),
            moved: SharedMut::new($scene.moved.words_mut()),
            moved_any: &$scene.moved_any,
            tracked: $scene.tracked.words(),
        }
    };
}

/// Scene objects, stored as one array per field and indexed by slot. See the module
/// documentation.
pub struct SceneStorage {
    slots: SlotAllocator,
    created: Bitset,
    positions: Vec<f32>,
    /// The whole cells of each position, 3 per slot, in large-world mode; empty without it.
    position_cells: Vec<i32>,
    rotations: Vec<f32>,
    scales: Vec<f32>,
    local_radii: Vec<f32>,
    /// The centre of each object's local bounding sphere, 3 floats per slot: its mesh's, or its
    /// own with [`flags::CUSTOM_BOUNDS`].
    local_centers: Vec<f32>,
    render_orders: Vec<f32>,
    /// The threshold bias that picks each object's levels of detail, 1 for none.
    level_biases: Vec<f32>,
    /// The distances at which each object draws: its start distance and its end distance, two
    /// floats per slot, 0 and infinity for none.
    draw_ranges: Vec<f32>,
    parents: Vec<u32>,
    flags: Vec<u32>,
    meshes: Vec<u32>,
    materials: Vec<u32>,
    /// The animated instance that skins each object's mesh, plus one, or 0 for none.
    skins: Vec<u32>,
    /// The morph weight block that shapes each object's mesh, plus one, or 0 for none.
    morphs: Vec<u32>,
    layers: Vec<u32>,
    /// The number of created objects whose layer mask is not the default one.
    custom_layers: u32,
    cells: Vec<u32>,
    /// The cells in use by scene objects and instance rows.
    table: CellTable,
    /// Objects whose cell changed in the current level's loop, and whether there are any.
    moved: Bitset,
    moved_any: AtomicBool,
    /// Objects whose cell the last update changed, and whether there are any.
    crossed: Bitset,
    crossed_any: bool,
    depths: Vec<u32>,
    dirty: Bitset,
    /// Objects with at least one child, rebuilt with the hierarchy order.
    branches: Bitset,
    /// Objects that keep updating below a hidden ancestor: the [`flags::TRACKED`] ones and their
    /// ancestors, rebuilt with the hierarchy order.
    tracked: Bitset,
    /// Objects that the late update recomputes: the moved ones, then the ones below them.
    late: Bitset,
    world: [WorldArrays; 2],
    /// World buffers that a growth replaced, each with the frame from which no reader holds them.
    retired: Vec<(u32, [WorldArrays; 2])>,
    changed_frames: Vec<u32>,
    changed: Bitset,
    /// The slots whose world row differs from the row this frame parity held before the update,
    /// cleared at the start of each transform update. Unlike `changed`, this leaves out an object
    /// that was recomputed but holds its pose, which is what the still-camera comparison reads.
    rows_changed: Bitset,
    /// The slots whose world transform mirrors their mesh: its 3 x 3 part has a negative
    /// determinant.
    mirrored: Bitset,
    /// Set when an update changed any slot's mirror bit, until [`Self::take_mirror_changed`].
    mirror_changed: AtomicBool,
    dead_pending: Bitset,
    dead_pending_any: bool,
    order: Vec<u32>,
    levels: Vec<Level>,
    level_count: usize,
    order_dirty: bool,
    /// True once a command that changes the structure applied, until
    /// [`Self::take_structure_changed`].
    structure_changed: bool,
    /// Counts the commands that changed the structure, so readers that do not take the flag can
    /// tell a change apart.
    structure_epoch: u32,
    /// Counts the commands that may have changed which objects show: a visibility change, a layer
    /// change, or a structural change. Readers compare it with the value they last read, so they
    /// can follow these changes without taking a flag from each other.
    presence_epoch: u32,
    child_offsets: Vec<u32>,
    child_list: Vec<u32>,
    frame: u32,
    /// Counts the transform updates that wrote world output, so readers can tell whether the
    /// world arrays changed since they last read them.
    world_version: u32,
    /// The layers of the overlays (see [`Self::set_overlay_layers`]).
    overlay_layers: u32,
}

impl SceneStorage {
    /// Storage for up to `capacity` objects, until [`SceneStorage::try_grow`] raises it.
    ///
    /// # Panics
    /// When `capacity` is over [`crate::handle::MAX_SLOTS`].
    #[optimize(size)]
    pub fn with_capacity(capacity: u32) -> Self {
        let slots = SlotAllocator::with_capacity(capacity);
        let rows = capacity as usize + 1;
        let mut rotations = vec![0.0; rows * 4];
        for q in rotations.as_chunks_mut::<4>().0 {
            *q = IDENTITY_ROTATION;
        }
        Self {
            slots,
            created: Bitset::new(rows as u32),
            positions: vec![0.0; rows * 3],
            position_cells: Vec::new(),
            rotations,
            scales: vec![1.0; rows * 3],
            local_radii: vec![0.0; rows],
            local_centers: vec![0.0; rows * 3],
            render_orders: vec![0.0; rows],
            level_biases: vec![1.0; rows],
            draw_ranges: {
                let mut ranges = vec![0.0; rows * 2];
                for end in ranges.iter_mut().skip(1).step_by(2) {
                    *end = f32::INFINITY;
                }
                ranges
            },
            parents: vec![NO_PARENT; rows],
            flags: vec![0; rows],
            meshes: vec![0; rows],
            materials: vec![0; rows],
            skins: vec![0; rows],
            morphs: vec![0; rows],
            layers: vec![DEFAULT_LAYERS; rows],
            custom_layers: 0,
            cells: vec![ORIGIN_CELL; rows],
            table: CellTable::new(),
            moved: Bitset::new(rows as u32),
            moved_any: AtomicBool::new(false),
            crossed: Bitset::new(rows as u32),
            crossed_any: false,
            depths: vec![0; rows],
            dirty: Bitset::new(rows as u32),
            branches: Bitset::new(rows as u32),
            tracked: Bitset::new(rows as u32),
            late: Bitset::new(rows as u32),
            world: [WorldArrays::new(rows, false), WorldArrays::new(rows, false)],
            retired: Vec::new(),
            changed_frames: vec![0; rows],
            changed: Bitset::new(rows as u32),
            rows_changed: Bitset::new(rows as u32),
            mirrored: Bitset::new(rows as u32),
            mirror_changed: AtomicBool::new(false),
            dead_pending: Bitset::new(rows as u32),
            dead_pending_any: false,
            order: vec![0; rows],
            levels: vec![Level::default(); rows + 1],
            level_count: 0,
            order_dirty: false,
            structure_changed: false,
            structure_epoch: 0,
            presence_epoch: 0,
            child_offsets: vec![0; rows],
            child_list: vec![0; rows],
            frame: 0,
            world_version: 0,
            overlay_layers: 0,
        }
    }

    /// Storage as [`SceneStorage::with_capacity`] makes it, in large-world mode: each position
    /// holds a whole number of cells besides its 32-bit part (see the module documentation).
    pub fn with_large_world(capacity: u32) -> Self {
        let mut scene = Self::with_capacity(capacity);
        scene.position_cells = vec![0; (capacity as usize + 1) * 3];
        scene
    }

    /// True in large-world mode.
    pub fn is_large_world(&self) -> bool {
        !self.position_cells.is_empty()
    }

    /// The whole cells of each position, 3 per slot, in large-world mode; empty without it. A
    /// position is these cells times [`cells::CELL_SIZE`] plus its 32-bit part.
    pub fn position_cells(&self) -> &[i32] {
        &self.position_cells
    }

    /// The whole cells of each position, for direct writes.
    pub fn position_cells_mut(&mut self) -> &mut [i32] {
        &mut self.position_cells
    }

    /// The number of objects the storage holds.
    pub fn capacity(&self) -> u32 {
        self.slots.capacity()
    }

    /// Adds the bytes of each array that the storage owns to the memory register: its rows, its
    /// world output, its slot allocator, its cell table and its level table.
    #[optimize(size)]
    pub fn account(&self, register: &mut MemoryRegister) {
        let mut scene = MemoryUse::default();
        for array in [
            self.slots.memory_use(),
            self.created.memory_use(),
            vec_bytes(&self.positions),
            vec_bytes(&self.position_cells),
            vec_bytes(&self.rotations),
            vec_bytes(&self.scales),
            vec_bytes(&self.local_radii),
            vec_bytes(&self.local_centers),
            vec_bytes(&self.render_orders),
            vec_bytes(&self.level_biases),
            vec_bytes(&self.draw_ranges),
            vec_bytes(&self.parents),
            vec_bytes(&self.flags),
            vec_bytes(&self.meshes),
            vec_bytes(&self.materials),
            vec_bytes(&self.skins),
            vec_bytes(&self.morphs),
            vec_bytes(&self.layers),
            vec_bytes(&self.cells),
            self.moved.memory_use(),
            self.crossed.memory_use(),
            vec_bytes(&self.depths),
            self.dirty.memory_use(),
            self.branches.memory_use(),
            self.tracked.memory_use(),
            self.late.memory_use(),
            self.world[0].memory_use(),
            self.world[1].memory_use(),
            vec_bytes(&self.changed_frames),
            self.changed.memory_use(),
            self.rows_changed.memory_use(),
            self.mirrored.memory_use(),
            self.dead_pending.memory_use(),
            vec_bytes(&self.order),
            vec_bytes(&self.child_offsets),
            vec_bytes(&self.child_list),
        ] {
            scene.add(array);
        }
        for (_, worlds) in &self.retired {
            scene.add(worlds[0].memory_use());
            scene.add(worlds[1].memory_use());
        }
        register.add(area::SCENE, scene);
        register.add(area::CELLS, self.table.memory_use());
        register.add(area::LEVELS, vec_bytes(&self.levels));
    }

    /// Raises the number of objects the storage holds to `capacity`, keeping every object, handle
    /// and pending change. Every array moves, so views of them must be made again. The world
    /// buffers move to new arrays, and the old ones stay allocated until two frames have begun,
    /// because the thread that draws can still be reading the last frame's rows from them. Fails
    /// with [`CoreError::OutOfMemory`] when memory cannot grow for the new rows, and the storage
    /// is then unchanged. A `capacity` no larger than the current one does nothing.
    ///
    /// # Panics
    /// When `capacity` is over [`crate::handle::MAX_SLOTS`].
    #[optimize(size)]
    pub fn try_grow(&mut self, capacity: u32) -> Result<(), CoreError> {
        let old = self.capacity();
        if capacity <= old {
            return Ok(());
        }
        let rows = capacity as usize + 1;
        let out_of_memory = |_| CoreError::OutOfMemory {
            bytes: (capacity - old).saturating_mul(ROW_BYTES),
        };
        // Every allocation comes first, so a failure leaves each array as it was.
        let world = [
            self.world[0].try_grown(rows).map_err(out_of_memory)?,
            self.world[1].try_grown(rows).map_err(out_of_memory)?,
        ];
        self.retired.try_reserve(1).map_err(out_of_memory)?;
        self.reserve_rows(capacity).map_err(out_of_memory)?;

        self.slots.grow(capacity);
        for bits in [
            &mut self.created,
            &mut self.moved,
            &mut self.crossed,
            &mut self.dirty,
            &mut self.branches,
            &mut self.tracked,
            &mut self.late,
            &mut self.changed,
            &mut self.rows_changed,
            &mut self.mirrored,
            &mut self.dead_pending,
        ] {
            bits.grow(rows as u32);
        }
        self.positions.resize(rows * 3, 0.0);
        if self.is_large_world() {
            self.position_cells.resize(rows * 3, 0);
        }
        self.rotations.resize(rows * 4, 0.0);
        for q in &mut self.rotations.as_chunks_mut::<4>().0[old as usize + 1..] {
            *q = IDENTITY_ROTATION;
        }
        self.scales.resize(rows * 3, 1.0);
        self.local_radii.resize(rows, 0.0);
        self.local_centers.resize(rows * 3, 0.0);
        self.render_orders.resize(rows, 0.0);
        self.level_biases.resize(rows, 1.0);
        let old_ranges = self.draw_ranges.len();
        self.draw_ranges.resize(rows * 2, 0.0);
        for end in self.draw_ranges[old_ranges + 1..].iter_mut().step_by(2) {
            *end = f32::INFINITY;
        }
        self.parents.resize(rows, NO_PARENT);
        for zeros in [
            &mut self.flags,
            &mut self.meshes,
            &mut self.materials,
            &mut self.skins,
            &mut self.morphs,
            &mut self.depths,
            &mut self.changed_frames,
            &mut self.order,
            &mut self.child_offsets,
            &mut self.child_list,
        ] {
            zeros.resize(rows, 0);
        }
        self.layers.resize(rows, DEFAULT_LAYERS);
        self.cells.resize(rows, ORIGIN_CELL);
        self.levels.resize(rows + 1, Level::default());
        let free_at = crate::frames::next_frame(crate::frames::next_frame(self.frame));
        let old_world = std::mem::replace(&mut self.world, world);
        self.retired.push((free_at, old_world));
        self.order_dirty = true;
        self.structure_changed = true;
        self.structure_epoch = self.structure_epoch.wrapping_add(1);
        self.presence_epoch = self.presence_epoch.wrapping_add(1);
        Ok(())
    }

    /// Makes room in every array for `capacity` objects, without changing any length.
    fn reserve_rows(&mut self, capacity: u32) -> Result<(), TryReserveError> {
        let rows = capacity as usize + 1;
        self.slots.try_reserve(capacity)?;
        for bits in [
            &mut self.created,
            &mut self.moved,
            &mut self.crossed,
            &mut self.dirty,
            &mut self.branches,
            &mut self.tracked,
            &mut self.late,
            &mut self.changed,
            &mut self.rows_changed,
            &mut self.dead_pending,
        ] {
            bits.try_reserve(rows as u32)?;
        }
        for (floats, per_row) in [
            (&mut self.positions, 3),
            (&mut self.rotations, 4),
            (&mut self.scales, 3),
            (&mut self.local_radii, 1),
            (&mut self.local_centers, 3),
            (&mut self.render_orders, 1),
            (&mut self.level_biases, 1),
            (&mut self.draw_ranges, 2),
        ] {
            reserve_len(floats, rows * per_row)?;
        }
        if self.is_large_world() {
            reserve_len(&mut self.position_cells, rows * 3)?;
        }
        for words in [
            &mut self.parents,
            &mut self.flags,
            &mut self.meshes,
            &mut self.materials,
            &mut self.skins,
            &mut self.morphs,
            &mut self.layers,
            &mut self.cells,
            &mut self.depths,
            &mut self.changed_frames,
            &mut self.order,
            &mut self.child_offsets,
            &mut self.child_list,
        ] {
            reserve_len(words, rows)?;
        }
        reserve_len(&mut self.levels, rows + 1)
    }

    /// The slot allocator: liveness, generations and destroyed frames.
    pub fn slots(&self) -> &SlotAllocator {
        &self.slots
    }

    /// Reserves a slot for a new object. Write its position, rotation, scale and local radius,
    /// then queue its [`op::CREATE`] command.
    pub fn reserve(&mut self) -> Result<Handle, CoreError> {
        self.slots.reserve()
    }

    /// Reserves `out.len()` slots at once and writes their handles' raw values into `out`, as
    /// [`SceneStorage::reserve`] would one by one. Fails with [`CoreError::CapacityExceeded`]
    /// before it reserves any when the free slots are too few.
    pub fn reserve_many(&mut self, out: &mut [u32]) -> Result<(), CoreError> {
        let free = self.slots.capacity() - self.slots.live_count();
        if out.len() > free as usize {
            return Err(CoreError::CapacityExceeded {
                resource: Resource::Slots,
                capacity: self.slots.capacity(),
            });
        }
        for raw in out {
            *raw = self.slots.reserve()?.raw();
        }
        Ok(())
    }

    /// The slot of a live handle.
    pub fn resolve(&self, handle: Handle) -> Result<u32, CoreError> {
        self.slots.resolve(handle)
    }

    /// True when the object's create command has been applied and it was not destroyed since.
    pub fn is_created(&self, handle: Handle) -> bool {
        self.slots
            .resolve(handle)
            .is_ok_and(|slot| self.created.get(slot))
    }

    /// The current frame: the one the last [`SceneStorage::begin_frame`] started.
    pub fn frame(&self) -> u32 {
        self.frame
    }

    /// A number that changes with each transform update that writes world output: every
    /// [`SceneStorage::update_transforms`], and each [`SceneStorage::update_late_transforms`] that
    /// moved an object. A reader that saw the same number and frame reads the same world output.
    pub fn world_version(&self) -> u32 {
        self.world_version
    }

    /// The world buffer the current frame writes: `frame & 1`.
    pub fn parity(&self) -> usize {
        (self.frame & 1) as usize
    }

    /// Positions, 3 floats per slot.
    pub fn positions(&self) -> &[f32] {
        &self.positions
    }

    /// Positions, for direct writes. Mark static objects dirty after writing.
    pub fn positions_mut(&mut self) -> &mut [f32] {
        &mut self.positions
    }

    /// Rotations as quaternions `(x, y, z, w)`, 4 floats per slot.
    pub fn rotations(&self) -> &[f32] {
        &self.rotations
    }

    /// Rotations, for direct writes. Mark static objects dirty after writing.
    pub fn rotations_mut(&mut self) -> &mut [f32] {
        &mut self.rotations
    }

    /// Scales, 3 floats per slot.
    pub fn scales(&self) -> &[f32] {
        &self.scales
    }

    /// Scales, for direct writes. Mark static objects dirty after writing.
    pub fn scales_mut(&mut self) -> &mut [f32] {
        &mut self.scales
    }

    /// Local bounding radii of each object's mesh, centred on its origin.
    pub fn local_radii(&self) -> &[f32] {
        &self.local_radii
    }

    /// Local bounding radii, for direct writes. Mark static objects dirty after writing.
    pub fn local_radii_mut(&mut self) -> &mut [f32] {
        &mut self.local_radii
    }

    /// The centres of objects' local bounding spheres, 3 floats per slot, which culling moves by
    /// each object's world matrix.
    pub fn local_centers(&self) -> &[f32] {
        &self.local_centers
    }

    /// Local bounding sphere centres, for direct writes. Mark static objects dirty after writing.
    pub fn local_centers_mut(&mut self) -> &mut [f32] {
        &mut self.local_centers
    }

    /// Render orders, one per slot: 0 unless [`op::SET_RENDER_ORDER`] set one.
    pub fn render_orders(&self) -> &[f32] {
        &self.render_orders
    }

    /// The threshold bias that picks each object's levels of detail, one per slot: 1 unless
    /// [`op::SET_LEVEL_BIAS`] set one.
    pub fn level_biases(&self) -> &[f32] {
        &self.level_biases
    }

    /// The distance range of each object, two floats per slot: the start distance and the end
    /// distance, 0 and infinity unless [`op::SET_DRAW_RANGE`] set them.
    pub fn draw_ranges(&self) -> &[f32] {
        &self.draw_ranges
    }

    /// True when any object's draw range departs from every distance, 0 to infinity, which is
    /// what a slot holds until [`op::SET_DRAW_RANGE`] writes it.
    pub fn any_draw_range(&self) -> bool {
        self.draw_ranges
            .as_chunks::<2>()
            .0
            .iter()
            .any(|range| range[0] > 0.0 || range[1].is_finite())
    }

    /// Parent slots, [`NO_PARENT`] for roots.
    pub fn parents(&self) -> &[u32] {
        &self.parents
    }

    /// Flags words (see [`flags`]).
    pub fn flags(&self) -> &[u32] {
        &self.flags
    }

    /// Mesh ids.
    pub fn meshes(&self) -> &[u32] {
        &self.meshes
    }

    /// Material ids.
    pub fn materials(&self) -> &[u32] {
        &self.materials
    }

    /// The animated instance that skins each slot's mesh, plus one, or 0 for a mesh that no
    /// instance skins.
    pub fn skins(&self) -> &[u32] {
        &self.skins
    }

    /// The morph weight block that shapes each slot's mesh, plus one, or 0 for a mesh that none
    /// shapes.
    pub fn morphs(&self) -> &[u32] {
        &self.morphs
    }

    /// True while the object in slot `s` has bounds that a frame step writes: it is skinned or
    /// morphed.
    fn posed(&self, s: usize) -> bool {
        self.skins[s] != 0 || self.morphs[s] != 0
    }

    /// Writes the bounding sphere of slot `slot`'s own bounds, in the object's space, and marks
    /// the object so the next transform update moves the sphere into the world. The animation step
    /// writes skinned objects' spheres this way.
    pub fn set_local_sphere(&mut self, slot: u32, center: [f32; 3], radius: f32) {
        let s = slot as usize;
        self.local_centers[s * 3..s * 3 + 3].copy_from_slice(&center);
        self.local_radii[s] = radius;
        self.dirty.set(slot);
    }

    /// Layer masks (see [`crate::layers`]).
    pub fn layers(&self) -> &[u32] {
        &self.layers
    }

    /// The mask that every object has, when no object has a mask other than
    /// [`DEFAULT_LAYERS`]. Culling then needs no test per object.
    pub fn common_layers(&self) -> Option<u32> {
        (self.custom_layers == 0).then_some(DEFAULT_LAYERS)
    }

    /// Each object's cell, as an index into [`SceneStorage::cell_table`]. Valid after an update.
    pub fn cells(&self) -> &[u32] {
        &self.cells
    }

    /// True when the frame's updates moved the object in `slot` into another cell. Its matrix and
    /// sphere of the frame before are relative to the cell that it left, so an object that moved
    /// by whole cells has the same matrix and sphere in both frames.
    pub fn changed_cell(&self, slot: u32) -> bool {
        self.crossed_any && self.crossed.get(slot)
    }

    /// The cells in use by scene objects and instance rows.
    pub fn cell_table(&self) -> &CellTable {
        &self.table
    }

    /// The cell table, for the instance batches' update, which moves rows between cells.
    pub fn cell_table_mut(&mut self) -> &mut CellTable {
        &mut self.table
    }

    /// Where the object in `slot` is in frame parity `parity`'s buffer: its cell, and its world
    /// translation relative to the cell's center.
    pub fn cell_position(&self, slot: u32, parity: usize) -> CellPosition {
        let m = self.world(parity).matrix(slot as usize);
        CellPosition {
            cell: self.table.coords(self.cells[slot as usize]),
            local: [m[3], m[7], m[11]],
        }
    }

    /// Hierarchy depths: 0 for roots. Valid after an update.
    pub fn depths(&self) -> &[u32] {
        &self.depths
    }

    /// The dirty bitset. Setters set bits; TypeScript may set bits through a view; the update
    /// clears them.
    pub fn dirty(&self) -> &Bitset {
        &self.dirty
    }

    /// The dirty bitset, for setting bits directly.
    pub fn dirty_mut(&mut self) -> &mut Bitset {
        &mut self.dirty
    }

    /// The world output of frame parity `parity` (0 or 1).
    pub fn world(&self, parity: usize) -> &WorldArrays {
        &self.world[parity & 1]
    }

    /// The world output of the current frame.
    pub fn current_world(&self) -> &WorldArrays {
        &self.world[self.parity()]
    }

    /// The frame in which each slot's world matrix last changed.
    pub fn changed_frames(&self) -> &[u32] {
        &self.changed_frames
    }

    /// The slots whose world matrix changed in the last update, including objects destroyed in
    /// that frame. Its runs are the upload ranges.
    pub fn changed(&self) -> &Bitset {
        &self.changed
    }

    /// The slots whose world row differs from the row their parity held before the last update.
    /// Unlike [`SceneStorage::changed`], this leaves out an object that a dynamic update
    /// recomputed but that holds its pose, which the still-camera comparison reads.
    pub fn rows_changed(&self) -> &Bitset {
        &self.rows_changed
    }

    /// True when the last update wrote another world row for an object that the scene's own views
    /// draw. With an overlay in the scene, that leaves out the overlays' objects, and the objects
    /// without a mesh, such as a group of them or an overlay's camera: a view that one of those
    /// moves changes its own values or the rows of the objects under it.
    pub fn scene_rows_changed(&self) -> bool {
        if self.overlay_layers == 0 {
            return self.rows_changed.any();
        }
        self.rows_changed
            .iter_ones()
            .map(|slot| slot as usize)
            .any(|slot| self.meshes[slot] != 0 && !self.in_overlay(slot))
    }

    /// True when the last update wrote another world row for an object of an overlay.
    pub fn overlay_rows_changed(&self) -> bool {
        self.overlay_layers != 0
            && self
                .rows_changed
                .iter_ones()
                .any(|slot| self.in_overlay(slot as usize))
    }

    /// The layers of the overlays, each of which draws the objects on its layers after the scene's
    /// picture is finished. 0 while the scene has none.
    pub fn overlay_layers(&self) -> u32 {
        self.overlay_layers
    }

    /// Sets the layers of every overlay together. An object on one of them draws in the overlay
    /// alone, so a change moves objects between the renderer's tables, as a change of structure
    /// does.
    pub fn set_overlay_layers(&mut self, mask: u32) {
        if std::mem::replace(&mut self.overlay_layers, mask) != mask {
            self.note_structure_change();
        }
    }

    /// True when the object in `slot` belongs to an overlay, so no view of the scene draws it.
    pub fn in_overlay(&self, slot: usize) -> bool {
        shares_layer(self.layers[slot], self.overlay_layers)
    }

    /// The slots whose world transform mirrors their mesh: the determinant of its 3 x 3 part is
    /// negative, so each triangle's winding on the screen reverses.
    pub fn mirrored(&self) -> &Bitset {
        &self.mirrored
    }

    /// True when a transform update changed any slot's mirror bit since the last call.
    pub fn take_mirror_changed(&mut self) -> bool {
        std::mem::take(self.mirror_changed.get_mut())
    }

    /// Writes a position and marks the object dirty.
    pub fn set_position(&mut self, handle: Handle, position: [f32; 3]) -> Result<(), CoreError> {
        self.set_position64(handle, position.map(f64::from))
    }

    /// Writes a 64-bit position and marks the object dirty. In large-world mode it keeps its
    /// precision at any distance; without the mode it rounds to 32 bits.
    pub fn set_position64(&mut self, handle: Handle, position: [f64; 3]) -> Result<(), CoreError> {
        let slot = self.slots.resolve(handle)?;
        self.store_position(slot as usize, position);
        self.dirty.set(slot);
        Ok(())
    }

    /// The position of the object in `slot` relative to its parent, in 64-bit floats.
    pub fn position64(&self, slot: u32) -> [f64; 3] {
        let s = slot as usize;
        let p = [
            self.positions[s * 3],
            self.positions[s * 3 + 1],
            self.positions[s * 3 + 2],
        ];
        let whole = whole_cells(&self.position_cells, s);
        std::array::from_fn(|k| f64::from(whole[k]) * f64::from(CELL_SIZE) + f64::from(p[k]))
    }

    /// Stores a position in row `s`: split into whole cells and a 32-bit rest in large-world mode,
    /// or rounded to 32 bits without it.
    fn store_position(&mut self, s: usize, position: [f64; 3]) {
        let local = if self.is_large_world() {
            let (cell, local) = cells::split64(position);
            self.position_cells[s * 3..s * 3 + 3].copy_from_slice(&cell);
            local
        } else {
            position.map(|v| v as f32)
        };
        self.positions[s * 3..s * 3 + 3].copy_from_slice(&local);
    }

    /// Writes a rotation quaternion `(x, y, z, w)` and marks the object dirty.
    pub fn set_rotation(&mut self, handle: Handle, rotation: [f32; 4]) -> Result<(), CoreError> {
        let slot = self.slots.resolve(handle)? as usize;
        self.rotations[slot * 4..slot * 4 + 4].copy_from_slice(&rotation);
        self.dirty.set(slot as u32);
        Ok(())
    }

    /// Writes a scale and marks the object dirty.
    pub fn set_scale(&mut self, handle: Handle, scale: [f32; 3]) -> Result<(), CoreError> {
        let slot = self.slots.resolve(handle)? as usize;
        self.scales[slot * 3..slot * 3 + 3].copy_from_slice(&scale);
        self.dirty.set(slot as u32);
        Ok(())
    }

    /// Writes the mesh's local bounding radius and marks the object dirty.
    pub fn set_local_radius(&mut self, handle: Handle, radius: f32) -> Result<(), CoreError> {
        let slot = self.slots.resolve(handle)?;
        self.local_radii[slot as usize] = radius;
        self.dirty.set(slot);
        Ok(())
    }

    /// Marks an object dirty, so a static object is recomputed in the next update.
    pub fn mark_dirty(&mut self, handle: Handle) -> Result<(), CoreError> {
        let slot = self.slots.resolve(handle)?;
        self.dirty.set(slot);
        Ok(())
    }

    /// The world matrix of an object in the current frame's buffer, relative to the center of the
    /// object's cell.
    pub fn world_matrix(&self, handle: Handle) -> Result<Affine, CoreError> {
        let slot = self.slots.resolve(handle)?;
        Ok(*self.current_world().matrix(slot as usize))
    }

    /// The world matrix of an object in the current frame's buffer, with its translation relative
    /// to the origin in 64-bit floats. An object below a hidden parent may have an old row, as
    /// the update leaves it alone, so its matrix comes from the local transforms of the object
    /// and its ancestors as they are now.
    pub fn absolute_world_matrix(&self, handle: Handle) -> Result<[f64; 12], CoreError> {
        let slot = self.slots.resolve(handle)?;
        let parent = self.parents[slot as usize];
        if parent != NO_PARENT
            && self.current_world().radii()[parent as usize] == HIDDEN_RADIUS
            && !self.tracked.get(slot)
        {
            return Ok(self.world_matrix64(slot));
        }
        let position = self.cell_position(slot, self.parity()).absolute();
        let mut matrix = self.current_world().matrix(slot as usize).map(f64::from);
        (matrix[3], matrix[7], matrix[11]) = (position[0], position[1], position[2]);
        Ok(matrix)
    }

    /// The world bounding sphere of the object `handle`, as the last transform update placed it:
    /// its center from the origin in 64-bit floats, and its radius. The radius is
    /// [`UNBOUNDED_RADIUS`] for an object that culling keeps everywhere, and [`HIDDEN_RADIUS`] for
    /// a hidden one.
    pub fn absolute_sphere(&self, handle: Handle) -> Result<([f64; 3], f32), CoreError> {
        let slot = self.slots.resolve(handle)? as usize;
        let [x, y, z, radius] = self.current_world().sphere(slot);
        let at = CellPosition {
            cell: self.table.coords(self.cells[slot]),
            local: [x, y, z],
        };
        Ok((at.absolute(), radius))
    }

    /// Starts frame `frame`. Frames must advance by one; after a gap, every object is recomputed
    /// in this frame. Calling it again for the same frame does nothing.
    pub fn begin_frame(&mut self, frame: u32) {
        if frame == self.frame {
            return;
        }
        let gap = frame != crate::frames::next_frame(self.frame);
        free_retired(&mut self.retired, frame);
        if gap {
            // The other buffer may have missed changes, so rebuild both from scratch.
            for (d, c) in self.dirty.words_mut().iter_mut().zip(self.created.words()) {
                *d |= c;
            }
        }
        self.frame = frame;
        // Rows destroyed last frame are hidden in this frame's buffer too. After a gap this
        // frame may reuse the buffer they were hidden in, so they stay pending for the next one.
        if self.dead_pending_any {
            let parity = self.parity();
            for slot in self.dead_pending.iter_ones() {
                self.world[parity].hide_row(slot as usize);
            }
            if !gap {
                self.dead_pending.clear_all();
                self.dead_pending_any = false;
            }
        }
    }

    /// Starts frame `frame` (see [`SceneStorage::begin_frame`]) and applies a batch of commands
    /// in order. A command that fails is skipped; the rest still apply, and the first failure is
    /// returned.
    pub fn apply_commands(&mut self, commands: &[Command], frame: u32) -> Result<(), CommandError> {
        self.apply_sequence(commands, frame, 0)
    }

    /// Starts frame `frame` and applies every pending record of `ring`, then advances its read
    /// index. Errors carry the failing record's sequence number.
    pub fn apply_ring(&mut self, ring: &CommandRing, frame: u32) -> Result<(), CommandError> {
        let read = ring.read.load(Ordering::Acquire);
        let pending = ring.pending().min(ring.capacity());
        let mask = ring.capacity() - 1;
        let first = (read & mask) as usize;
        let head = pending.min(ring.capacity() - first as u32) as usize;
        let tail = pending as usize - head;
        let a = self.apply_sequence(&ring.records[first..first + head], frame, read);
        let b = self.apply_sequence(&ring.records[..tail], frame, read.wrapping_add(head as u32));
        ring.read
            .store(read.wrapping_add(pending), Ordering::Release);
        a.and(b)
    }

    fn apply_sequence(
        &mut self,
        commands: &[Command],
        frame: u32,
        first_index: u32,
    ) -> Result<(), CommandError> {
        self.begin_frame(frame);
        let mut first_error = None;
        let mut orphans_possible = false;
        for (i, command) in commands.iter().enumerate() {
            if !command.keeps_structure() {
                self.note_structure_change();
            }
            match self.apply_one(command, &mut orphans_possible) {
                Ok(()) => {}
                Err(error) => {
                    first_error.get_or_insert(CommandError {
                        index: first_index.wrapping_add(i as u32),
                        error,
                    });
                }
            }
        }
        if orphans_possible {
            // Children of destroyed objects become roots before any slot can be reused.
            for slot in self.created.iter_ones() {
                let parent = self.parents[slot as usize];
                if parent != NO_PARENT && !self.created.get(parent) {
                    self.parents[slot as usize] = NO_PARENT;
                    self.dirty.set(slot);
                }
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    /// Marks the scene's structure as changed, for the readers of the flag and of both epochs.
    fn note_structure_change(&mut self) {
        self.structure_changed = true;
        self.structure_epoch = self.structure_epoch.wrapping_add(1);
        self.presence_epoch = self.presence_epoch.wrapping_add(1);
    }

    /// True when a command that changes the scene's structure applied since the last call: any
    /// command but a visibility change, or a layer change that leaves the object in the scene's
    /// views or in its overlay. The renderer then rebuilds its tables.
    pub fn take_structure_changed(&mut self) -> bool {
        std::mem::take(&mut self.structure_changed)
    }

    /// A number that changes with every applied command that changes the structure, as
    /// [`Self::take_structure_changed`] counts them. Readers compare it with the value they last
    /// saw, so several readers can follow changes without taking the flag from each other.
    pub fn structure_epoch(&self) -> u32 {
        self.structure_epoch
    }

    /// A number that changes with every applied command that may change which objects show: a
    /// visibility change, a layer change, or a structural change. Readers compare it with the
    /// value they last saw, so several readers can follow these changes without taking a flag
    /// from each other.
    pub fn presence_epoch(&self) -> u32 {
        self.presence_epoch
    }

    /// The slots whose objects are created and not destroyed.
    pub fn created(&self) -> &Bitset {
        &self.created
    }

    /// The slot of a handle whose create command has been applied.
    fn created_slot(&self, raw: u32) -> Result<u32, CoreError> {
        let slot = self.slots.resolve(Handle::from_raw(raw))?;
        if self.created.get(slot) {
            Ok(slot)
        } else {
            Err(CoreError::NotCreated { slot })
        }
    }

    /// The parent slot named by a raw handle: [`NO_PARENT`] for 0, else a created object.
    fn parent_slot(&self, raw: u32) -> Result<u32, CoreError> {
        if raw == 0 {
            Ok(NO_PARENT)
        } else {
            self.created_slot(raw)
        }
    }

    fn apply_one(&mut self, command: &Command, orphans: &mut bool) -> Result<(), CoreError> {
        match command.opcode() {
            op::CREATE => {
                let slot = self.slots.resolve(Handle::from_raw(command.handle))?;
                if self.created.get(slot) {
                    return Err(CoreError::AlreadyCreated { slot });
                }
                let parent = self.parent_slot(command.a)?;
                let s = slot as usize;
                self.parents[s] = parent;
                self.meshes[s] = command.b;
                self.flags[s] = (command.op >> 8) & flags::CREATE;
                self.materials[s] = 0;
                self.created.set(slot);
                self.dirty.set(slot);
                self.dead_pending.clear(slot);
                self.order_dirty = true;
            }
            op::DESTROY => {
                let handle = Handle::from_raw(command.handle);
                let slot = self.slots.resolve(handle)?;
                let s = slot as usize;
                if self.created.get(slot) {
                    self.created.clear(slot);
                    self.order_dirty = true;
                    *orphans = true;
                    let parity = self.parity();
                    self.world[parity].hide_row(s);
                    self.dead_pending.set(slot);
                    self.dead_pending_any = true;
                    self.changed_frames[s] = self.frame;
                }
                self.dirty.clear(slot);
                self.positions[s * 3..s * 3 + 3].fill(0.0);
                if let Some(whole) = self.position_cells.get_mut(s * 3..s * 3 + 3) {
                    whole.fill(0);
                }
                self.rotations[s * 4..s * 4 + 4].copy_from_slice(&IDENTITY_ROTATION);
                self.scales[s * 3..s * 3 + 3].fill(1.0);
                self.local_radii[s] = 0.0;
                self.local_centers[s * 3..s * 3 + 3].fill(0.0);
                self.render_orders[s] = 0.0;
                self.level_biases[s] = 1.0;
                self.draw_ranges[s * 2] = 0.0;
                self.draw_ranges[s * 2 + 1] = f32::INFINITY;
                self.parents[s] = NO_PARENT;
                self.flags[s] = 0;
                self.meshes[s] = 0;
                self.materials[s] = 0;
                self.skins[s] = 0;
                self.morphs[s] = 0;
                self.change_layers(s, DEFAULT_LAYERS);
                self.table.release(self.cells[s]);
                self.cells[s] = ORIGIN_CELL;
                self.depths[s] = 0;
                self.slots.release(handle, self.frame)?;
            }
            op::SET_PARENT => {
                let slot = self.created_slot(command.handle)?;
                let parent = self.parent_slot(command.a)?;
                let mut ancestor = parent;
                while ancestor != NO_PARENT {
                    if ancestor == slot {
                        return Err(CoreError::HierarchyCycle { slot, parent });
                    }
                    ancestor = self.parents[ancestor as usize];
                }
                if self.parents[slot as usize] != parent {
                    if command.b == op::KEEP_WORLD {
                        self.keep_world_place(slot, parent);
                    }
                    self.parents[slot as usize] = parent;
                    self.order_dirty = true;
                    self.dirty.set(slot);
                }
            }
            op::SET_MESH => {
                let slot = self.created_slot(command.handle)?;
                self.meshes[slot as usize] = command.a;
                if !self.posed(slot as usize) {
                    self.flags[slot as usize] &= !flags::CUSTOM_BOUNDS;
                }
                self.dirty.set(slot);
            }
            op::SET_MATERIAL => {
                let slot = self.created_slot(command.handle)?;
                self.materials[slot as usize] = command.a;
                // A displaced material grows the object's bounds, which TypeScript wrote.
                self.dirty.set(slot);
            }
            op::SET_DYNAMIC => {
                let slot = self.created_slot(command.handle)?;
                let before = self.flags[slot as usize];
                let after = if command.a != 0 {
                    before | flags::DYNAMIC
                } else {
                    before & !flags::DYNAMIC
                };
                if after != before {
                    self.flags[slot as usize] = after;
                    self.order_dirty = true;
                    self.dirty.set(slot);
                }
            }
            op::SET_VISIBLE => {
                let slot = self.created_slot(command.handle)?;
                let f = &mut self.flags[slot as usize];
                let shown = command.a != 0;
                let before = *f & flags::VISIBLE != 0;
                if shown {
                    *f |= flags::VISIBLE;
                } else {
                    *f &= !flags::VISIBLE;
                }
                if shown != before {
                    self.presence_epoch = self.presence_epoch.wrapping_add(1);
                }
                self.dirty.set(slot);
            }
            op::SET_LAYERS => {
                let slot = self.created_slot(command.handle)?;
                if self.change_layers(slot as usize, command.a) {
                    self.dirty.set(slot);
                }
            }
            op::SET_FLAGS => {
                let slot = self.created_slot(command.handle)?;
                let mask = command.a & flags::SETTABLE;
                let f = &mut self.flags[slot as usize];
                *f = (*f & !mask) | (command.b & mask);
                // A new world bounding sphere, or a new occluder mark, which the WebGPU builder
                // keeps in the object's entry of its culling table, rewrites the object's data.
                if mask & (flags::BOUNDS | flags::OCCLUSION) != 0 {
                    self.dirty.set(slot);
                }
            }
            op::SET_LEVEL_BIAS => {
                let slot = self.created_slot(command.handle)?;
                self.level_biases[slot as usize] = f32::from_bits(command.a);
            }
            op::SET_DRAW_RANGE => {
                let slot = self.created_slot(command.handle)?;
                let at = slot as usize * 2;
                self.draw_ranges[at] = f32::from_bits(command.a);
                self.draw_ranges[at + 1] = f32::from_bits(command.b);
            }
            op::SET_RENDER_ORDER => {
                let slot = self.created_slot(command.handle)?;
                self.render_orders[slot as usize] = f32::from_bits(command.a);
            }
            op::SET_SKIN | op::SET_MORPH => {
                let slot = self.created_slot(command.handle)?;
                let s = slot as usize;
                if command.opcode() == op::SET_SKIN {
                    self.skins[s] = command.a;
                } else {
                    self.morphs[s] = command.a;
                }
                if self.posed(s) {
                    self.flags[s] |= flags::CUSTOM_BOUNDS;
                } else {
                    self.flags[s] &= !flags::CUSTOM_BOUNDS;
                }
                self.dirty.set(slot);
            }
            other => return Err(CoreError::UnknownCommand { op: other }),
        }
        Ok(())
    }

    /// Sets the layer mask of slot `s`, and keeps the count of objects off the default mask.
    /// Returns true when the mask changed.
    fn change_layers(&mut self, s: usize, mask: u32) -> bool {
        let before = std::mem::replace(&mut self.layers[s], mask);
        self.custom_layers = self.custom_layers + u32::from(mask != DEFAULT_LAYERS)
            - u32::from(before != DEFAULT_LAYERS);
        if before != mask {
            self.presence_epoch = self.presence_epoch.wrapping_add(1);
        }
        let overlay = self.overlay_layers;
        if shares_layer(before, overlay) != shares_layer(mask, overlay) {
            self.note_structure_change();
        }
        before != mask
    }

    /// The local transform of the object in `slot`, in 64-bit floats.
    fn local_matrix64(&self, slot: usize) -> Affine64 {
        let r = &self.rotations[slot * 4..slot * 4 + 4];
        let s = &self.scales[slot * 3..slot * 3 + 3];
        math::compose(
            self.position64(slot as u32),
            [r[0], r[1], r[2], r[3]].map(f64::from),
            [s[0], s[1], s[2]].map(f64::from),
        )
    }

    /// The world transform that the next update gives the object of `handle`, relative to the
    /// origin, from the local transforms of the object and its ancestors as they are now: what
    /// work that runs before the update, such as a look-at, aims from. `None` when no live object
    /// has the handle.
    pub fn next_world_matrix64(&self, handle: Handle) -> Option<Affine64> {
        let slot = self.slots.resolve(handle).ok()?;
        Some(self.world_matrix64(slot))
    }

    /// The world transform that the next update gives the object in `slot`, relative to the
    /// origin, from the local transforms of the object and its ancestors as they are now. The
    /// identity for [`NO_PARENT`].
    fn world_matrix64(&self, slot: u32) -> Affine64 {
        if slot == NO_PARENT {
            return IDENTITY64;
        }
        let mut world = self.local_matrix64(slot as usize);
        let mut ancestor = self.parents[slot as usize];
        while ancestor != NO_PARENT {
            world = math::mul64(&self.local_matrix64(ancestor as usize), &world);
            ancestor = self.parents[ancestor as usize];
        }
        world
    }

    /// Gives the object in `slot` the local transform under `parent` that keeps its place in the
    /// world, as three.js's `attach` does. A parent whose scale flattens space leaves the local
    /// transform as it is, as no local transform can undo that. An object that is flat itself
    /// keeps its rotation and scale, and takes the new position alone. A rotated parent with
    /// different scales on its axes shears its children, which no position, rotation and scale
    /// can express, so the object's rotation and scale then come out near the sheared ones.
    fn keep_world_place(&mut self, slot: u32, parent: u32) {
        let Some(undo_parent) = math::invert64(&self.world_matrix64(parent)) else {
            return;
        };
        let local = math::mul64(&undo_parent, &self.world_matrix64(slot));
        let s = slot as usize;
        self.store_position(s, [local[3], local[7], local[11]]);
        if let Some((rotation, scale)) = math::rotation_and_scale64(&local) {
            self.rotations[s * 4..s * 4 + 4].copy_from_slice(&rotation.map(|v| v as f32));
            self.scales[s * 3..s * 3 + 3].copy_from_slice(&scale.map(|v| v as f32));
        }
    }

    /// Rebuilds the hierarchy order: roots, then each depth level, dynamic objects first, and
    /// slots in increasing order within each group. Increasing slots keep each chunk of a level on
    /// its own cache lines of the per-slot arrays.
    fn rebuild_order(&mut self) {
        let high = self.slots.high_water() as usize;
        // Child lists: count children per parent, turn the counts into start offsets, then place
        // each child. Afterwards `child_offsets[p]` is the end of p's children and the start of
        // the next parent's.
        let offsets = &mut self.child_offsets[..high];
        offsets.fill(0);
        self.branches.clear_all();
        self.tracked.clear_all();
        for slot in self.created.iter_ones() {
            let parent = self.parents[slot as usize];
            if parent != NO_PARENT {
                offsets[parent as usize] += 1;
                self.branches.set(parent);
            }
            // A tracked object marks its ancestors too. The walk stops at an object that an
            // earlier walk marked, since that walk marked its ancestors.
            if self.flags[slot as usize] & flags::TRACKED != 0 {
                let mut at = slot;
                while at != NO_PARENT && !self.tracked.get(at) {
                    self.tracked.set(at);
                    at = self.parents[at as usize];
                }
            }
        }
        let mut running = 0;
        for o in offsets.iter_mut() {
            let count = *o;
            *o = running;
            running += count;
        }
        for slot in self.created.iter_ones() {
            let parent = self.parents[slot as usize];
            if parent != NO_PARENT {
                let at = &mut self.child_offsets[parent as usize];
                self.child_list[*at as usize] = slot;
                *at += 1;
            }
        }

        // Depths, breadth-first from the roots, with the order array as the queue.
        let mut len = 0;
        for slot in self.created.iter_ones() {
            if self.parents[slot as usize] == NO_PARENT {
                self.order[len] = slot;
                self.depths[slot as usize] = 0;
                len += 1;
            }
        }
        let mut level_count = usize::from(len > 0);
        let mut head = 0;
        while head < len {
            let parent = self.order[head] as usize;
            head += 1;
            let first = if parent == 0 {
                0
            } else {
                self.child_offsets[parent - 1]
            };
            let depth = self.depths[parent] + 1;
            for c in first..self.child_offsets[parent] {
                let child = self.child_list[c as usize];
                self.depths[child as usize] = depth;
                self.order[len] = child;
                len += 1;
            }
            if first < self.child_offsets[parent] {
                level_count = level_count.max(depth as usize + 1);
            }
        }
        debug_assert_eq!(len as u32, self.created.count_ones());

        // Counting sort by (depth, static) over slots in increasing order. The level records
        // hold the group sizes first, then the group bounds; the child arrays, free now, hold
        // each group's write cursor.
        for level in &mut self.levels[..level_count] {
            *level = Level::default();
        }
        for slot in self.created.iter_ones() {
            let level = &mut self.levels[self.depths[slot as usize] as usize];
            if self.flags[slot as usize] & flags::DYNAMIC != 0 {
                level.dynamic_end += 1;
            } else {
                level.end += 1;
            }
        }
        let mut running = 0;
        for (depth, level) in self.levels[..level_count].iter_mut().enumerate() {
            let (dynamic, fixed) = (level.dynamic_end, level.end);
            *level = Level {
                start: running,
                dynamic_end: running + dynamic,
                end: running + dynamic + fixed,
            };
            self.child_offsets[depth] = level.start;
            self.child_list[depth] = level.dynamic_end;
            running = level.end;
        }
        for slot in self.created.iter_ones() {
            let depth = self.depths[slot as usize] as usize;
            let cursor = if self.flags[slot as usize] & flags::DYNAMIC != 0 {
                &mut self.child_offsets[depth]
            } else {
                &mut self.child_list[depth]
            };
            self.order[*cursor as usize] = slot;
            *cursor += 1;
        }
        self.level_count = level_count;
        self.order_dirty = false;
    }

    /// Computes world matrices and world bounding spheres for the current frame, level by level,
    /// in parallel where a level is large. Dynamic objects always update; static objects update
    /// when dirty or when their parent changed this frame. Clears the dirty bits and fills
    /// [`SceneStorage::changed`]. Allocates nothing.
    ///
    /// # Panics
    /// When no frame has started: frames start at 1.
    pub fn update_transforms(&mut self, jobs: &JobSystem) {
        assert!(
            self.frame != 0,
            "start a frame (numbered from 1) with begin_frame or apply_commands first"
        );
        if self.order_dirty {
            self.rebuild_order();
        }
        let parity = self.parity();
        let used_words = self.slots.high_water().div_ceil(64) as usize;
        self.rows_changed.words_mut()[..used_words].fill(0);
        if std::mem::take(&mut self.crossed_any) {
            self.crossed.words_mut()[..used_words].fill(0);
        }
        for index in 0..self.level_count {
            let level = self.levels[index];
            let count = level.end - level.start;
            let root = index == 0;
            {
                let ctx = update_context!(self, parity);
                if count >= PARALLEL_LEVEL_THRESHOLD {
                    // The work is the objects, each of which composes and multiplies matrices.
                    let work = count.saturating_mul(NODE_WORK);
                    jobs.parallel_for_work(count, LEVEL_CHUNK, work, &|range, _| {
                        ctx.update_range(&level, root, range);
                    });
                } else {
                    ctx.update_range(&level, root, 0..count);
                }
            }
            self.move_cells(parity);
        }
        // Dirty bits only exist below the high-water slot.
        let used_words = self.slots.high_water().div_ceil(64) as usize;
        self.dirty.words_mut()[..used_words].fill(0);
        self.build_changed_bits(jobs);
        self.world_version = self.world_version.wrapping_add(1);
    }

    /// Recomputes the objects moved since the frame's [`SceneStorage::update_transforms`], and
    /// every object below them, so culling and drawing see them where a late update put them.
    /// See "Late updates" in the module documentation. Clears the dirty bits, and adds the
    /// recomputed objects to [`SceneStorage::changed`]. Runs on the calling thread and allocates
    /// nothing.
    ///
    /// # Panics
    /// When no frame has started: frames start at 1.
    pub fn update_late_transforms(&mut self) {
        assert!(
            self.frame != 0,
            "start a frame (numbered from 1) with begin_frame or apply_commands first"
        );
        if self.order_dirty {
            self.rebuild_order();
        }
        // Dirty bits only exist below the high-water slot. An object that is reserved but not yet
        // created updates when its create command applies, which marks it dirty again.
        let used_words = self.slots.high_water().div_ceil(64) as usize;
        let mut moved = false;
        let mut branch_depth: Option<u32> = None;
        let words = self.late.words_mut()[..used_words].iter_mut();
        for (w, (late, dirty)) in words.zip(self.dirty.words_mut()).enumerate() {
            *late = std::mem::take(dirty) & self.created.words()[w];
            moved |= *late != 0;
            let mut branches = *late & self.branches.words()[w];
            while branches != 0 {
                let depth = self.depths[w * 64 + branches.trailing_zeros() as usize];
                branch_depth = Some(branch_depth.map_or(depth, |d| d.min(depth)));
                branches &= branches - 1;
            }
        }
        if !moved {
            return;
        }
        self.world_version = self.world_version.wrapping_add(1);
        let parity = self.parity();
        {
            // No moved object down to the shallowest moved branch has a moved ancestor, so each
            // one reads its parent's final matrix and cell.
            let ctx = update_context!(self, parity);
            for slot in self.late.iter_ones() {
                let depth = self.depths[slot as usize];
                if branch_depth.is_none_or(|d| depth <= d) {
                    ctx.compute_one(slot, depth == 0);
                }
            }
        }
        self.move_cells(parity);
        if let Some(depth) = branch_depth {
            // A branch has children, so the levels below it exist. Each level reads the final
            // cells of the level above it.
            for index in depth as usize + 1..self.level_count {
                let level = self.levels[index];
                {
                    let ctx = update_context!(self, parity);
                    for &slot in &self.order[level.start as usize..level.end as usize] {
                        if self.late.get(slot) || self.late.get(self.parents[slot as usize]) {
                            ctx.compute_one(slot, false);
                            self.late.set(slot);
                        }
                    }
                }
                self.move_cells(parity);
            }
        }
        let changed = self.changed.words_mut()[..used_words].iter_mut();
        for (changed, late) in changed.zip(self.late.words()) {
            *changed |= late;
        }
    }

    /// Moves the objects that the last level's loop found in a new cell into that cell: a root into
    /// the cell that holds its position, a child into its parent's. Their world rows already hold
    /// matrices relative to the new cell. A root goes into the origin cell when the table has no
    /// room for its cell (see [`cells::enter_cell`]). The loop finds such a root at each update, and
    /// one that is in the origin cell already did not cross. Does nothing when the loop found none.
    fn move_cells(&mut self, parity: usize) {
        if !std::mem::take(self.moved_any.get_mut()) {
            return;
        }
        // In slot order, so cells take the same indices on every run.
        for slot in self.moved.iter_ones() {
            let s = slot as usize;
            let parent = self.parents[s];
            let left = self.cells[s];
            self.cells[s] = if parent == NO_PARENT {
                let position = [
                    self.positions[s * 3],
                    self.positions[s * 3 + 1],
                    self.positions[s * 3 + 2],
                ];
                let whole = whole_cells(&self.position_cells, s);
                let cell = cells::offset_cell(cells::cell_of(position), whole);
                let world = &mut self.world[parity];
                cells::enter_cell(&mut self.table, world, s, cell, self.cells[s])
            } else {
                let cell = self.cells[parent as usize];
                self.table.retain(cell);
                self.table.release(self.cells[s]);
                cell
            };
            // A cell that empties here gives its index to a later one alone, so the same index is
            // the same cell.
            if self.cells[s] != left {
                self.crossed.set(slot);
                self.crossed_any = true;
            }
        }
        let used_words = self.slots.high_water().div_ceil(64) as usize;
        self.moved.words_mut()[..used_words].fill(0);
    }

    /// Sets the changed bitset from this frame's stamps, 64 slots per word.
    fn build_changed_bits(&mut self, jobs: &JobSystem) {
        let frame = self.frame;
        let high = self.slots.high_water();
        let stamps = &self.changed_frames;
        let words = self.changed.words_mut();
        let used_words = high.div_ceil(64) as usize;
        let word_bits = |w: usize| {
            let base = w * 64;
            let stamps = &stamps[base..(base + 64).min(stamps.len())];
            let mut bits = 0u64;
            let (groups, rest) = stamps.as_chunks::<16>();
            for (g, group) in groups.iter().enumerate() {
                let hits = u32x16::from_array(*group).simd_eq(u32x16::splat(frame));
                bits |= hits.to_bitmask() << (g * 16);
            }
            for (k, &stamp) in rest.iter().enumerate() {
                bits |= u64::from(stamp == frame) << (groups.len() * 16 + k);
            }
            bits
        };
        if high >= PARALLEL_BITS_THRESHOLD {
            let shared = SharedMut::new(&mut words[..used_words]);
            jobs.parallel_for(used_words as u32, 256, &|range, _| {
                for w in range {
                    // SAFETY: each chunk writes only its own words.
                    unsafe { shared.write(w as usize, word_bits(w as usize)) };
                }
            });
        } else {
            for (w, word) in words[..used_words].iter_mut().enumerate() {
                *word = word_bits(w);
            }
        }
    }
}

/// The whole cells of row `s`'s position in large-world mode: none without the mode.
#[inline(always)]
fn whole_cells(position_cells: &[i32], s: usize) -> CellCoords {
    match position_cells.get(s * 3..s * 3 + 3) {
        Some(&[x, y, z]) => [x, y, z],
        _ => [0; 3],
    }
}

/// Read-only inputs and raw outputs of one transform update, shared by the level loops.
struct UpdateContext<'a> {
    frame: u32,
    order: &'a [u32],
    positions: &'a [f32],
    /// The whole cells of each position in large-world mode, or empty.
    position_cells: &'a [i32],
    rotations: &'a [f32],
    scales: &'a [f32],
    local_radii: &'a [f32],
    local_centers: &'a [f32],
    parents: &'a [u32],
    flags: &'a [u32],
    dirty: &'a [u64],
    changed_frames: SharedMut<u32>,
    /// The words of the bitset of rows that differ from the row their parity held.
    rows_changed: SharedMut<u64>,
    /// The words of the bitset of objects whose world matrix mirrors their mesh.
    mirrored: SharedMut<u64>,
    mirror_changed: &'a AtomicBool,
    out: WorldPtrs,
    previous: WorldPtrs,
    /// Each object's cell, which the loop only reads.
    cells: &'a [u32],
    /// The coordinates of each cell index.
    cell_coords: &'a [CellCoords],
    /// True when every object is in the origin cell, so a child's cell needs no check.
    origin_only: bool,
    /// The words of the bitset of objects found in a new cell, for [`SceneStorage::move_cells`].
    moved: SharedMut<u64>,
    moved_any: &'a AtomicBool,
    /// The words of the bitset of objects that keep updating below a hidden ancestor.
    tracked: &'a [u64],
}

impl UpdateContext<'_> {
    /// Updates the objects at `range` (relative to the level's start) of one level.
    #[inline]
    fn update_range(&self, level: &Level, root: bool, range: Range<u32>) {
        let dynamic_count = level.dynamic_end - level.start;
        let dynamic = range.start.min(dynamic_count)..range.end.min(dynamic_count);
        for i in dynamic {
            let slot = self.order[(level.start + i) as usize];
            if root || !self.stays_hidden(slot as usize) {
                self.compute(slot, root);
            }
        }
        let previous_frame = crate::frames::previous_frame(self.frame);
        for i in range.start.max(dynamic_count)..range.end.max(dynamic_count) {
            let slot = self.order[(level.start + i) as usize];
            let s = slot as usize;
            let dirty = self.dirty[s / 64] & (1 << (s % 64)) != 0;
            // SAFETY: a parent sits in an earlier level, which finished before this loop, and only
            // this chunk writes this slot's stamp, so no thread writes either stamp now.
            let (parent_stamp, own_stamp) = unsafe {
                let parent = if root {
                    0
                } else {
                    self.changed_frames.read(self.parents[s] as usize)
                };
                (parent, self.changed_frames.read(s))
            };
            if dirty || parent_stamp == self.frame {
                if root || !self.stays_hidden(s) {
                    self.compute(slot, root);
                }
            } else if own_stamp == previous_frame {
                // SAFETY: only this chunk touches row `s`, and the previous frame's buffer is
                // not written during this update.
                unsafe { self.out.copy_row(&self.previous, s) };
            }
        }
    }

    /// True when the object in slot `s`, which has a parent, needs no recompute: its parent's row
    /// in this frame is hidden, both of its own rows are hidden already, and it is not tracked.
    /// See "Hidden subtrees" in the module documentation.
    #[inline(always)]
    fn stays_hidden(&self, s: usize) -> bool {
        // SAFETY: the parent sits in an earlier level, which finished before this loop, only this
        // chunk touches row `s`, and nothing writes the previous frame's buffer during the update.
        let hidden = unsafe {
            self.out.radius(self.parents[s] as usize) == HIDDEN_RADIUS
                && self.out.radius(s) == HIDDEN_RADIUS
                && self.previous.radius(s) == HIDDEN_RADIUS
        };
        hidden && self.tracked[s / 64] & (1 << (s % 64)) == 0
    }

    /// [`UpdateContext::compute`] in a function of its own, for the late update, which recomputes
    /// few objects: its loops then call one copy of the computation instead of inlining it twice.
    #[inline(never)]
    fn compute_one(&self, slot: u32, root: bool) {
        self.compute(slot, root);
    }

    /// Recomputes one object's world matrix and sphere relative to its cell's center, and stamps it
    /// with this frame. A root's cell is the one that holds its position, and a child's is its
    /// parent's; an object whose cell changed is listed for [`SceneStorage::move_cells`].
    #[inline(always)]
    fn compute(&self, slot: u32, root: bool) {
        let s = slot as usize;
        let position = [
            self.positions[s * 3],
            self.positions[s * 3 + 1],
            self.positions[s * 3 + 2],
        ];
        let whole = whole_cells(self.position_cells, s);
        let (translation, moved) = if root {
            let (cell, local) = cells::split(position);
            let cell = cells::offset_cell(cell, whole);
            (local, self.cell_coords[self.cells[s] as usize] != cell)
        } else {
            let parent = self.parents[s] as usize;
            let translation = if whole == [0; 3] {
                position
            } else {
                let size = f64::from(CELL_SIZE);
                std::array::from_fn(|k| {
                    (f64::from(whole[k]) * size + f64::from(position[k])) as f32
                })
            };
            (
                translation,
                !self.origin_only && self.cells[s] != self.cells[parent],
            )
        };
        if moved {
            // SAFETY: the bitset has a bit for every slot, and threads only set bits in it, with
            // atomic operations, while the loop runs.
            unsafe { self.moved.fetch_or(s / 64, 1 << (s % 64)) };
            self.moved_any.store(true, Ordering::Relaxed);
        }
        let local = math::compose(
            translation,
            [
                self.rotations[s * 4],
                self.rotations[s * 4 + 1],
                self.rotations[s * 4 + 2],
                self.rotations[s * 4 + 3],
            ],
            [
                self.scales[s * 3],
                self.scales[s * 3 + 1],
                self.scales[s * 3 + 2],
            ],
        );
        let (world, parent_visible) = if root {
            (local, true)
        } else {
            let parent = self.parents[s] as usize;
            // SAFETY: the parent sits in an earlier level, which finished before this loop, so no
            // thread writes its row now.
            let (matrix, radius) = unsafe { (self.out.matrix(parent), self.out.radius(parent)) };
            (math::mul(&matrix, &local), radius != HIDDEN_RADIUS)
        };
        let object_flags = self.flags[s];
        let visible = parent_visible && object_flags & flags::VISIBLE != 0;
        // The local sphere's center is the mesh's own, the page's bounds, or a pose's.
        let center = [
            self.local_centers[s * 3],
            self.local_centers[s * 3 + 1],
            self.local_centers[s * 3 + 2],
        ];
        let mut sphere = math::world_sphere_at(&world, center, self.local_radii[s]);
        if object_flags & flags::UNCULLED != 0 {
            sphere[3] = UNBOUNDED_RADIUS;
        }
        if !visible {
            sphere[3] = HIDDEN_RADIUS;
        }
        // A dynamic object is recomputed every frame, but a row that holds what this parity
        // already has did not change: the still-camera comparison reads `rows_changed` to tell a
        // scene that moves from one whose dynamic objects hold their pose. The stamp still
        // records every recompute, because an object's children recompute from it.
        //
        // SAFETY: each slot appears once in the order, so only this call reads and writes row `s`
        // and its stamp.
        unsafe {
            let moved = self.out.matrix(s) != world || self.out.radius(s) != sphere[3];
            self.out.write(s, &world, sphere);
            self.changed_frames.write(s, self.frame);
            if moved {
                // Two chunks can share a word, so the bit is set atomically.
                self.rows_changed.fetch_or(s / 64, 1 << (s % 64));
            }
            // The sign seldom changes, so the word takes a write only then.
            if self
                .mirrored
                .write_bit(s / 64, s % 64, math::affine_mirrored(&world))
            {
                self.mirror_changed.store(true, Ordering::Relaxed);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHOWN: u32 = flags::VISIBLE;
    const MOVING: u32 = flags::VISIBLE | flags::DYNAMIC;

    /// Reserves an object at `position` and returns its handle and create command.
    fn object(
        scene: &mut SceneStorage,
        position: [f32; 3],
        parent: Handle,
        flags: u32,
    ) -> (Handle, Command) {
        let h = scene.reserve().unwrap();
        scene.set_position(h, position).unwrap();
        scene.set_local_radius(h, 1.0).unwrap();
        (h, Command::create(h, parent, 7, flags))
    }

    fn translation(scene: &SceneStorage, h: Handle) -> [f32; 3] {
        let m = scene.world_matrix(h).unwrap();
        [m[3], m[7], m[11]]
    }

    #[test]
    fn many_slots_reserve_at_once_or_none_do() {
        let mut scene = SceneStorage::with_capacity(4);
        let mut handles = [0; 3];
        scene.reserve_many(&mut handles).unwrap();
        assert!(
            handles
                .iter()
                .all(|&raw| scene.slots().is_live(Handle::from_raw(raw)))
        );
        let mut more = [0; 2];
        assert!(matches!(
            scene.reserve_many(&mut more),
            Err(CoreError::CapacityExceeded {
                resource: Resource::Slots,
                capacity: 4
            })
        ));
        assert_eq!(scene.slots().live_count(), 3);
        scene.reserve_many(&mut more[..1]).unwrap();
        assert_eq!(scene.slots().live_count(), 4);
    }

    /// The world output of every slot in both buffers.
    fn world_rows(scene: &SceneStorage, rows: usize) -> Vec<([f32; 12], [f32; 4])> {
        (0..2)
            .flat_map(|parity| {
                (0..rows).map(move |s| {
                    (
                        *scene.world(parity).matrix(s),
                        scene.world(parity).sphere(s),
                    )
                })
            })
            .collect()
    }

    /// Runs the same frames on a scene that starts with room for 4 objects and grows three times,
    /// and on one that starts with room for 64: a tree, a dynamic object, a static change in each
    /// frame, and a destroy whose row hides in the frame after it.
    #[test]
    fn a_grown_scene_matches_one_that_started_large() {
        let jobs = JobSystem::new(0);
        let run = |start: u32| {
            let mut scene = SceneStorage::with_capacity(start);
            let (root, c1) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
            let (child, c2) = object(&mut scene, [0.0, 2.0, 0.0], root, SHOWN);
            let (spinner, c3) = object(&mut scene, [0.0, 0.0, 3.0], Handle::NONE, MOVING);
            scene.apply_commands(&[c1, c2, c3], 1).unwrap();
            scene.update_transforms(&jobs);
            let mut handles = vec![root, child, spinner];
            for frame in 2..12 {
                scene.set_position(root, [frame as f32, 0.0, 0.0]).unwrap();
                let at = scene.resolve(spinner).unwrap() as usize * 3;
                scene.positions_mut()[at] = frame as f32;
                if scene.slots().live_count() + 3 > scene.capacity() {
                    scene.try_grow(scene.capacity() * 2 + 1).unwrap();
                }
                let mut commands = Vec::new();
                for k in 0..3 {
                    let parent = if k == 0 { child } else { Handle::NONE };
                    let (h, c) = object(&mut scene, [k as f32, frame as f32, 0.0], parent, SHOWN);
                    handles.push(h);
                    commands.push(c);
                }
                if frame == 8 {
                    commands.push(Command::destroy(handles[4]));
                }
                scene.apply_commands(&commands, frame).unwrap();
                scene.update_transforms(&jobs);
            }
            scene.begin_frame(12);
            scene.update_transforms(&jobs);
            (scene, handles)
        };
        let (grown, handles) = run(4);
        let (large, same) = run(64);
        assert_eq!(handles, same);
        assert_eq!(grown.capacity(), 39);
        assert_eq!(world_rows(&grown, 40), world_rows(&large, 40));
        for h in [handles[0], handles[1], handles[30]] {
            assert_eq!(
                grown.absolute_world_matrix(h),
                large.absolute_world_matrix(h)
            );
        }
        assert!(!grown.slots().is_live(handles[4]));
    }

    #[test]
    fn a_growth_keeps_the_old_world_buffers_for_two_frames() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(2);
        let (h, c) = object(&mut scene, [5.0, 0.0, 0.0], Handle::NONE, MOVING);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        let old = scene.world(1).matrices().as_ptr();
        scene.try_grow(8).unwrap();
        assert_ne!(scene.world(1).matrices().as_ptr(), old);
        assert_eq!(scene.world(1).rows(), 9);
        assert!(scene.take_structure_changed());
        // The thread that draws may still replay frame 1's list, which points into the old arrays.
        scene.begin_frame(2);
        assert_eq!(scene.retired.len(), 1);
        assert_eq!(scene.retired[0].1[1].matrices().as_ptr(), old);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, h), [5.0, 0.0, 0.0]);
        scene.begin_frame(3);
        assert!(scene.retired.is_empty());
        // A smaller capacity changes nothing.
        scene.try_grow(3).unwrap();
        assert_eq!(scene.capacity(), 8);
        assert!(!scene.take_structure_changed());
    }

    #[test]
    fn a_large_world_scene_grows_its_whole_cells_too() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_large_world(1);
        let far = [7.0e6, 0.0, -3.0e6];
        let h = scene.reserve().unwrap();
        scene.set_position64(h, far).unwrap();
        scene
            .apply_commands(&[Command::create(h, Handle::NONE, 7, SHOWN)], 1)
            .unwrap();
        scene.try_grow(3).unwrap();
        assert_eq!(scene.position_cells().len(), 12);
        let g = scene.reserve().unwrap();
        scene.set_position64(g, far).unwrap();
        scene
            .apply_commands(&[Command::create(g, Handle::NONE, 7, SHOWN)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        let at = |h| scene.absolute_world_matrix(h).map(|m| [m[3], m[7], m[11]]);
        assert_eq!(at(h), Ok(far));
        assert_eq!(at(g), Ok(far));
    }

    /// Prints the time of each doubling from the default start, for decision record D-103. Run it
    /// with `cargo test --release -p null3d-core --lib -- --ignored --nocapture growth_times`.
    #[test]
    #[ignore = "a timing, not a check"]
    #[allow(clippy::disallowed_methods)] // A native test reads the native clock.
    fn growth_times() {
        let mut scene = SceneStorage::with_capacity(1_023);
        while scene.capacity() < 262_143 {
            let next = scene.capacity() * 2 + 1;
            let mut handles = vec![0; (scene.capacity() - scene.slots().live_count()) as usize];
            scene.reserve_many(&mut handles).unwrap();
            let start = std::time::Instant::now();
            scene.try_grow(next).unwrap();
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            println!("{} -> {next}: {ms:.2} ms", (next - 1) / 2);
            scene.begin_frame(scene.frame() + 3);
        }
    }

    #[test]
    fn row_bytes_counts_every_array_of_a_row() {
        let bytes = |scene: &SceneStorage| {
            let floats = [
                &scene.positions,
                &scene.rotations,
                &scene.scales,
                &scene.local_radii,
                &scene.local_centers,
                &scene.render_orders,
                &scene.level_biases,
                &scene.draw_ranges,
            ]
            .map(|v| v.len() * 4);
            let words = [
                &scene.parents,
                &scene.flags,
                &scene.meshes,
                &scene.materials,
                &scene.skins,
                &scene.morphs,
                &scene.layers,
                &scene.cells,
                &scene.depths,
                &scene.changed_frames,
                &scene.order,
                &scene.child_offsets,
                &scene.child_list,
            ]
            .map(|v| v.len() * 4);
            let world: usize = scene
                .world
                .iter()
                .map(|w| (w.matrices().len() + 4 * w.rows()) * 4)
                .sum();
            let slots = scene.slots.generations().len() * 2
                + (scene.capacity() as usize + 1) * 4
                + scene.capacity() as usize * 4;
            let bits = 9 * (scene.capacity() as usize + 1).div_ceil(8);
            floats.iter().sum::<usize>()
                + words.iter().sum::<usize>()
                + world
                + slots
                + bits
                + scene.levels.len() * size_of::<Level>()
        };
        let mut scene = SceneStorage::with_capacity(1023);
        let before = bytes(&scene);
        scene.try_grow(2047).unwrap();
        assert_eq!((bytes(&scene) - before) / 1024, ROW_BYTES as usize);
    }

    #[test]
    fn the_register_counts_each_new_objects_row() {
        let bytes = |scene: &SceneStorage| {
            let mut register = MemoryRegister::new();
            register.begin();
            scene.account(&mut register);
            let mut total = 0;
            for area in register.areas() {
                total += area.reserved;
            }
            total
        };
        let mut scene = SceneStorage::with_capacity(1023);
        let before = bytes(&scene);
        scene.try_grow(2047).unwrap();
        // The buffers of the growth's old world arrays go once no frame reads them.
        scene.begin_frame(3);
        let rows = 2047 - 1023;
        let per_object = (bytes(&scene) - before) / rows;
        let expected = u64::from(ROW_BYTES);
        assert!(
            per_object.abs_diff(expected) * 20 <= expected,
            "{per_object} bytes per object, against the row's {expected}"
        );
    }

    #[test]
    fn command_records_are_16_bytes() {
        assert_eq!(size_of::<Command>(), 16);
        let c = Command::create(Handle::new(5, 1), Handle::new(2, 0), 9, MOVING);
        assert_eq!(c.opcode(), op::CREATE);
        assert_eq!(c.op >> 8, 3);
        assert_eq!((c.a, c.b), (2, 9));
    }

    #[test]
    fn children_compose_with_their_parents() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(16);
        let (root, c1) = object(&mut scene, [10.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (child, c2) = object(&mut scene, [1.0, 2.0, 3.0], root, SHOWN);
        let (grandchild, c3) = object(&mut scene, [0.0, 0.0, 1.0], child, SHOWN);
        scene.set_scale(root, [2.0, 2.0, 2.0]).unwrap();
        scene.apply_commands(&[c1, c2, c3], 1).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, root), [10.0, 0.0, 0.0]);
        assert_eq!(translation(&scene, child), [12.0, 4.0, 6.0]);
        assert_eq!(translation(&scene, grandchild), [12.0, 4.0, 8.0]);
        let slot = scene.resolve(grandchild).unwrap() as usize;
        assert_eq!(scene.depths()[slot], 2);
        // The sphere radius scales with the inherited scale.
        assert_eq!(scene.current_world().sphere(slot), [12.0, 4.0, 8.0, 2.0]);
        assert_eq!(scene.changed().count_ones(), 3);
    }

    #[test]
    fn static_objects_keep_their_matrix_until_dirty() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        let slot = scene.resolve(h).unwrap() as usize;

        // A direct write without the dirty bit is not seen, in either buffer.
        for frame in 2..5 {
            scene.positions_mut()[slot * 3] = 50.0;
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            assert_eq!(translation(&scene, h), [1.0, 0.0, 0.0], "frame {frame}");
            assert!(!scene.changed().get(slot as u32));
        }
        // Marking it dirty recomputes it once, and the next frame copies it to the other buffer.
        scene.mark_dirty(h).unwrap();
        scene.begin_frame(5);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, h), [50.0, 0.0, 0.0]);
        assert!(scene.changed().get(slot as u32));
        scene.begin_frame(6);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, h), [50.0, 0.0, 0.0]);
        assert!(!scene.changed().get(slot as u32));
        assert_eq!(scene.world(0).matrix(slot), scene.world(1).matrix(slot));
    }

    #[test]
    fn a_dynamic_object_that_holds_its_pose_does_not_change_its_row() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [0.0, 0.0, 10.0], Handle::NONE, MOVING);
        scene.apply_commands(&[c], 1).unwrap();
        let slot = scene.resolve(h).unwrap();
        // Each parity holds the row after its first frame, so it reads as moved twice and then
        // not again while the pose holds.
        scene.update_transforms(&jobs);
        assert!(scene.rows_changed().get(slot));
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        assert!(
            scene.rows_changed().get(slot),
            "the other parity writes the row"
        );
        for frame in 3..6 {
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            assert!(
                !scene.rows_changed().get(slot),
                "frame {frame}: the pose held"
            );
            // The stamp still records the recompute, which the object's children read.
            assert!(recomputed(&scene, h), "frame {frame}");
        }
        scene.set_position(h, [1.0, 0.0, 10.0]).unwrap();
        scene.begin_frame(6);
        scene.update_transforms(&jobs);
        assert!(scene.rows_changed().get(slot), "a moved dynamic object");
    }

    #[test]
    fn growing_the_scene_marks_the_new_rows_as_changed() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(2);
        scene.begin_frame(1);
        scene.update_transforms(&jobs);
        // More objects than the first capacity, which grows every array and the bitsets with it.
        scene.try_grow(16).unwrap();
        let mut commands = Vec::new();
        let mut handles = Vec::new();
        for k in 0..8 {
            let (h, c) = object(&mut scene, [k as f32, 0.0, 0.0], Handle::NONE, MOVING);
            handles.push(h);
            commands.push(c);
        }
        scene.apply_commands(&commands, 2).unwrap();
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        for h in handles {
            assert!(scene.rows_changed().get(scene.resolve(h).unwrap()));
        }
    }

    #[test]
    fn frames_go_round_the_32_bit_count_without_a_gap() {
        use crate::frames::next_frame;
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (still, c1) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (mover, c2) = object(&mut scene, [0.0; 3], Handle::NONE, MOVING);
        let mut frame = u32::MAX - 3;
        scene.apply_commands(&[c1, c2], frame).unwrap();
        scene.update_transforms(&jobs);
        frame = next_frame(frame);
        scene.begin_frame(frame);
        scene.update_transforms(&jobs);
        let still_slot = scene.resolve(still).unwrap();
        let mover_slot = scene.resolve(mover).unwrap() as usize;
        // Past the last frame of the count, frames go on from 1: no frame is 0, and the static
        // object is never recomputed, as after a gap.
        for step in 0..4 {
            frame = next_frame(frame);
            scene.positions_mut()[mover_slot * 3] = step as f32;
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            assert_eq!(
                translation(&scene, mover),
                [step as f32, 0.0, 0.0],
                "frame {frame}"
            );
            assert!(!scene.changed().get(still_slot), "frame {frame}");
        }
        assert_eq!(frame, 3);
    }

    #[test]
    fn a_static_change_in_the_last_frame_of_the_count_reaches_the_other_buffer_in_the_first() {
        use crate::frames::{FIRST_FRAME, next_frame, previous_frame};
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let last = previous_frame(FIRST_FRAME);
        scene.apply_commands(&[c], previous_frame(last)).unwrap();
        scene.update_transforms(&jobs);
        let slot = scene.resolve(h).unwrap() as usize;
        scene.positions_mut()[slot * 3] = 50.0;
        scene.mark_dirty(h).unwrap();
        scene.begin_frame(last);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, h), [50.0, 0.0, 0.0]);
        // The first frame copies the row that the last frame changed into its own buffer.
        scene.begin_frame(next_frame(last));
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, h), [50.0, 0.0, 0.0]);
        assert_eq!(scene.world(0).matrix(slot), scene.world(1).matrix(slot));
    }

    #[test]
    fn a_parent_change_reaches_static_children() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (parent, c1) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let (child, c2) = object(&mut scene, [1.0, 0.0, 0.0], parent, SHOWN);
        let (grandchild, c3) = object(&mut scene, [1.0, 0.0, 0.0], child, SHOWN);
        let (mover, c4) = object(&mut scene, [0.0; 3], Handle::NONE, MOVING);
        let (rider, c5) = object(&mut scene, [0.0, 1.0, 0.0], mover, SHOWN);
        scene.apply_commands(&[c1, c2, c3, c4, c5], 1).unwrap();
        scene.update_transforms(&jobs);

        scene.set_position(parent, [0.0, 0.0, 5.0]).unwrap();
        let rider_slot = scene.resolve(rider).unwrap();
        let mover_slot = scene.resolve(mover).unwrap() as usize;
        scene.positions_mut()[mover_slot * 3] = 3.0; // A direct write: the mover is dynamic.
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, grandchild), [2.0, 0.0, 5.0]);
        assert_eq!(translation(&scene, rider), [3.0, 1.0, 0.0]);
        // The static rider follows its dynamic parent every frame.
        for frame in 3..6 {
            scene.positions_mut()[mover_slot * 3] = frame as f32;
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            assert_eq!(translation(&scene, rider), [frame as f32, 1.0, 0.0]);
            assert!(scene.changed().get(rider_slot));
        }
        // With nothing dirty, the static chain is left alone.
        let grandchild_slot = scene.resolve(grandchild).unwrap();
        assert!(!scene.changed().get(grandchild_slot));
    }

    #[test]
    fn reparenting_moves_the_subtree() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (a, c1) = object(&mut scene, [10.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (b, c2) = object(&mut scene, [0.0, 20.0, 0.0], Handle::NONE, SHOWN);
        let (child, c3) = object(&mut scene, [1.0, 0.0, 0.0], a, SHOWN);
        let (leaf, c4) = object(&mut scene, [0.0, 0.0, 1.0], child, SHOWN);
        scene.apply_commands(&[c1, c2, c3, c4], 1).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, leaf), [11.0, 0.0, 1.0]);

        scene
            .apply_commands(&[Command::set_parent(child, b)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, child), [1.0, 20.0, 0.0]);
        assert_eq!(translation(&scene, leaf), [1.0, 20.0, 1.0]);

        // A cycle is refused and changes nothing.
        let err = scene
            .apply_commands(&[Command::set_parent(b, leaf)], 3)
            .unwrap_err();
        assert_eq!(err.index, 0);
        assert_eq!(err.error.code(), CoreError::HIERARCHY_CYCLE);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, leaf), [1.0, 20.0, 1.0]);

        // Parent 0 makes a root.
        scene
            .apply_commands(&[Command::set_parent(child, Handle::NONE)], 4)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, leaf), [1.0, 0.0, 1.0]);
        assert_eq!(scene.depths()[scene.resolve(leaf).unwrap() as usize], 1);
    }

    #[test]
    fn destroying_a_parent_makes_its_children_roots() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (parent, c1) = object(&mut scene, [10.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (child, c2) = object(&mut scene, [1.0, 0.0, 0.0], parent, SHOWN);
        scene.apply_commands(&[c1, c2], 1).unwrap();
        scene.update_transforms(&jobs);
        let parent_slot = scene.resolve(parent).unwrap();

        scene
            .apply_commands(&[Command::destroy(parent)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, child), [1.0, 0.0, 0.0]);
        let child_slot = scene.resolve(child).unwrap() as usize;
        assert_eq!(scene.parents()[child_slot], NO_PARENT);
        assert_eq!(
            scene.resolve(parent),
            Err(CoreError::StaleHandle {
                slot: parent_slot,
                destroyed_frame: 2
            })
        );
        // The destroyed row is hidden and listed as changed, then hidden in the other buffer.
        assert!(scene.changed().get(parent_slot));
        assert_eq!(scene.world(0).radii()[parent_slot as usize], HIDDEN_RADIUS);
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        assert_eq!(scene.world(1).radii()[parent_slot as usize], HIDDEN_RADIUS);
    }

    #[test]
    fn hidden_objects_and_their_descendants_are_culled() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (parent, c1) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let (child, c2) = object(&mut scene, [1.0, 0.0, 0.0], parent, SHOWN);
        let (hidden, c3) = object(&mut scene, [2.0, 0.0, 0.0], Handle::NONE, 0);
        scene.apply_commands(&[c1, c2, c3], 1).unwrap();
        scene.update_transforms(&jobs);
        let radius = |scene: &SceneStorage, h| {
            scene.current_world().radii()[scene.resolve(h).unwrap() as usize]
        };
        assert_eq!(radius(&scene, child), 1.0);
        assert_eq!(radius(&scene, hidden), HIDDEN_RADIUS);

        scene
            .apply_commands(&[Command::set_visible(parent, false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(radius(&scene, parent), HIDDEN_RADIUS);
        assert_eq!(radius(&scene, child), HIDDEN_RADIUS);
        // The matrix is still computed.
        assert_eq!(translation(&scene, child), [1.0, 0.0, 0.0]);

        scene
            .apply_commands(&[Command::set_visible(parent, true)], 3)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(radius(&scene, child), 1.0);
    }

    /// A hidden root with a dynamic child, a static grandchild under it, and a dynamic
    /// grandchild under the static one, in frame 1. The root is static, as a hidden part of a
    /// level is.
    fn hidden_tree(scene: &mut SceneStorage, jobs: &JobSystem) -> [Handle; 4] {
        let (root, c1) = object(scene, [10.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (arm, c2) = object(scene, [0.0, 1.0, 0.0], root, MOVING);
        let (crate_, c3) = object(scene, [0.0, 0.0, 1.0], arm, SHOWN);
        let (finger, c4) = object(scene, [1.0, 0.0, 0.0], crate_, MOVING);
        scene.apply_commands(&[c1, c2, c3, c4], 1).unwrap();
        scene.update_transforms(jobs);
        [root, arm, crate_, finger]
    }

    fn radius_in(scene: &SceneStorage, parity: usize, h: Handle) -> f32 {
        scene.world(parity).radii()[scene.resolve(h).unwrap() as usize]
    }

    #[test]
    fn objects_below_a_hidden_ancestor_stop_updating_once_both_buffers_hide_them() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let [root, arm, crate_, finger] = hidden_tree(&mut scene, &jobs);

        scene
            .apply_commands(&[Command::set_visible(root, false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        // The first two frames write the hidden rows into each buffer, and upload them.
        for h in [root, arm, crate_, finger] {
            assert!(recomputed(&scene, h));
        }
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        assert!(recomputed(&scene, arm) && recomputed(&scene, finger));
        for h in [arm, crate_, finger] {
            assert_eq!(radius_in(&scene, 0, h), HIDDEN_RADIUS);
            assert_eq!(radius_in(&scene, 1, h), HIDDEN_RADIUS);
        }

        // From then on the dynamic objects below the hidden root update no more, even moved.
        for frame in 4..8 {
            scene.set_position(arm, [0.0, frame as f32, 0.0]).unwrap();
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            for h in [arm, crate_, finger] {
                assert!(!recomputed(&scene, h), "frame {frame}");
                assert_eq!(radius_in(&scene, 0, h), HIDDEN_RADIUS);
                assert_eq!(radius_in(&scene, 1, h), HIDDEN_RADIUS);
            }
        }
        assert!(!scene.changed().any());
    }

    #[test]
    fn objects_below_a_hidden_ancestor_take_their_place_in_the_frame_it_shows() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let [root, arm, crate_, finger] = hidden_tree(&mut scene, &jobs);
        scene
            .apply_commands(&[Command::set_visible(root, false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        for frame in 3..6 {
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
        }
        // Moves while hidden: the root, the dynamic arm and the static crate.
        scene.set_position(root, [20.0, 0.0, 0.0]).unwrap();
        scene.set_position(arm, [0.0, 2.0, 0.0]).unwrap();
        scene.set_position(crate_, [0.0, 0.0, 3.0]).unwrap();
        scene.begin_frame(6);
        scene.update_transforms(&jobs);

        // Shown again in an even frame, then an odd one: each buffer gets every row.
        for frame in [7, 8] {
            let commands = if frame == 7 {
                vec![Command::set_visible(root, true)]
            } else {
                vec![]
            };
            scene.apply_commands(&commands, frame).unwrap();
            scene.update_transforms(&jobs);
            for h in [arm, crate_, finger] {
                assert!(recomputed(&scene, h), "frame {frame}");
            }
            for h in [root, arm, crate_, finger] {
                assert_eq!(radius_in(&scene, scene.parity(), h), 1.0);
            }
            assert_eq!(translation(&scene, arm), [20.0, 2.0, 0.0]);
            assert_eq!(translation(&scene, crate_), [20.0, 2.0, 3.0]);
            assert_eq!(translation(&scene, finger), [21.0, 2.0, 3.0]);
        }
    }

    #[test]
    fn a_tracked_object_and_its_ancestors_keep_updating_below_a_hidden_one() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (body, c1) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let (head, c2) = object(&mut scene, [0.0, 1.5, 0.0], body, MOVING);
        let (camera, c3) = object(&mut scene, [0.0, 0.1, 0.0], head, MOVING | flags::TRACKED);
        let (hand, c4) = object(&mut scene, [0.5, 1.0, 0.0], body, MOVING);
        scene.apply_commands(&[c1, c2, c3, c4], 1).unwrap();
        scene.update_transforms(&jobs);
        scene
            .apply_commands(&[Command::set_visible(body, false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        for frame in 3..6 {
            scene.set_position(head, [0.0, 1.5, frame as f32]).unwrap();
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            assert!(recomputed(&scene, head) && recomputed(&scene, camera));
            assert!(frame == 3 || !recomputed(&scene, hand), "frame {frame}");
            assert_eq!(translation(&scene, camera), [0.0, 1.6, frame as f32]);
        }
    }

    #[test]
    fn the_world_matrix_of_an_object_below_a_hidden_ancestor_follows_its_moves() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let [root, arm, _, finger] = hidden_tree(&mut scene, &jobs);
        scene
            .apply_commands(&[Command::set_visible(root, false)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        for frame in 3..6 {
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
        }
        scene.set_position(arm, [0.0, 5.0, 0.0]).unwrap();
        scene.begin_frame(6);
        scene.update_transforms(&jobs);
        assert!(!recomputed(&scene, arm));
        let m = scene.absolute_world_matrix(finger).unwrap();
        assert_eq!([m[3], m[7], m[11]], [11.0, 5.0, 1.0]);
        // The hidden root itself still updates, so its row gives its matrix.
        let m = scene.absolute_world_matrix(root).unwrap();
        assert_eq!([m[3], m[7], m[11]], [10.0, 0.0, 0.0]);
    }

    #[test]
    fn a_layer_change_keeps_the_structure_and_names_the_object_in_the_uploads() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (parent, c1) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let (child, c2) = object(&mut scene, [1.0, 0.0, 0.0], parent, SHOWN);
        scene.apply_commands(&[c1, c2], 1).unwrap();
        scene.update_transforms(&jobs);
        assert!(scene.take_structure_changed());
        let layers = |scene: &SceneStorage, h| scene.layers()[scene.resolve(h).unwrap() as usize];
        assert_eq!(layers(&scene, parent), DEFAULT_LAYERS);
        assert_eq!(scene.common_layers(), Some(DEFAULT_LAYERS));

        // The mask changes, the parent's alone, and the static object updates in this frame, so
        // the frame's uploads name it. No structure changed.
        scene
            .apply_commands(&[Command::set_layers(parent, 0b110)], 2)
            .unwrap();
        assert!(!scene.take_structure_changed());
        scene.update_transforms(&jobs);
        assert_eq!(layers(&scene, parent), 0b110);
        assert_eq!(layers(&scene, child), DEFAULT_LAYERS);
        assert!(scene.changed().get(scene.resolve(parent).unwrap()));
        assert_eq!(scene.common_layers(), None);

        // Setting the same mask again changes nothing.
        scene
            .apply_commands(&[Command::set_layers(parent, 0b110)], 3)
            .unwrap();
        scene.update_transforms(&jobs);
        assert!(!scene.changed().get(scene.resolve(parent).unwrap()));

        // Back on the default layer, every object shares one mask again. A destroyed object's
        // slot returns to the default mask for the next object that takes it.
        scene
            .apply_commands(
                &[
                    Command::set_layers(parent, DEFAULT_LAYERS),
                    Command::set_layers(child, 0),
                ],
                4,
            )
            .unwrap();
        assert_eq!(scene.common_layers(), None);
        let child_slot = scene.resolve(child).unwrap() as usize;
        scene.apply_commands(&[Command::destroy(child)], 5).unwrap();
        assert_eq!(scene.layers()[child_slot], DEFAULT_LAYERS);
        assert_eq!(scene.common_layers(), Some(DEFAULT_LAYERS));
    }

    #[test]
    fn the_presence_epoch_counts_visibility_and_layer_changes() {
        let mut scene = SceneStorage::with_capacity(8);
        let (a, c1) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let (b, c2) = object(&mut scene, [1.0; 3], Handle::NONE, SHOWN);
        let initial = scene.presence_epoch();
        scene.apply_commands(&[c1, c2], 1).unwrap();
        let created = scene.presence_epoch();
        assert!(created != initial);

        // Setting the visibility or layers that objects already have changes nothing.
        scene
            .apply_commands(
                &[
                    Command::set_visible(a, true),
                    Command::set_layers(a, DEFAULT_LAYERS),
                    Command::set_render_order(a, 1.0),
                ],
                2,
            )
            .unwrap();
        assert_eq!(scene.presence_epoch(), created);

        // Hiding an object counts, and so does showing it again.
        scene
            .apply_commands(&[Command::set_visible(a, false)], 3)
            .unwrap();
        let hidden = scene.presence_epoch();
        assert!(hidden != created);
        scene
            .apply_commands(&[Command::set_visible(a, true)], 4)
            .unwrap();
        let shown = scene.presence_epoch();
        assert!(shown != hidden);

        // A new layer mask counts, and setting the same mask again does not.
        scene
            .apply_commands(&[Command::set_layers(b, 0b110)], 5)
            .unwrap();
        let layered = scene.presence_epoch();
        assert!(layered != shown);
        scene
            .apply_commands(&[Command::set_layers(b, 0b110)], 6)
            .unwrap();
        assert_eq!(scene.presence_epoch(), layered);

        // A structural change counts too.
        scene.apply_commands(&[Command::destroy(a)], 7).unwrap();
        assert!(scene.presence_epoch() != layered);
    }

    #[test]
    fn failing_commands_are_reported_and_the_rest_apply() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (a, c1) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let reserved = scene.reserve().unwrap();
        let (b, c2) = object(&mut scene, [2.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let orphan = scene.reserve().unwrap();
        let batch = [
            c1,
            Command::set_mesh(reserved, 3),
            Command { op: 99, ..c1 },
            c1,
            c2,
            Command::set_material(b, 4),
            Command::create(orphan, reserved, 1, SHOWN),
        ];
        let err = scene.apply_commands(&batch, 1).unwrap_err();
        assert_eq!(err.index, 1);
        assert_eq!(err.error.code(), CoreError::NOT_CREATED);
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, b), [2.0, 0.0, 0.0]);
        assert_eq!(scene.materials()[scene.resolve(b).unwrap() as usize], 4);
        assert!(!scene.is_created(orphan));

        let errors: Vec<u32> = batch[2..4]
            .iter()
            .map(|c| scene.apply_commands(&[*c], 1).unwrap_err().error.code())
            .collect();
        assert_eq!(
            errors,
            [CoreError::UNKNOWN_COMMAND, CoreError::ALREADY_CREATED]
        );
        let stale = scene
            .apply_commands(&[Command::destroy(a), Command::destroy(a)], 2)
            .unwrap_err();
        assert_eq!(
            (stale.index, stale.error.code()),
            (1, CoreError::STALE_HANDLE)
        );
        let invalid = scene
            .apply_commands(&[Command::destroy(Handle::from_raw(0))], 2)
            .unwrap_err();
        assert_eq!(invalid.error.code(), CoreError::INVALID_HANDLE);
    }

    #[test]
    fn the_command_ring_wraps_around() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(64);
        let mut ring = CommandRing::with_capacity(6);
        assert_eq!(ring.capacity(), 8);
        let mut handles = Vec::new();
        for frame in 1..=5u32 {
            for _ in 0..5 {
                let (h, c) = object(&mut scene, [frame as f32, 0.0, 0.0], Handle::NONE, SHOWN);
                ring.push(c).unwrap();
                handles.push(h);
            }
            assert_eq!(ring.pending(), 5);
            scene.apply_ring(&ring, frame).unwrap();
            assert_eq!(ring.pending(), 0);
            scene.update_transforms(&jobs);
        }
        for (i, h) in handles.iter().enumerate() {
            assert_eq!(translation(&scene, *h)[0], (i / 5 + 1) as f32);
        }
        for _ in 0..8 {
            ring.push(Command::default()).unwrap();
        }
        assert_eq!(
            ring.push(Command::default()).unwrap_err().code(),
            CoreError::CAPACITY_EXCEEDED
        );
        // An unknown record reports its sequence number: 25 records came before it.
        let err = scene.apply_ring(&ring, 6).unwrap_err();
        assert_eq!(
            (err.index, err.error.code()),
            (25, CoreError::UNKNOWN_COMMAND)
        );
        assert_eq!(ring.pending(), 0);
    }

    #[test]
    fn levels_put_parents_first_and_dynamic_objects_first() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(32);
        let mut commands = Vec::new();
        let (root, c) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        commands.push(c);
        let mut parents = vec![root];
        for depth in 1..4 {
            let mut next = Vec::new();
            for (i, &p) in parents.iter().enumerate() {
                for k in 0..2 {
                    let f = if (i + k) % 2 == 0 { MOVING } else { SHOWN };
                    let (h, c) = object(&mut scene, [0.0, depth as f32, 0.0], p, f);
                    commands.push(c);
                    next.push(h);
                }
            }
            parents = next;
        }
        scene.apply_commands(&commands, 1).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(scene.level_count, 4);
        for level in &scene.levels[..scene.level_count] {
            let objects = &scene.order[level.start as usize..level.end as usize];
            let split = (level.dynamic_end - level.start) as usize;
            let dynamic = |s: &u32| scene.flags[*s as usize] & flags::DYNAMIC != 0;
            assert!(objects[..split].iter().all(dynamic));
            assert!(!objects[split..].iter().any(dynamic));
            assert!(objects[..split].is_sorted() && objects[split..].is_sorted());
            for &s in objects {
                let p = scene.parents[s as usize];
                if p != NO_PARENT {
                    assert_eq!(scene.depths[p as usize] + 1, scene.depths[s as usize]);
                }
            }
        }
        // Each leaf sits three levels down: the y translations add up to 1 + 2 + 3.
        for h in parents {
            assert_eq!(translation(&scene, h), [0.0, 6.0, 0.0]);
        }
    }

    #[test]
    fn a_frame_gap_recomputes_everything() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        let slot = scene.resolve(h).unwrap();
        scene.begin_frame(5);
        scene.update_transforms(&jobs);
        assert!(scene.changed().get(slot));
        scene.begin_frame(6);
        scene.update_transforms(&jobs);
        assert!(!scene.changed().get(slot));
        let s = slot as usize;
        assert_eq!(scene.world(0).matrix(s), scene.world(1).matrix(s));
    }

    #[test]
    fn a_frame_gap_hides_destroyed_rows_in_both_buffers() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        for frame in 1..=4 {
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
        }
        let slot = scene.resolve(h).unwrap() as usize;
        scene.apply_commands(&[Command::destroy(h)], 5).unwrap();
        scene.update_transforms(&jobs);
        // Frame 7 skips frame 6 and writes the same buffer as frame 5.
        scene.begin_frame(7);
        scene.update_transforms(&jobs);
        scene.begin_frame(8);
        scene.update_transforms(&jobs);
        assert_eq!(scene.world(0).radii()[slot], HIDDEN_RADIUS);
        assert_eq!(scene.world(1).radii()[slot], HIDDEN_RADIUS);
    }

    #[test]
    #[should_panic(expected = "start a frame")]
    fn updating_before_the_first_frame_panics() {
        SceneStorage::with_capacity(4).update_transforms(&JobSystem::new(0));
    }

    /// True when the object was recomputed in the current frame.
    fn recomputed(scene: &SceneStorage, h: Handle) -> bool {
        let slot = scene.resolve(h).unwrap();
        scene.changed_frames()[slot as usize] == scene.frame() && scene.changed().get(slot)
    }

    #[test]
    fn a_late_update_recomputes_moved_objects_without_children_alone() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(16);
        let (target, c1) = object(&mut scene, [0.0; 3], Handle::NONE, MOVING);
        let (rider, c2) = object(&mut scene, [0.0, 1.0, 0.0], target, SHOWN);
        let (camera, c3) = object(&mut scene, [0.0, 0.0, 10.0], Handle::NONE, MOVING);
        let (post, c4) = object(&mut scene, [5.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (sign, c5) = object(&mut scene, [0.0, 2.0, 0.0], post, SHOWN);
        let (lamp, c6) = object(&mut scene, [-5.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c1, c2, c3, c4, c5, c6], 1).unwrap();
        scene.update_transforms(&jobs);

        scene.set_position(target, [3.0, 0.0, 0.0]).unwrap();
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        // The late update reads this frame's world positions, and moves objects to match them.
        assert_eq!(translation(&scene, rider), [3.0, 1.0, 0.0]);
        scene.set_position(camera, [3.0, 0.0, 10.0]).unwrap();
        scene.set_position(rider, [0.0, 4.0, 0.0]).unwrap();
        scene.set_position(lamp, [-5.0, 1.0, 0.0]).unwrap();
        scene.update_late_transforms();
        assert_eq!(translation(&scene, camera), [3.0, 0.0, 10.0]);
        assert_eq!(translation(&scene, rider), [3.0, 4.0, 0.0]);
        assert_eq!(translation(&scene, lamp), [-5.0, 1.0, 0.0]);
        for h in [camera, rider, lamp] {
            assert!(recomputed(&scene, h), "a moved object uploads this frame");
        }
        // The static post and its sign did not move, so neither update recomputed them.
        assert!(!recomputed(&scene, post) && !recomputed(&scene, sign));
        assert!(!scene.dirty().any());

        // The next frame copies the late matrices into the other buffer.
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        let lamp_slot = scene.resolve(lamp).unwrap() as usize;
        assert_eq!(
            scene.world(0).matrix(lamp_slot),
            scene.world(1).matrix(lamp_slot)
        );
    }

    #[test]
    fn a_late_update_recomputes_the_objects_below_a_moved_branch() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(16);
        let (rig, c1) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let (camera, c2) = object(&mut scene, [0.0, 2.0, 8.0], rig, SHOWN);
        let (flash, c3) = object(&mut scene, [0.0, 0.0, -1.0], camera, SHOWN);
        let (tower, c4) = object(&mut scene, [20.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (floor, c5) = object(&mut scene, [0.0, 10.0, 0.0], tower, SHOWN);
        let (flag, c6) = object(&mut scene, [0.0, 1.0, 0.0], floor, SHOWN);
        scene.apply_commands(&[c1, c2, c3, c4, c5, c6], 1).unwrap();
        scene.update_transforms(&jobs);

        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        scene.set_position(rig, [1.0, 0.0, 0.0]).unwrap();
        // A moved object deeper than the rig, whose own parents did not move.
        scene.set_position(flag, [0.0, 3.0, 0.0]).unwrap();
        scene.update_late_transforms();
        assert_eq!(translation(&scene, camera), [1.0, 2.0, 8.0]);
        assert_eq!(translation(&scene, flash), [1.0, 2.0, 7.0]);
        assert_eq!(translation(&scene, flag), [20.0, 13.0, 0.0]);
        for h in [rig, camera, flash, flag] {
            assert!(recomputed(&scene, h));
        }
        assert!(!recomputed(&scene, tower) && !recomputed(&scene, floor));
    }

    #[test]
    fn a_late_update_skips_objects_that_are_not_created_yet() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[], 1).unwrap();
        scene.update_transforms(&jobs);
        // The object's position is written, but its create command waits for the next frame.
        scene.update_late_transforms();
        assert!(!scene.changed().any() && !scene.dirty().any());
        scene.apply_commands(&[c], 2).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, h), [1.0, 0.0, 0.0]);
        // With nothing moved, the late update leaves the frame's changes as they are.
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        scene.update_late_transforms();
        assert!(!scene.changed().any());
    }

    #[test]
    #[should_panic(expected = "start a frame")]
    fn a_late_update_before_the_first_frame_panics() {
        SceneStorage::with_capacity(4).update_late_transforms();
    }

    #[test]
    fn a_late_update_moves_a_tree_into_the_cell_its_root_crossed_into() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (rig, c1) = object(&mut scene, [100_000.5, 0.0, 0.0], Handle::NONE, SHOWN);
        let (camera, c2) = object(&mut scene, [0.0, 2.0, 8.0], rig, SHOWN);
        let (probe, c3) = object(&mut scene, [3.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c1, c2, c3], 1).unwrap();
        scene.update_transforms(&jobs);
        let (cell, _) = cell_and_translation(&scene, rig);
        assert_eq!(scene.cell_table().coords(cell), [98, 0, 0]);
        let crossed = |scene: &SceneStorage| {
            [rig, camera, probe].map(|h| scene.changed_cell(scene.resolve(h).unwrap()))
        };

        // The rig crosses into the next cell in the late update, and the camera below it follows.
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        assert_eq!(crossed(&scene), [false; 3]);
        scene.set_position(rig, [100_900.0, 0.0, 0.0]).unwrap();
        scene.set_position(probe, [4.0, 0.0, 0.0]).unwrap();
        scene.update_late_transforms();
        assert_eq!(crossed(&scene), [true, true, false]);
        let (next, local) = cell_and_translation(&scene, rig);
        assert_eq!(scene.cell_table().coords(next), [99, 0, 0]);
        assert_eq!(local, [-476.0, 0.0, 0.0]);
        assert_eq!(
            cell_and_translation(&scene, camera),
            (next, [-476.0, 2.0, 8.0])
        );
        assert_eq!(scene.cell_table().count(next), 2);
        assert_eq!(
            scene.cell_table().find([98, 0, 0]),
            None,
            "the old cell emptied"
        );
        assert_eq!(
            cell_and_translation(&scene, probe),
            (ORIGIN_CELL, [4.0, 0.0, 0.0])
        );
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        assert_eq!(crossed(&scene), [false; 3], "the next frame starts anew");
    }

    #[test]
    fn a_move_by_whole_cells_shows_in_the_cell_alone() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (prop, c1) = object(&mut scene, [3.0, 0.0, -2.0], Handle::NONE, SHOWN);
        let (other, c2) = object(&mut scene, [5.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c1, c2], 1).unwrap();
        scene.update_transforms(&jobs);
        let crossed = |scene: &SceneStorage| {
            [prop, other].map(|h| scene.changed_cell(scene.resolve(h).unwrap()))
        };
        assert_eq!(crossed(&scene), [false; 2]);
        scene.begin_frame(2);
        scene.set_position(prop, [3.0, -1024.0, -2.0]).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, prop), [3.0, 0.0, -2.0]);
        assert_eq!(crossed(&scene), [true, false]);
        // The next frame's update forgets the ones before.
        scene.begin_frame(3);
        scene.set_position(other, [5.0, 0.0, 2048.0]).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(crossed(&scene), [false, true]);
    }

    /// The cell index of an object, and its world translation relative to that cell's center.
    fn cell_and_translation(scene: &SceneStorage, h: Handle) -> (u32, [f32; 3]) {
        let slot = scene.resolve(h).unwrap() as usize;
        (scene.cells()[slot], translation(scene, h))
    }

    #[test]
    fn roots_take_the_cell_of_their_position_and_children_their_roots_cell() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(16);
        let (near, c1) = object(&mut scene, [3.0, 0.0, -2.0], Handle::NONE, SHOWN);
        let (far, c2) = object(
            &mut scene,
            [100_000.5, 0.0, -100_000.0],
            Handle::NONE,
            SHOWN,
        );
        let (child, c3) = object(&mut scene, [1.0, 2.0, 0.0], far, SHOWN);
        let (grandchild, c4) = object(&mut scene, [700.0, 0.0, 0.0], child, SHOWN);
        scene.apply_commands(&[c1, c2, c3, c4], 1).unwrap();
        scene.update_transforms(&jobs);

        assert_eq!(
            cell_and_translation(&scene, near),
            (ORIGIN_CELL, [3.0, 0.0, -2.0])
        );
        // 100,000.5 m is 98 cells and -351.5 m out; -100,000 m is -98 cells and 352 m.
        let (cell, local) = cell_and_translation(&scene, far);
        assert_eq!(scene.cell_table().coords(cell), [98, 0, -98]);
        assert_eq!(local, [-351.5, 0.0, 352.0]);
        // Children keep their root's cell, even 700 m further out.
        assert_eq!(
            cell_and_translation(&scene, child),
            (cell, [-350.5, 2.0, 352.0])
        );
        assert_eq!(
            cell_and_translation(&scene, grandchild),
            (cell, [349.5, 2.0, 352.0])
        );
        assert_eq!(scene.cell_table().count(cell), 3);
        let absolute = scene.absolute_world_matrix(grandchild).unwrap();
        assert_eq!(
            [absolute[3], absolute[7], absolute[11]],
            [100_701.5, 2.0, -100_000.0]
        );

        // The root crosses into the next cell, and its tree follows in the same update.
        scene
            .set_position(far, [100_900.0, 0.0, -100_000.0])
            .unwrap();
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        let (next, local) = cell_and_translation(&scene, far);
        assert_eq!(scene.cell_table().coords(next), [99, 0, -98]);
        assert_eq!(local, [-476.0, 0.0, 352.0]);
        assert_eq!(cell_and_translation(&scene, grandchild).0, next);
        assert_eq!(scene.cell_table().count(next), 3);
        assert_eq!(
            scene.cell_table().find([98, 0, -98]),
            None,
            "the old cell emptied"
        );

        // Destroying the tree gives the cell back.
        scene
            .apply_commands(
                &[
                    Command::destroy(grandchild),
                    Command::destroy(child),
                    Command::destroy(far),
                ],
                3,
            )
            .unwrap();
        scene.update_transforms(&jobs);
        assert!(scene.cell_table().origin_only());
    }

    #[test]
    fn a_child_of_a_turned_root_far_out_keeps_its_precision() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (root, c1) = object(&mut scene, [1.0e6, 0.0, -2.0e6], Handle::NONE, SHOWN);
        let (child, c2) = object(&mut scene, [0.3, 0.0, 0.2], root, SHOWN);
        // A turn of 0.5 radians about +Y.
        let (sin, cos) = (0.25f32.sin(), 0.25f32.cos());
        scene.set_rotation(root, [0.0, sin, 0.0, cos]).unwrap();
        scene.apply_commands(&[c1, c2], 1).unwrap();
        scene.update_transforms(&jobs);
        // The child's place, worked out in 64-bit floats from the same rotation.
        let (s, c) = (f64::from(2.0 * sin * cos), f64::from(cos * cos - sin * sin));
        let expected = [1.0e6 + 0.3 * c + 0.2 * s, 0.0, -2.0e6 - 0.3 * s + 0.2 * c];
        let m = scene.absolute_world_matrix(child).unwrap();
        for (axis, want) in [(3, expected[0]), (11, expected[2])] {
            // 32-bit world positions 1,000 km out move in steps of 6 cm; the cell keeps 0.1 mm.
            assert!((m[axis] - want).abs() < 1e-4, "{} != {want}", m[axis]);
        }
    }

    #[test]
    fn a_child_moved_under_a_far_root_takes_its_cell() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (far, c1) = object(&mut scene, [0.0, 6_378_137.0, 0.0], Handle::NONE, SHOWN);
        let (near, c2) = object(&mut scene, [0.0, 0.0, 0.0], Handle::NONE, SHOWN);
        let (child, c3) = object(&mut scene, [0.0, 1.0, 0.0], near, SHOWN);
        scene.apply_commands(&[c1, c2, c3], 1).unwrap();
        scene.update_transforms(&jobs);
        let far_cell = cell_and_translation(&scene, far).0;
        assert_eq!(scene.cell_table().coords(far_cell), [0, 6229, 0]);
        assert_eq!(cell_and_translation(&scene, child).0, ORIGIN_CELL);

        scene
            .apply_commands(&[Command::set_parent(child, far)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        let (cell, local) = cell_and_translation(&scene, child);
        assert_eq!(cell, far_cell);
        // 6,378,138 m is 6,229 cells less 358 m.
        assert_eq!(local, [0.0, -358.0, 0.0]);
        // Made a root again, it takes the cell of its own position: the origin cell.
        scene
            .apply_commands(&[Command::set_parent(child, Handle::NONE)], 3)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(
            cell_and_translation(&scene, child),
            (ORIGIN_CELL, [0.0, 1.0, 0.0])
        );
        assert_eq!(scene.cell_table().count(far_cell), 1);
    }

    /// Creates a root at the 64-bit `position` in frame 1 and updates the scene.
    fn far_root(scene: &mut SceneStorage, position: [f64; 3]) -> Handle {
        let h = scene.reserve().unwrap();
        scene.set_position64(h, position).unwrap();
        scene.set_local_radius(h, 1.0).unwrap();
        let create = Command::create(h, Handle::NONE, 7, SHOWN);
        scene.apply_commands(&[create], 1).unwrap();
        scene.update_transforms(&JobSystem::new(0));
        h
    }

    /// The largest difference along any axis between an object's world position and `want`.
    fn world_error(scene: &SceneStorage, h: Handle, want: [f64; 3]) -> f64 {
        let m = scene.absolute_world_matrix(h).unwrap();
        (0..3)
            .map(|k| (m[k * 4 + 3] - want[k]).abs())
            .fold(0.0, f64::max)
    }

    #[test]
    fn large_world_roots_keep_their_64_bit_positions_at_the_earths_radius() {
        // A root at the Earth's radius, 0.3 m past a whole meter on the far axis.
        let position = [1_234.567_8, 6_378_137.3, -98_765.432_1];
        let mut large = SceneStorage::with_large_world(4);
        let h = far_root(&mut large, position);
        assert!(large.is_large_world());
        let slot = large.resolve(h).unwrap();
        let row = slot as usize * 3..slot as usize * 3 + 3;
        // The setter splits the position into whole cells and a rest of at most half a cell.
        assert_eq!(large.position_cells()[row.clone()], [1, 6229, -96]);
        let rest = &large.positions()[row];
        assert!(rest.iter().all(|v| v.abs() <= cells::HALF_CELL), "{rest:?}");
        let stored = large.position64(slot);
        assert!(
            (0..3).all(|k| (stored[k] - position[k]).abs() < 3e-5),
            "{stored:?}"
        );
        // The root's cell is the cell of its whole position, and its world position keeps 0.1 mm.
        let cell = large.cells()[slot as usize];
        assert_eq!(large.cell_table().coords(cell), [1, 6229, -96]);
        assert!(world_error(&large, h, position) < 1e-4);

        // Without the mode, the same position rounds to 32 bits: 6,378 km out, in 0.5 m steps.
        let mut plain = SceneStorage::with_capacity(4);
        assert!(!plain.is_large_world() && plain.position_cells().is_empty());
        let h = far_root(&mut plain, position);
        assert!(world_error(&plain, h, position) > 0.1);
    }

    #[test]
    fn large_world_objects_move_in_steps_of_a_millimeter_at_the_earths_radius() {
        let jobs = JobSystem::new(0);
        let start = [0.0, 6_378_137.0, 0.0];
        let mut scene = SceneStorage::with_large_world(8);
        let root = far_root(&mut scene, start);
        // A child 600 m from its root: its position holds whole cells too.
        let child = scene.reserve().unwrap();
        scene.set_position64(child, [600.25, 0.0, 0.0]).unwrap();
        scene.set_local_radius(child, 1.0).unwrap();
        let create = Command::create(child, root, 7, SHOWN);
        scene.apply_commands(&[create], 2).unwrap();
        scene.update_transforms(&jobs);
        // The root crosses cell boundaries in steps of 1 mm along the far axis; each step moves
        // both objects by 1 mm, where 32-bit positions would hold still or jump by 0.5 m.
        for step in 1..=600u32 {
            let y = start[1] + 300.0 + f64::from(step) * 1e-3;
            scene.set_position64(root, [0.0, y, 0.0]).unwrap();
            scene.begin_frame(2 + step);
            scene.update_transforms(&jobs);
            assert!(
                world_error(&scene, root, [0.0, y, 0.0]) < 1e-4,
                "step {step}"
            );
            assert!(
                world_error(&scene, child, [600.25, y, 0.0]) < 1e-4,
                "step {step}"
            );
        }
        let cell = scene.cells()[scene.resolve(root).unwrap() as usize];
        assert_eq!(scene.cell_table().coords(cell), [0, 6229, 0]);
    }

    #[test]
    fn large_world_objects_keep_their_world_place_under_a_new_parent() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_large_world(8);
        let ship_at = [2_000_000.0, 6_378_137.0, -1_000_000.0];
        let ship = far_root(&mut scene, ship_at);
        let crate_at = [2_000_003.25, 6_378_138.5, -1_000_000.125];
        let crate_ = scene.reserve().unwrap();
        scene.set_position64(crate_, crate_at).unwrap();
        scene.set_local_radius(crate_, 1.0).unwrap();
        scene.set_rotation(ship, turn(0.0, 1.0, 0.0, 0.5)).unwrap();
        let create = Command::create(crate_, Handle::NONE, 7, SHOWN);
        scene.apply_commands(&[create], 2).unwrap();
        scene.update_transforms(&jobs);

        // Under the ship, the crate's local position is small: no whole cells.
        let keep = Command::set_parent_keeping_world(crate_, ship);
        scene.apply_commands(&[keep], 3).unwrap();
        scene.update_transforms(&jobs);
        let slot = scene.resolve(crate_).unwrap() as usize;
        assert_eq!(scene.position_cells()[slot * 3..slot * 3 + 3], [0; 3]);
        assert!(world_error(&scene, crate_, crate_at) < 1e-4);
        // A root again, it takes its whole position back, split into cells and a rest.
        let keep = Command::set_parent_keeping_world(crate_, Handle::NONE);
        scene.apply_commands(&[keep], 4).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(
            scene.position_cells()[slot * 3..slot * 3 + 3],
            [1953, 6229, -977]
        );
        assert!(world_error(&scene, crate_, crate_at) < 1e-4);
        // A destroyed object's slot starts again at the origin.
        scene
            .apply_commands(&[Command::destroy(crate_)], 5)
            .unwrap();
        assert_eq!(scene.position_cells()[slot * 3..slot * 3 + 3], [0; 3]);
    }

    /// True when two world matrices, relative to the origin, differ by at most `tolerance`.
    fn same_matrix(a: &[f64; 12], b: &[f64; 12], tolerance: f64) -> bool {
        a.iter().zip(b).all(|(x, y)| (x - y).abs() <= tolerance)
    }

    /// A quaternion that turns by `angle` radians about the axis `(x, y, z)` of length 1.
    fn turn(x: f32, y: f32, z: f32, angle: f32) -> [f32; 4] {
        let (sin, cos) = (angle * 0.5).sin_cos();
        [x * sin, y * sin, z * sin, cos]
    }

    #[test]
    fn keeping_the_world_place_under_a_new_parent() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (arm, c1) = object(&mut scene, [10.0, 2.0, -3.0], Handle::NONE, SHOWN);
        let (hand, c2) = object(&mut scene, [3.0, 4.0, 5.0], Handle::NONE, SHOWN);
        let (finger, c3) = object(&mut scene, [0.0, 0.5, 0.0], hand, SHOWN);
        scene.set_rotation(arm, turn(0.0, 1.0, 0.0, 1.2)).unwrap();
        scene.set_scale(arm, [2.0, 2.0, 2.0]).unwrap();
        scene.set_rotation(hand, turn(0.6, 0.0, 0.8, 0.7)).unwrap();
        scene.set_scale(hand, [0.5, 0.5, 0.5]).unwrap();
        scene.apply_commands(&[c1, c2, c3], 1).unwrap();
        scene.update_transforms(&jobs);
        let hand_before = scene.absolute_world_matrix(hand).unwrap();
        let finger_before = scene.absolute_world_matrix(finger).unwrap();

        scene
            .apply_commands(&[Command::set_parent_keeping_world(hand, arm)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        // The hand and its child keep their places, turns and sizes in the world.
        let hand_after = scene.absolute_world_matrix(hand).unwrap();
        assert!(
            same_matrix(&hand_after, &hand_before, 1e-5),
            "{hand_after:?}"
        );
        let finger_after = scene.absolute_world_matrix(finger).unwrap();
        assert!(same_matrix(&finger_after, &finger_before, 1e-5));
        // The local scale undoes the arm's: 0.5 in the world is 0.25 of the arm's 2.
        let slot = scene.resolve(hand).unwrap() as usize;
        let scale = &scene.scales()[slot * 3..slot * 3 + 3];
        assert!(scale.iter().all(|s| (s - 0.25).abs() < 1e-6), "{scale:?}");
        assert_eq!(scene.depths()[slot], 1);

        // Now the hand moves with the arm.
        scene.set_position(arm, [11.0, 2.0, -3.0]).unwrap();
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        let moved = scene.absolute_world_matrix(hand).unwrap();
        assert!((moved[3] - hand_before[3] - 1.0).abs() < 1e-5);

        // Made a root again, it keeps its place: its local transform is its world transform.
        let world = scene.absolute_world_matrix(hand).unwrap();
        scene
            .apply_commands(&[Command::set_parent_keeping_world(hand, Handle::NONE)], 4)
            .unwrap();
        scene.update_transforms(&jobs);
        let root = scene.absolute_world_matrix(hand).unwrap();
        assert!(same_matrix(&root, &world, 1e-5), "{root:?}");
        let position = &scene.positions()[slot * 3..slot * 3 + 3];
        assert!((position[0] as f64 - world[3]).abs() < 1e-5);
    }

    #[test]
    fn keeping_the_world_place_far_from_the_origin_stays_precise() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        // A turned ship 1,000 km out, and a crate 3 m from it, both roots.
        let (ship, c1) = object(&mut scene, [1.0e6, 0.0, -2.0e6], Handle::NONE, SHOWN);
        let (crate_, c2) = object(&mut scene, [1.0e6 + 3.0, 1.0, -2.0e6], Handle::NONE, SHOWN);
        scene.set_rotation(ship, turn(0.0, 1.0, 0.0, 0.5)).unwrap();
        scene.apply_commands(&[c1, c2], 1).unwrap();
        scene.update_transforms(&jobs);
        let before = scene.absolute_world_matrix(crate_).unwrap();

        scene
            .apply_commands(&[Command::set_parent_keeping_world(crate_, ship)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        // The crate's local position is small, so it keeps its place to a tenth of a millimeter,
        // where a 32-bit position relative to the origin would move in steps of 6 cm.
        let after = scene.absolute_world_matrix(crate_).unwrap();
        assert!(
            same_matrix(&after, &before, 1e-4),
            "{after:?} != {before:?}"
        );
        let slot = scene.resolve(crate_).unwrap() as usize;
        let local = &scene.positions()[slot * 3..slot * 3 + 3];
        let distance = local.iter().map(|v| v * v).sum::<f32>().sqrt();
        assert!((distance - 10.0f32.sqrt()).abs() < 1e-5, "{local:?}");
    }

    #[test]
    fn keeping_the_world_place_sees_the_changes_made_before_it() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (box_, c1) = object(&mut scene, [1.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c1], 1).unwrap();
        scene.update_transforms(&jobs);
        // A parent created in the same frame, and a move of the box before the change applies.
        let (holder, c2) = object(&mut scene, [0.0, 5.0, 0.0], Handle::NONE, SHOWN);
        scene.set_position(box_, [2.0, 0.0, 0.0]).unwrap();
        scene
            .apply_commands(&[c2, Command::set_parent_keeping_world(box_, holder)], 2)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(translation(&scene, box_), [2.0, 0.0, 0.0]);
        let slot = scene.resolve(box_).unwrap() as usize;
        assert_eq!(
            &scene.positions()[slot * 3..slot * 3 + 3],
            &[2.0, -5.0, 0.0]
        );
        // A flat parent leaves the local transform alone, as nothing can undo its scale.
        let (flat, c3) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        scene.set_scale(flat, [1.0, 0.0, 1.0]).unwrap();
        scene
            .apply_commands(&[c3, Command::set_parent_keeping_world(box_, flat)], 3)
            .unwrap();
        assert_eq!(
            &scene.positions()[slot * 3..slot * 3 + 3],
            &[2.0, -5.0, 0.0]
        );
    }

    #[test]
    fn flags_change_only_the_bits_that_they_name() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        assert!(scene.take_structure_changed());
        let slot = scene.resolve(h).unwrap() as usize;
        let everything = flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS | flags::DYNAMIC;
        scene
            .apply_commands(&[Command::set_flags(h, everything, everything)], 2)
            .unwrap();
        // Flags with operations of their own, such as dynamic, do not change this way.
        assert_eq!(
            scene.flags()[slot],
            SHOWN | flags::CAST_SHADOWS | flags::RECEIVE_SHADOWS
        );
        scene
            .apply_commands(&[Command::set_flags(h, flags::CAST_SHADOWS, 0)], 3)
            .unwrap();
        assert_eq!(scene.flags()[slot], SHOWN | flags::RECEIVE_SHADOWS);
        // Shadow flags and bounds flags change the structure; other bits keep it.
        assert!(scene.take_structure_changed());
        scene
            .apply_commands(&[Command::set_flags(h, flags::DYNAMIC, 0)], 4)
            .unwrap();
        assert!(!scene.take_structure_changed());
        scene
            .apply_commands(&[Command::set_flags(h, flags::UNCULLED, 0)], 5)
            .unwrap();
        assert!(scene.take_structure_changed());
        // Outlining an object moves it into the outline's draw tables.
        let outlined = flags::OUTLINED;
        scene
            .apply_commands(&[Command::set_flags(h, outlined, outlined)], 6)
            .unwrap();
        assert_eq!(scene.flags()[slot] & outlined, outlined);
        assert!(scene.take_structure_changed());
    }

    #[test]
    fn bounds_of_their_own_and_unculled_objects_give_their_spheres() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [10.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.set_scale(h, [2.0, 2.0, 2.0]).unwrap();
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        let s = scene.resolve(h).unwrap() as usize;
        assert_eq!(scene.current_world().sphere(s), [10.0, 0.0, 0.0, 2.0]);

        // A sphere of its own: its centre moves and scales with the object.
        scene.local_centers_mut()[s * 3 + 1] = 1.5;
        scene.local_radii_mut()[s] = 3.0;
        let own = Command::set_flags(h, flags::CUSTOM_BOUNDS, flags::CUSTOM_BOUNDS);
        scene.apply_commands(&[own], 2).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(scene.current_world().sphere(s), [10.0, 3.0, 0.0, 6.0]);

        // Never culled: a sphere wider than any scene, unless the object is hidden.
        let unculled = Command::set_flags(h, flags::UNCULLED, flags::UNCULLED);
        scene.apply_commands(&[unculled], 3).unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(scene.current_world().sphere(s)[3], UNBOUNDED_RADIUS);
        scene
            .apply_commands(&[Command::set_visible(h, false)], 4)
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(scene.current_world().sphere(s)[3], HIDDEN_RADIUS);

        // A new mesh brings its own bounds back: the centre the caller zeroed and its radius.
        scene.local_centers_mut()[s * 3 + 1] = 0.0;
        scene.local_radii_mut()[s] = 0.5;
        scene
            .apply_commands(
                &[
                    Command::set_visible(h, true),
                    Command::set_flags(h, flags::UNCULLED, 0),
                    Command::set_mesh(h, 3),
                ],
                5,
            )
            .unwrap();
        scene.update_transforms(&jobs);
        assert_eq!(scene.flags()[s] & flags::BOUNDS, 0);
        assert_eq!(scene.current_world().sphere(s), [10.0, 0.0, 0.0, 1.0]);
    }

    #[test]
    fn a_skinned_object_keeps_its_instance_and_a_sphere_of_its_own_until_it_stops() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [10.0, 0.0, 0.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        assert!(scene.take_structure_changed());
        let s = scene.resolve(h).unwrap();

        // Skinning changes the structure: the object then draws from a bucket of its own.
        scene
            .apply_commands(&[Command::set_skin(h, Some(4))], 2)
            .unwrap();
        assert!(scene.take_structure_changed());
        assert_eq!(scene.skins()[s as usize], 5);
        assert_ne!(scene.flags()[s as usize] & flags::CUSTOM_BOUNDS, 0);
        // The animation step's sphere reaches the world at the next transform update, static
        // object or not.
        scene.update_transforms(&jobs);
        scene.set_local_sphere(s, [0.0, 1.0, 0.0], 2.0);
        scene.update_transforms(&jobs);
        assert_eq!(
            scene.current_world().sphere(s as usize),
            [10.0, 1.0, 0.0, 2.0]
        );
        // A new mesh keeps the sphere that the step writes.
        scene
            .apply_commands(
                &[Command {
                    op: op::SET_MESH,
                    handle: h.raw(),
                    a: 3,
                    b: 0,
                }],
                3,
            )
            .unwrap();
        assert_ne!(scene.flags()[s as usize] & flags::CUSTOM_BOUNDS, 0);

        scene
            .apply_commands(&[Command::set_skin(h, None)], 4)
            .unwrap();
        assert!(scene.take_structure_changed());
        assert_eq!(scene.skins()[s as usize], 0);
        assert_eq!(scene.flags()[s as usize] & flags::CUSTOM_BOUNDS, 0);
        scene
            .apply_commands(&[Command::set_skin(h, Some(0)), Command::destroy(h)], 5)
            .unwrap();
        assert_eq!(scene.skins()[s as usize], 0);
    }

    #[test]
    fn a_morphed_object_keeps_its_weights_and_a_sphere_of_its_own_while_skinned_or_morphed() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        assert!(scene.take_structure_changed());
        let s = scene.resolve(h).unwrap() as usize;

        // A block of weights changes the structure, as a skin does, and the object's sphere
        // comes from the frame's weights from then on.
        scene
            .apply_commands(&[Command::set_morph(h, Some(2))], 2)
            .unwrap();
        assert!(scene.take_structure_changed());
        assert_eq!(scene.morphs()[s], 3);
        assert_ne!(scene.flags()[s] & flags::CUSTOM_BOUNDS, 0);
        // A skin as well, then none: the weights still shape the object.
        scene
            .apply_commands(
                &[Command::set_skin(h, Some(0)), Command::set_skin(h, None)],
                3,
            )
            .unwrap();
        assert_ne!(scene.flags()[s] & flags::CUSTOM_BOUNDS, 0);
        scene
            .apply_commands(&[Command::set_morph(h, None)], 4)
            .unwrap();
        assert!(scene.take_structure_changed());
        assert_eq!(scene.morphs()[s], 0);
        assert_eq!(scene.flags()[s] & flags::CUSTOM_BOUNDS, 0);
        // A destroyed object's slot forgets its block.
        scene
            .apply_commands(&[Command::set_morph(h, Some(0)), Command::destroy(h)], 5)
            .unwrap();
        assert_eq!(scene.morphs()[s], 0);
    }

    #[test]
    fn render_orders_are_kept_without_a_structure_change() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (h, c) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        assert!(scene.take_structure_changed());
        let slot = scene.resolve(h).unwrap() as usize;
        scene
            .apply_commands(&[Command::set_render_order(h, -2.5)], 2)
            .unwrap();
        assert_eq!(scene.render_orders()[slot], -2.5);
        assert!(!scene.take_structure_changed());
        // A destroyed object's slot starts again from the defaults.
        scene.apply_commands(&[Command::destroy(h)], 3).unwrap();
        assert_eq!(scene.render_orders()[slot], 0.0);
    }

    #[test]
    fn an_object_on_an_overlays_layers_moves_apart_from_the_scenes_objects() {
        const MENU: u32 = 1 << 8;
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        let (rock, a) = object(&mut scene, [0.0; 3], Handle::NONE, SHOWN);
        let menu = scene.reserve().unwrap();
        let group = Command::create(menu, Handle::NONE, 0, SHOWN);
        let (title, b) = object(&mut scene, [1.0; 3], menu, SHOWN);
        let mesh = |handle| Command::set_mesh(handle, 1);
        let layers = Command::set_layers(title, MENU);
        scene
            .apply_commands(&[a, group, b, mesh(rock), mesh(title), layers], 1)
            .unwrap();
        scene.update_transforms(&jobs);
        scene.take_structure_changed();
        assert!(!scene.overlay_rows_changed(), "no overlay exists yet");

        // The renderer's tables change with the overlays' layers, and not when they stay.
        scene.set_overlay_layers(MENU);
        assert!(scene.take_structure_changed());
        scene.set_overlay_layers(MENU);
        assert!(!scene.take_structure_changed());
        let slot = |handle| scene.resolve(handle).unwrap() as usize;
        assert_eq!(
            [scene.in_overlay(slot(rock)), scene.in_overlay(slot(title))],
            [false, true]
        );

        // The transforms keep a row for each parity, so an object that moved settles two frames on.
        let mut moved = |frame, handle, position| {
            if let Some(handle) = handle {
                scene.set_position(handle, position).unwrap();
            }
            scene.begin_frame(frame);
            scene.update_transforms(&jobs);
            [scene.scene_rows_changed(), scene.overlay_rows_changed()]
        };
        for frame in 2..5 {
            moved(frame, None, [0.0; 3]);
        }
        assert_eq!(moved(5, None, [0.0; 3]), [false, false]);
        assert_eq!(moved(6, Some(title), [2.0; 3]), [false, true]);
        for frame in 7..10 {
            moved(frame, None, [0.0; 3]);
        }
        assert_eq!(moved(10, Some(rock), [3.0; 3]), [true, false]);
        for frame in 11..14 {
            moved(frame, None, [0.0; 3]);
        }
        // The group stays on the scene's layer, and only the title under it draws.
        assert_eq!(moved(14, Some(menu), [4.0; 3]), [false, true]);
    }

    #[test]
    fn a_full_cell_table_keeps_new_roots_in_the_origin_cell() {
        let jobs = JobSystem::new(0);
        let mut scene = SceneStorage::with_capacity(8);
        // Every cell but the origin cell is taken.
        for k in 1..crate::cells::MAX_CELLS as i32 {
            scene.cell_table_mut().acquire([k, 0, 7]).unwrap();
        }
        let (h, c) = object(&mut scene, [0.0, 0.0, 3_072.0], Handle::NONE, SHOWN);
        scene.apply_commands(&[c], 1).unwrap();
        scene.update_transforms(&jobs);
        // The object keeps its place, relative to the origin, with 32-bit precision.
        assert_eq!(
            cell_and_translation(&scene, h),
            (ORIGIN_CELL, [0.0, 0.0, 3_072.0])
        );
        let slot = scene.resolve(h).unwrap() as usize;
        assert_eq!(scene.current_world().sphere(slot)[2], 3_072.0);
        assert_eq!(scene.cell_table().refused(), 1);
        // A move out there asks for the cell again, and leaves the object in the origin cell.
        scene.set_position(h, [0.0, 0.0, 3_072.5]).unwrap();
        scene.begin_frame(2);
        scene.update_transforms(&jobs);
        assert_eq!(scene.cell_table().refused(), 2);
        assert_eq!(scene.current_world().sphere(slot)[2], 3_072.5);
        assert!(!scene.changed_cell(slot as u32));
        // Once a cell frees up, the next update of the object moves it there.
        scene.cell_table_mut().release(5);
        scene.set_position(h, [0.0, 0.0, 3_073.0]).unwrap();
        scene.begin_frame(3);
        scene.update_transforms(&jobs);
        assert!(scene.changed_cell(slot as u32));
        let (cell, local) = cell_and_translation(&scene, h);
        assert_eq!(scene.cell_table().coords(cell), [0, 0, 3]);
        assert_eq!(local, [0.0, 0.0, 1.0]);
    }

    #[test]
    fn a_mirrored_object_marks_its_slot_and_flags_a_change_of_sign() {
        let jobs = JobSystem::new(0);
        for flags in [SHOWN, MOVING] {
            let mut scene = SceneStorage::with_capacity(4);
            let (root, first) = object(&mut scene, [0.0; 3], Handle::NONE, flags);
            let (child, second) = object(&mut scene, [1.0, 0.0, 0.0], root, flags);
            scene.apply_commands(&[first, second], 1).unwrap();
            scene.update_transforms(&jobs);
            let slots = [root, child].map(|h| scene.resolve(h).unwrap());
            let marks = |scene: &SceneStorage| slots.map(|slot| scene.mirrored().get(slot));
            assert_eq!(marks(&scene), [false, false]);
            assert!(!scene.take_mirror_changed());
            // A mirrored parent mirrors its child, and a child mirrored again is not.
            let frames = [
                ([-1.0, 1.0, 1.0], [1.0; 3], [true, true], true),
                ([-1.0, 1.0, 1.0], [1.0, -1.0, 1.0], [true, false], true),
                ([-1.0, 1.0, 1.0], [1.0, -1.0, 1.0], [true, false], false),
                ([-1.0, -1.0, 1.0], [1.0; 3], [false, false], true),
                ([0.0, 1.0, 1.0], [1.0; 3], [false, false], false),
            ];
            for (k, (parent, own, expected, changes)) in frames.into_iter().enumerate() {
                scene.set_scale(root, parent).unwrap();
                scene.set_scale(child, own).unwrap();
                scene.begin_frame(k as u32 + 2);
                scene.update_transforms(&jobs);
                assert_eq!(marks(&scene), expected, "frame {k}");
                assert_eq!(scene.take_mirror_changed(), changes, "frame {k}");
            }
            // A late update marks the objects that it moves too.
            scene.set_scale(root, [1.0, 1.0, -1.0]).unwrap();
            scene.update_late_transforms();
            assert_eq!(marks(&scene), [true, true]);
            assert!(scene.take_mirror_changed());
        }
    }
}
