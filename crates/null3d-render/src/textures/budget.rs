//! The texture memory budget: the GPU bytes that the textures may take, which the quality preset
//! sets. When the textures pass it, the store drops the largest mip levels of some textures, and
//! when room returns, it loads them again.
//!
//! # The band
//!
//! Past the budget, the store first makes every array that textures share as small as its textures,
//! then drops one level at a time while the textures still pass the budget. So textures that fit
//! keep their levels. It gives levels back only while the textures fit 5% below the budget with
//! them, so a small change of the scene does not drop and restore the same levels in turn. Each
//! frame takes at most [`STEPS_PER_FRAME`] steps, so a burst of loads spreads its copies over frames.
//!
//! # The order
//!
//! Godot's texture streaming sets the order of the drops. The store drops a level of the texture
//! that ranks first by, in turn: a texture that holds more detail than any view needs, the frames
//! since a view last saw it, its GPU bytes, its dropped levels (fewer first), and its slot. A
//! texture drops at most [`MAX_DROPPED_LEVELS`] levels, keeps whole blocks of a compressed format,
//! and a texture smaller than [`MIN_DROP_BYTES`] keeps its levels. Godot learns what each texture
//! needs from the GPU, which writes it from the fragment shaders with storage atomics. WebGL2 and
//! WebGPU's compatibility mode lack them, so the store estimates it on the CPU instead (below).
//!
//! # What drops
//!
//! Only a texture whose texels the page can load again drops, so every level it drops can come
//! back: a texture from a file. A texture that a sketch makes from an image or data keeps its
//! levels, and counts toward the budget. A texture drops a level in one of three ways:
//!
//! - Other texels on the GPU move to the array of the next smaller size: the recorded frame copies
//!   every level but the largest. The move needs no download.
//! - Texels that bring their own levels, and wait in engine memory for their upload, lose their
//!   largest level there.
//! - Texels of a format that takes writes only, compressed or shared-exponent, load again without
//!   their largest levels when they are on the GPU, because no GPU path copies them: compatibility
//!   mode and WebGL2 cannot.
//!
//! # Loads again
//!
//! A level comes back when the page loads the texture's file again. The store asks for it, and the
//! page gives the texels of the levels that it wants to a hidden texture of that size. Once they
//! are on the GPU, the texture swaps places with the hidden texture, which is then destroyed. So
//! the texture draws with its old levels until the new ones are ready, and never draws without its
//! map. A texture whose texels a new GPU device lost loads again in the same way.
//!
//! # The estimate of need
//!
//! Over a few frames, the store reads every scene object and instance row whose material maps a
//! texture: its bounding sphere, against the camera's view. An object inside the view covers about
//! `diameter / (distance * tan(fov / 2))` of the canvas's height, and the texture needs about one
//! texel per pixel across the object. The estimate assumes that the texture spans the object once,
//! and keeps one more level than that. A texture that no object in the view maps needs no level
//! the budget would drop.

use null3d_core::cells::{CellCoords, CellPosition};
use null3d_core::culling::Frustum;
use null3d_core::frames::next_frame;
use null3d_core::instances::BatchTable;
use null3d_core::scene::SceneStorage;
use null3d_core::world::WorldArrays;

use super::*;
use crate::camera::Lens;
use crate::frame::drawn_material;
use crate::materials::MaterialTable;

/// The most mip levels that the budget drops from one texture.
pub const MAX_DROPPED_LEVELS: u32 = 3;
/// The band below the budget inside which the store gives no level back, in percent.
pub const BAND_PERCENT: u64 = 5;
/// What stands for no budget while levels come back: past any GPU, and low enough that the band
/// below it and a sum of texture sizes stay within 64 bits.
const NO_BUDGET: u64 = u64::MAX >> 8;
/// The GPU bytes under which a texture keeps its levels: dropping them would save little.
pub const MIN_DROP_BYTES: u64 = 64 * 1024;
/// The drops and loads again that one frame starts, at most.
pub const STEPS_PER_FRAME: u32 = 8;
/// The bounding spheres that the estimate of need reads in one frame, at most.
pub const SPHERES_PER_FRAME: u32 = 4096;
/// The pixels of an object that the camera stands inside, which needs every level.
const INSIDE: f32 = f32::MAX;

/// How many frames before `frame` a texture was last seen, measured around the circle of frame
/// numbers, so the count stays right where it goes round. A texture never seen counts as unseen
/// the longest.
fn frames_unseen(frame: u32, seen: u32) -> u32 {
    if seen == 0 {
        u32::MAX
    } else {
        frame.wrapping_sub(seen)
    }
}

/// A texture's place in the order of drops, which ranks the greatest first: more detail than any
/// view needs, then the frames unseen, the GPU bytes, the levels left to drop, and the lower slot.
type DropRank = (bool, u32, u64, u32, u32);

/// How a texture drops its largest level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Drop {
    /// It moves to a smaller array, which copies its other levels.
    Copy,
    /// Its texels, which wait in engine memory, lose their largest level.
    Skip,
    /// The page loads its texels again without their largest level.
    Reload,
}

/// True when the rules that never change let a texture drop one more level: a texture that the
/// page can load again at any level, and not a hidden one, which `dropped` levels have left at the
/// size of `key`. It has dropped fewer than [`MAX_DROPPED_LEVELS`], it is a 2D texture of two levels or
/// more, its next size splits into whole blocks of its format, and it holds at least
/// [`MIN_DROP_BYTES`].
fn may_drop(slot: &TextureSlot, key: ArrayKey, dropped: u32) -> bool {
    let block = format::block_size(key.format);
    slot.owner == Handle::NONE
        && slot.reloadable
        && !slot.whole
        && !slot.failed
        && dropped < MAX_DROPPED_LEVELS
        && key.kind == Kind::Layers
        && key.mips >= 2
        && format::level_size(slot.full[0], dropped + 1).is_multiple_of(block)
        && format::level_size(slot.full[1], dropped + 1).is_multiple_of(block)
        && key.layer_bytes() * u64::from(key.depth) >= MIN_DROP_BYTES
}

/// The budget, its loads again, and the estimate of need under way.
#[derive(Debug, Default)]
pub(super) struct Budget {
    /// The GPU bytes that the textures may take, or 0 for no budget.
    limit: u64,
    /// The textures with a load again under way: asked for, or taken by the page.
    reloads: Vec<Handle>,
    /// Counts each drop, each load again asked for and each swap, so the page sees a change.
    epoch: u32,
    /// The dropped levels of every texture, and the textures with any.
    dropped_levels: u32,
    dropped_textures: u32,
    sweep: Sweep,
}

/// Where the estimate of need is, and the most pixels that each material's objects cover so far.
#[derive(Debug, Default)]
struct Sweep {
    object: u32,
    batch: u32,
    row: u32,
    pixels: Vec<f32>,
}

/// What the estimate reads of the frame and of the camera's view.
#[derive(Clone, Copy, Debug)]
pub(crate) struct NeedView {
    pub camera: CellPosition,
    pub frustum: Frustum,
    pub lens: Lens,
    /// The canvas's height in pixels.
    pub height: f32,
    /// The frame, and which world output of the scene it reads.
    pub frame: u32,
    pub parity: usize,
    /// The texture that the view draws behind every object, which it always needs whole.
    pub background: Handle,
}

impl NeedView {
    /// The pixels across a sphere at `center` from the camera, or 0 outside the view.
    fn pixels(&self, center: [f32; 3], radius: f32) -> f32 {
        let [x, y, z] = center;
        // A hidden object's radius is negative infinity, and NaN fails every test.
        let visible = radius > 0.0 && self.frustum.contains_sphere(x, y, z, radius);
        if !visible {
            return 0.0;
        }
        match self.lens {
            Lens::Perspective(lens) => {
                let distance = (x * x + y * y + z * z).sqrt();
                if distance <= radius {
                    return INSIDE;
                }
                let focal = 1.0 / (lens.fov_degrees.to_radians() * 0.5).tan();
                2.0 * radius * focal * self.height * 0.5 / distance
            }
            Lens::Orthographic(lens) => 2.0 * radius / lens.height.max(f32::EPSILON) * self.height,
        }
    }
}

/// The largest levels of a texture `side` texels across that an object of `pixels` pixels does
/// not need: none at one texel per pixel, keeping one level more, up to [`MAX_DROPPED_LEVELS`].
pub fn unneeded_levels(side: u32, pixels: f32) -> u32 {
    if pixels <= 0.0 {
        return MAX_DROPPED_LEVELS;
    }
    let ratio = side as f32 / (2.0 * pixels);
    if ratio < 2.0 {
        0
    } else {
        (ratio.log2().floor() as u32).min(MAX_DROPPED_LEVELS)
    }
}

impl TextureStore {
    /// Sets the GPU bytes that the textures may take, or 0 for no budget.
    pub fn set_memory_budget(&mut self, bytes: u64) {
        self.memory.limit = bytes;
    }

    /// The GPU bytes that the textures may take, or 0 for no budget.
    pub fn memory_budget(&self) -> u64 {
        self.memory.limit
    }

    /// The mip levels that the budget dropped from a texture.
    pub fn dropped_levels(&self, texture: Handle) -> Result<u32, TextureError> {
        Ok(self.slot(texture)?.dropped)
    }

    /// The mip levels that the budget dropped from every texture, and the textures with any.
    pub fn dropped(&self) -> (u32, u32) {
        (self.memory.dropped_levels, self.memory.dropped_textures)
    }

    /// A number that changes with each drop, each load again asked for and each swap.
    pub fn budget_epoch(&self) -> u32 {
        self.memory.epoch
    }

    /// Notes that the page can load a texture's texels again, as it can a file's: at any mip level,
    /// or every level at once where `whole` is true. Only a texture whose levels load apart drops
    /// levels. New texels from the page undo it.
    pub fn set_reloadable(&mut self, texture: Handle, whole: bool) -> Result<(), TextureError> {
        let slot = self.slot_mut(texture)?;
        if slot.owner != Handle::NONE {
            return Err(TextureError::Unsupported);
        }
        slot.reloadable = true;
        slot.whole = whole;
        slot.failed = false;
        Ok(())
    }

    /// The next texture whose texels the page should load again, which gets its hidden texture
    /// now: [`Self::reload_of`] gives the levels and the hidden texture.
    pub fn take_reload(&mut self) -> Option<Handle> {
        let mut k = 0;
        while k < self.memory.reloads.len() {
            let texture = self.memory.reloads[k];
            k += 1;
            let Ok(slot) = self.slot(texture).copied() else {
                continue;
            };
            let (Some(level), Handle::NONE) = (slot.reload, slot.incoming) else {
                continue;
            };
            let key = self.arrays[slot.array as usize].key;
            let desc = TextureDesc {
                width: format::level_size(slot.full[0], level),
                height: format::level_size(slot.full[1], level),
                depth: key.depth,
                format: key.format,
                mipmaps: slot.mipmaps,
                levels: if slot.mipmaps {
                    1
                } else {
                    slot.full_levels() - level
                },
                sampling: self.samplers[slot.sampler as usize].sampling,
            };
            match self.create_in(desc, key.kind, slot.alone, texture) {
                Ok(incoming) => {
                    if let Ok(hidden) = self.slot_mut(incoming) {
                        // The texels of the load again upload with the texture's own group.
                        hidden.residency = slot.residency;
                    }
                    if let Ok(slot) = self.slot_mut(texture) {
                        slot.incoming = incoming;
                    }
                    return Some(texture);
                }
                Err(_) => {
                    self.fail_reload(texture);
                    k -= 1;
                }
            }
        }
        None
    }

    /// The dropped levels that a texture's load again asks for, and the hidden texture that takes
    /// its texels once the page took the load.
    pub fn reload_of(&self, texture: Handle) -> Option<(u32, Handle)> {
        let slot = self.slot(texture).ok()?;
        slot.reload.map(|level| (level, slot.incoming))
    }

    /// Stops a texture's load again, because the page could not load its texels: the texture keeps
    /// the levels it holds and drops no more, until the next loss of the GPU asks once more.
    pub fn fail_reload(&mut self, texture: Handle) {
        self.cancel_reload(texture);
        if let Ok(slot) = self.slot_mut(texture) {
            slot.failed = true;
        }
    }

    /// Stops a texture's load again, and destroys its hidden texture.
    pub(super) fn cancel_reload(&mut self, texture: Handle) {
        let Ok(slot) = self.slot_mut(texture) else {
            return;
        };
        let incoming = std::mem::replace(&mut slot.incoming, Handle::NONE);
        slot.full_pending = false;
        if slot.reload.take().is_none() {
            return;
        }
        self.memory.reloads.retain(|&t| t != texture);
        if self.is_live(incoming) {
            let _ = self.destroy(incoming, self.recorded);
        }
    }

    /// Gives a texture `dropped` dropped levels in the counts of every texture.
    fn set_dropped(&mut self, index: usize, dropped: u32) {
        let slot = &mut self.textures[index];
        let memory = &mut self.memory;
        memory.dropped_levels = memory.dropped_levels - slot.dropped + dropped;
        match (slot.dropped > 0, dropped > 0) {
            (false, true) => memory.dropped_textures += 1,
            (true, false) => memory.dropped_textures -= 1,
            _ => {}
        }
        slot.dropped = dropped;
    }

    /// Takes a destroyed or refilled texture's dropped levels out of the counts.
    pub(super) fn forget_dropped(&mut self, texture: Handle) {
        if let Ok(index) = self.handles.resolve(texture) {
            self.set_dropped(index as usize, 0);
        }
    }

    /// The array that a texture takes without its largest `removed` levels.
    fn key_at(&self, slot: &TextureSlot, removed: u32) -> ArrayKey {
        let width = format::level_size(slot.full[0], removed);
        let height = format::level_size(slot.full[1], removed);
        let mips = if slot.mipmaps {
            format::full_chain(width, height)
        } else {
            slot.full_levels() - removed
        };
        ArrayKey {
            width,
            height,
            mips,
            ..self.arrays[slot.array as usize].key
        }
    }

    /// The GPU bytes of a texture that the GPU holds without its largest `dropped` levels, and
    /// without the levels that a progressive first map holds back.
    fn bytes_at(&self, slot: &TextureSlot, dropped: u32) -> u64 {
        let key = self.key_at(slot, dropped + slot.held_back);
        key.layer_bytes() * u64::from(key.depth)
    }

    /// True for a texture that counts as content: no hidden texture, and no render pass's target.
    fn counts(&self, slot: &TextureSlot) -> bool {
        slot.owner == Handle::NONE && self.arrays[slot.array as usize].key.kind != Kind::Pass
    }

    /// The GPU bytes that the textures take once the budget has dropped every level that it can:
    /// each texture at the size that the rules of [`may_drop`] stop it at, from its full chain,
    /// in arrays without free layers. A texture that the page cannot load again counts whole,
    /// a hidden texture counts in its owner's place, which it takes when it swaps in, and a render
    /// pass's target does not count.
    pub fn memory_floor(&self) -> u64 {
        self.handles
            .live()
            .iter_ones()
            .map(|index| &self.textures[index as usize])
            .filter(|slot| self.counts(slot))
            .map(|slot| {
                let mut dropped = 0;
                while may_drop(slot, self.key_at(slot, dropped), dropped) {
                    dropped += 1;
                }
                let key = self.key_at(slot, dropped);
                key.layer_bytes() * u64::from(key.depth)
            })
            .sum()
    }

    /// The GPU bytes that the textures ask for: each one with every level of its full chain. As
    /// with the meshes, only content counts. So the sum leaves out the free layers of the arrays,
    /// the GPU textures that arrays left, and the hidden textures of loads again, which take their
    /// owners' places. The same textures give the same sum, whatever the order of their loads.
    #[optimize(size)]
    pub fn memory_wanted(&self) -> u64 {
        let mut bytes = 0;
        for index in self.handles.live().iter_ones() {
            let slot = &self.textures[index as usize];
            if self.counts(slot) {
                let key = self.key_at(slot, 0);
                bytes += key.layer_bytes() * u64::from(key.depth);
            }
        }
        bytes
    }

    /// The GPU bytes that the textures will take once the next recorded frame has sized every
    /// array, and the loads again under way have swapped. As in every figure of the budget, the
    /// targets of render passes do not count: the render graph sizes them, and no level of theirs
    /// can drop.
    fn projected_bytes(&self) -> u64 {
        let arrays: u64 = self
            .arrays
            .iter()
            .filter(|array| array.key.kind != Kind::Pass)
            .map(|array| array.bytes(array.target_capacity()))
            .sum();
        let mut bytes = arrays as i64;
        for &texture in &self.memory.reloads {
            let Ok(slot) = self.slot(texture) else {
                continue;
            };
            if let (Some(level), Handle::NONE) = (slot.reload, slot.incoming) {
                bytes += self.bytes_at(slot, level) as i64;
            }
            let place = (slot.array, slot.layer);
            let shares = |hidden: &TextureSlot| (hidden.array, hidden.layer) == place;
            if !self.slot(slot.incoming).is_ok_and(shares) {
                bytes -= self.bytes_at(slot, slot.dropped) as i64;
            }
        }
        bytes.max(0) as u64
    }

    /// Makes every array that textures share as small as its textures from the next recorded
    /// frame on, with no free layers, and returns the GPU bytes that the textures will take then.
    fn compact_arrays(&mut self) -> u64 {
        for array in &mut self.arrays {
            array.compact = array.key.shared() && array.live > 0;
        }
        self.projected_bytes()
    }

    /// Notes that a hidden texture will swap a texture's full chain in, and counts the mip levels
    /// that the texture's first map holds back until then. The budget leaves these levels alone:
    /// they are not its drops. The hidden texture follows the texture's place in the queue and
    /// swaps in through [`Self::swap_incoming`].
    pub(super) fn begin_full_chain(&mut self, texture: Handle, held: u32) {
        if let Ok(slot) = self.slot_mut(texture) {
            slot.held_back = held;
        }
        self.memory.reloads.push(texture);
        self.memory.epoch = self.memory.epoch.wrapping_add(1);
    }

    /// The mip levels that a texture's progressive first map holds back, or 0.
    pub fn held_back_levels(&self, texture: Handle) -> Result<u32, TextureError> {
        Ok(self.slot(texture)?.held_back)
    }

    /// Swaps each texture with its hidden texture once the hidden one's texels are on the GPU, and
    /// destroys the hidden one with the texture's old layer. Returns true when any swapped, which
    /// changes the draw tables.
    fn swap_incoming(&mut self) -> bool {
        let mut swapped = false;
        let mut k = 0;
        while k < self.memory.reloads.len() {
            let texture = self.memory.reloads[k];
            k += 1;
            let Ok(index) = self.handles.resolve(texture) else {
                continue;
            };
            let slot = self.textures[index as usize];
            let Ok(hidden_index) = self.handles.resolve(slot.incoming) else {
                continue;
            };
            let hidden = self.textures[hidden_index as usize];
            if !matches!(hidden.state, State::Uploaded { .. }) || slot.moving {
                continue;
            }
            let level = slot.reload.unwrap_or(slot.dropped);
            let visible = &mut self.textures[index as usize];
            (visible.array, visible.layer, visible.group) =
                (hidden.array, hidden.layer, hidden.group);
            (visible.state, visible.levels, visible.on_gpu) =
                (hidden.state, hidden.levels, hidden.on_gpu);
            (visible.incoming, visible.reload) = (Handle::NONE, None);
            visible.full_pending = false;
            visible.held_back = 0;
            let old = &mut self.textures[hidden_index as usize];
            (old.array, old.layer, old.group) = (slot.array, slot.layer, slot.group);
            (old.state, old.levels, old.on_gpu) = (slot.state, slot.levels, slot.on_gpu);
            self.set_dropped(index as usize, level);
            let incoming = slot.incoming;
            for release in &mut self.releases {
                if release.texture == incoming {
                    release.texture = texture;
                }
            }
            let _ = self.destroy(incoming, self.recorded);
            self.memory.reloads.retain(|&t| t != texture);
            k -= 1;
            self.memory.epoch = self.memory.epoch.wrapping_add(1);
            self.layers_changed = true;
            swapped = true;
        }
        swapped
    }

    /// How a texture can drop its largest level now, if it can.
    fn drop_kind(&self, slot: &TextureSlot) -> Option<Drop> {
        let key = self.arrays[slot.array as usize].key;
        if slot.moving
            || slot.reload.is_some()
            || slot.held_back > 0
            || !may_drop(slot, key, slot.dropped)
        {
            return None;
        }
        // No GPU path copies the texels of a format that takes writes only.
        let writes_only = format::writes_only(key.format);
        match slot.state {
            State::Uploaded { .. } if writes_only => Some(Drop::Reload),
            State::Uploaded { .. } => Some(Drop::Copy),
            State::Queued {
                source: Source::Data { .. },
                ..
            } if !slot.mipmaps => Some(Drop::Skip),
            _ => None,
        }
    }

    /// The texture whose largest level drops next, in Godot's order, and how it drops.
    fn drop_candidate(&self, frame: u32) -> Option<(Handle, Drop)> {
        let mut best: Option<(DropRank, Handle, Drop)> = None;
        for slot in self.handles.live().iter_ones() {
            let texture = &self.textures[slot as usize];
            let Some(how) = self.drop_kind(texture) else {
                continue;
            };
            let key = self.arrays[texture.array as usize].key;
            let rank = (
                texture.dropped < texture.unneeded,
                frames_unseen(frame, texture.seen),
                key.layer_bytes() * u64::from(key.depth),
                MAX_DROPPED_LEVELS - texture.dropped,
                u32::MAX - slot,
            );
            if best.as_ref().is_none_or(|(top, ..)| rank > *top) {
                let generation = u32::from(self.handles.generations()[slot as usize]);
                best = Some((rank, Handle::new(slot, generation), how));
            }
        }
        best.map(|(_, texture, how)| (texture, how))
    }

    /// The texture whose level comes back next: the one whose views need the most levels it
    /// lacks, then the one seen last, then the cheapest. Without a budget, a texture gets its levels
    /// back though no view needs them. Returns it with the bytes it adds.
    fn restore_candidate(&self, frame: u32) -> Option<(Handle, u64)> {
        let mut best: Option<((u32, u32, u64), Handle, u64)> = None;
        for slot in self.handles.live().iter_ones() {
            let texture = &self.textures[slot as usize];
            if texture.owner != Handle::NONE
                || !texture.reloadable
                || texture.failed
                || texture.dropped == 0
                || texture.moving
                || texture.reload.is_some()
                || texture.held_back > 0
                || (self.memory.limit != 0 && texture.unneeded >= texture.dropped)
            {
                continue;
            }
            let cost = self
                .bytes_at(texture, texture.dropped - 1)
                .saturating_sub(self.bytes_at(texture, texture.dropped));
            let rank = (
                texture.dropped.saturating_sub(texture.unneeded),
                u32::MAX - frames_unseen(frame, texture.seen),
                u64::MAX - cost,
            );
            if best.as_ref().is_none_or(|(top, ..)| rank > *top) {
                let generation = u32::from(self.handles.generations()[slot as usize]);
                best = Some((rank, Handle::new(slot, generation), cost));
            }
        }
        best.map(|(_, texture, cost)| (texture, cost))
    }

    /// Asks the page to load a texture's texels again without their largest `level` levels.
    fn ask_reload(&mut self, texture: Handle, level: u32) {
        if let Ok(slot) = self.slot_mut(texture) {
            slot.reload = Some(level);
            self.memory.reloads.push(texture);
            self.memory.epoch = self.memory.epoch.wrapping_add(1);
        }
    }

    /// Drops a texture's largest level as `how` says. Returns true when the texture moved to
    /// another array, which changes the draw tables. The texture keeps its levels when the store
    /// has no room for the smaller array.
    fn drop_level(&mut self, texture: Handle, how: Drop) -> bool {
        let Ok(index) = self.handles.resolve(texture) else {
            return false;
        };
        let mut slot = self.textures[index as usize];
        if how == Drop::Reload {
            self.ask_reload(texture, slot.dropped + 1);
            return false;
        }
        let key = self.arrays[slot.array as usize].key;
        let smaller = ArrayKey {
            width: format::level_size(key.width, 1),
            height: format::level_size(key.height, 1),
            mips: key.mips - 1,
            ..key
        };
        let (from, on_gpu) = ((slot.array, slot.layer), slot.on_gpu);
        if self.settle(&mut slot, smaller).is_err() {
            return false;
        }
        if how == Drop::Copy {
            self.arrays[from.0 as usize].leaving += key.depth;
            slot.moving = true;
            // The copy brings the texels along in the next frame's list.
            slot.on_gpu = on_gpu;
        } else if let State::Queued {
            source: Source::Data { slot: data },
            ..
        } = slot.state
        {
            // The texels hold each level's layers in turn, so the largest level's go first.
            let words = (format::level_bytes(key.format, key.width, key.height, 0)
                * u64::from(key.depth)
                / 4) as usize;
            let texels = &mut self.data[data as usize];
            texels.copy_within(words.., 0);
            texels.truncate(texels.len() - words);
            self.arrays[from.0 as usize].mark(from.1, false);
            slot.state = State::Queued {
                source: Source::Data { slot: data },
                rows: 0,
            };
        }
        if !slot.mipmaps {
            slot.levels -= 1;
        }
        if how == Drop::Copy {
            self.moves.push(Move {
                texture,
                from,
                to: (slot.array, slot.layer),
                layers: key.depth,
                level: 1,
            });
        }
        self.textures[index as usize] = slot;
        self.set_dropped(index as usize, slot.dropped + 1);
        self.memory.epoch = self.memory.epoch.wrapping_add(1);
        self.layers_changed = true;
        true
    }

    /// Fits the textures to the budget before a frame is recorded: swaps the loads again that
    /// finished, then drops levels past the budget or gives levels back below its band.
    /// Returns true when a texture moved to another array, which changes the draw tables.
    pub fn fit_memory(&mut self) -> bool {
        let mut changed = self.swap_incoming();
        let limit = match self.memory.limit {
            0 if self.memory.dropped_levels == 0 => return changed,
            // Without a budget, the levels that an earlier one took come back.
            0 => NO_BUDGET,
            limit => limit,
        };
        let frame = next_frame(self.recorded);
        let bottom = limit - limit * BAND_PERCENT / 100;
        for array in &mut self.arrays {
            array.compact = false;
        }
        let mut projected = self.projected_bytes();
        if projected > limit {
            projected = self.compact_arrays();
            let mut steps = 0;
            while projected > limit && steps < STEPS_PER_FRAME {
                let Some((texture, how)) = self.drop_candidate(frame) else {
                    break;
                };
                changed |= self.drop_level(texture, how);
                projected = self.compact_arrays();
                steps += 1;
            }
        } else if projected < bottom && self.memory.dropped_levels > 0 {
            let mut steps = 0;
            while steps < STEPS_PER_FRAME {
                let Some((texture, cost)) = self.restore_candidate(frame) else {
                    break;
                };
                if projected + cost > bottom {
                    break;
                }
                let level = self.slot(texture).map_or(0, |slot| slot.dropped - 1);
                self.ask_reload(texture, level);
                projected = self.projected_bytes();
                steps += 1;
            }
        }
        changed
    }

    /// True when the estimate of need should run: while the textures take more than half the
    /// budget, or any texture has dropped levels.
    pub fn needs_estimate(&self) -> bool {
        let limit = self.memory.limit;
        limit > 0 && (self.memory.dropped_levels > 0 || self.memory_bytes() > limit / 2)
    }

    /// Reads up to [`SPHERES_PER_FRAME`] bounding spheres of objects and instance rows, from where
    /// the last frame stopped, against `view`. Once it has read every one, it notes what each
    /// texture needs, and starts again.
    pub(crate) fn estimate_needs(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        materials: &MaterialTable,
        override_material: u32,
        view: &NeedView,
    ) {
        let parity = view.parity;
        let sweep = &mut self.memory.sweep;
        let rows = materials.capacity() as usize;
        if sweep.pixels.len() < rows {
            sweep.pixels.resize(rows, 0.0);
        }
        let mut left = SPHERES_PER_FRAME;
        let cells = scene.cell_table();
        let note = |pixels: &mut [f32], material: u32, value: f32| {
            if let Some(best) = material
                .checked_sub(1)
                .and_then(|m| pixels.get_mut(m as usize))
            {
                *best = best.max(value);
            }
        };
        let world = scene.world(parity);
        let created = scene.created();
        let capacity = scene.capacity();
        while sweep.object < capacity && left > 0 {
            let slot = sweep.object;
            sweep.object += 1;
            left -= 1;
            let material = drawn_material(
                materials,
                override_material,
                scene.materials()[slot as usize],
            );
            if material == 0 || !created.get(slot) {
                continue;
            }
            // An overlay has a camera of its own, and its text shows every texel.
            let pixels = if scene.in_overlay(slot as usize) {
                INSIDE
            } else {
                let cell = cells.coords(scene.cells()[slot as usize]);
                sphere_pixels(view, world, slot as usize, cell)
            };
            note(&mut sweep.pixels, material, pixels);
        }
        if sweep.object >= capacity {
            for (_, batch) in batches.iter().skip(sweep.batch as usize) {
                let world = batch.world(parity);
                let count = batch.active_count();
                let material = drawn_material(materials, override_material, batch.material());
                // One row tells of an overlay's batch: its textures stay whole.
                if sweep.row < count && batches.in_overlay(batch) {
                    left = left.saturating_sub(1);
                    note(&mut sweep.pixels, material, INSIDE);
                    sweep.row = count;
                }
                while sweep.row < count && left > 0 {
                    let row = sweep.row;
                    sweep.row += 1;
                    left -= 1;
                    let cell = cells.coords(batch.cells()[row as usize]);
                    let pixels = sphere_pixels(view, world, row as usize, cell);
                    note(&mut sweep.pixels, material, pixels);
                }
                if left == 0 && sweep.row < count {
                    return;
                }
                sweep.batch += 1;
                sweep.row = 0;
            }
            self.publish_needs(materials, view.background, view.frame);
        }
    }

    /// Notes what each texture needs from the estimate that just read every object, and starts a
    /// new one.
    fn publish_needs(&mut self, materials: &MaterialTable, background: Handle, frame: u32) {
        let mut pixels = std::mem::take(&mut self.memory.sweep.pixels);
        for (row, best) in pixels.iter_mut().enumerate() {
            if *best > 0.0 {
                for map in materials.maps(row as u32) {
                    if let Ok(slot) = self.slot_mut(map) {
                        slot.pixels = slot.pixels.max(*best);
                    }
                }
            }
            *best = 0.0;
        }
        self.memory.sweep = Sweep {
            pixels,
            ..Sweep::default()
        };
        if let Ok(slot) = self.slot_mut(background) {
            slot.pixels = INSIDE;
        }
        for slot in self.handles.live().iter_ones() {
            let texture = &mut self.textures[slot as usize];
            if texture.pixels > 0.0 {
                texture.seen = frame;
            }
            texture.unneeded =
                unneeded_levels(texture.full[0].max(texture.full[1]), texture.pixels);
            texture.pixels = 0.0;
        }
    }

    /// Readies the budget for a new GPU device: moves under way are void, and each texture whose
    /// texels the device lost, and which the page can load again, asks for them.
    pub(super) fn reset_budget(&mut self) {
        let mut k = 0;
        while k < self.memory.reloads.len() {
            let texture = self.memory.reloads[k];
            k += 1;
            let incoming = self
                .slot(texture)
                .map_or(Handle::NONE, |slot| slot.incoming);
            if self
                .slot(incoming)
                .is_ok_and(|hidden| hidden.state == State::Empty)
            {
                self.cancel_reload(texture);
                k -= 1;
            }
        }
        for k in 0..self.moves.len() {
            let Move {
                texture,
                from,
                layers,
                ..
            } = self.moves[k];
            if let Ok(slot) = self.slot_mut(texture) {
                slot.moving = false;
            }
            let array = &mut self.arrays[from.0 as usize];
            array.mark(from.1, false);
            array.leaving -= layers;
        }
        self.moves.clear();
        for slot in 0..self.textures.len() as u32 {
            let texture = self.textures[slot as usize];
            if self.handles.live().get(slot)
                && texture.reloadable
                && texture.reload.is_none()
                && texture.state == State::Empty
            {
                self.textures[slot as usize].failed = false;
                let generation = u32::from(self.handles.generations()[slot as usize]);
                self.ask_reload(Handle::new(slot, generation), texture.dropped);
            }
        }
    }
}

/// The pixels across row `row`'s bounding sphere in `world`, whose position is relative to `cell`.
fn sphere_pixels(view: &NeedView, world: &WorldArrays, row: usize, cell: CellCoords) -> f32 {
    let [x, y, z, radius] = world.sphere(row);
    if radius >= 1.0e29 {
        return INSIDE;
    }
    let [ox, oy, oz] = view.camera.offset_to(cell);
    view.pixels([x + ox, y + oy, z + oz], radius)
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Harness, astc_desc, desc, fill, layer_bytes, ops};
    use super::*;
    use crate::camera::Perspective;
    use null3d_core::frames::FIRST_FRAME;
    use null3d_gpu::caps::Capabilities;

    /// `count` textures of `size` x `size` from images that the page can load again, on the GPU.
    fn loaded(h: &mut Harness, count: u32, size: u32) -> Vec<Handle> {
        let textures: Vec<Handle> = (0..count)
            .map(|_| {
                let texture = h.texture(size, size);
                h.image(texture, size, size);
                h.store.set_reloadable(texture, false).unwrap();
                texture
            })
            .collect();
        h.arrive(h.images.len() as u32);
        h.frame();
        textures
    }

    /// [`loaded`], after enough frames that every texel is on the GPU and the page let go of the
    /// images.
    fn settled(h: &mut Harness, count: u32, size: u32) -> Vec<Handle> {
        let textures = loaded(h, count, size);
        for _ in 0..40 {
            h.frame();
        }
        textures
    }

    /// Loads a texture's file again, as the page does when the store asks for it.
    fn load_again(h: &mut Harness, texture: Handle) {
        assert_eq!(h.store.take_reload(), Some(texture));
        let (level, hidden) = h.store.reload_of(texture).unwrap();
        let [width, height] = h.store.slot(texture).unwrap().full;
        h.image(hidden, width >> level, height >> level);
        h.arrive(h.images.len() as u32);
    }

    fn dropped(h: &Harness, textures: &[Handle]) -> Vec<u32> {
        textures
            .iter()
            .map(|&t| h.store.dropped_levels(t).unwrap())
            .collect()
    }

    #[test]
    fn textures_past_the_budget_move_to_smaller_arrays_until_they_fit_under_it() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        let (large, small) = (layer_bytes(256, 256), layer_bytes(128, 128));
        assert_eq!(h.store.memory_bytes(), 4 * large);
        // The sums by hand, at four bytes a texel: a 256-texel full chain holds 87,381 texels, and
        // a 128-texel one 21,845.
        assert_eq!(h.store.used_bytes().maps, 4 * 349_524);
        h.store.set_memory_budget(1_000_000);
        let (commands, _) = h.frame();
        // A moved texture counts once, in its new array, while its old layer waits to go.
        assert_eq!(h.store.used_bytes().maps, 2 * 349_524 + 2 * 87_380);
        // One drop leaves 1,135,952 bytes of 1,398,096, and two leave 873,808.
        assert_eq!(dropped(&h, &textures), [1, 1, 0, 0], "lowest slots first");
        assert_eq!(h.store.dropped(), (2, 2));
        let copies = ops(&commands, Op::CopyTextureToTexture);
        let moves: Vec<&Vec<u32>> = copies.iter().filter(|c| c[1] == c[6] + 1).collect();
        assert_eq!(
            moves.len(),
            2 * 8,
            "every level of the 128-texel chain, for each texture"
        );
        assert_eq!(moves[0][10..], [128, 128, 1]);
        let slot = |t: Handle| *h.store.slot(t).unwrap();
        assert_eq!(slot(textures[0]).array, slot(textures[1]).array);
        assert_ne!(slot(textures[0]).array, slot(textures[2]).array);
        assert_eq!(
            (slot(textures[2]).layer, slot(textures[3]).layer),
            (0, 1),
            "the textures that stay move to the lowest layers"
        );
        assert!(
            h.store.ready_layer(textures[0]).is_some(),
            "a moved texture keeps drawing"
        );
        h.frame();
        assert_eq!(h.store.memory_bytes(), 2 * large + 2 * small);
        assert_eq!(h.store.used_bytes().maps, 2 * 349_524 + 2 * 87_380);
        assert!(h.store.memory_bytes() <= 1_000_000);
        // Inside the band, nothing changes.
        let epoch = h.store.budget_epoch();
        h.frame();
        assert_eq!(h.store.budget_epoch(), epoch);
        assert_eq!(dropped(&h, &textures), [1, 1, 0, 0]);
    }

    /// The budget is a limit, not the middle of a band: a byte past it drops a level.
    #[test]
    fn textures_a_little_past_the_budget_drop_a_level_and_textures_at_it_keep_theirs() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        let taken = h.store.memory_bytes();
        h.store.set_memory_budget(taken);
        h.frame();
        assert_eq!(dropped(&h, &textures), [0, 0, 0, 0]);
        h.store.set_memory_budget(taken - 1);
        h.frame();
        h.frame();
        assert_eq!(dropped(&h, &textures), [1, 0, 0, 0]);
        assert!(h.store.memory_bytes() < taken);
    }

    /// The free layers of the arrays go first, and textures that fit without them keep every level.
    #[test]
    fn textures_that_fit_once_their_arrays_are_packed_keep_their_levels() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 3, 256);
        let asked = h.store.memory_wanted();
        assert_eq!(asked, 3 * layer_bytes(256, 256));
        assert!(h.store.memory_bytes() > asked, "the array has a free layer");
        h.store.set_memory_budget(asked);
        for _ in 0..3 {
            h.frame();
        }
        assert_eq!(dropped(&h, &textures), [0, 0, 0]);
        assert_eq!(h.store.memory_bytes(), asked);
    }

    #[test]
    fn the_drops_stop_as_soon_as_the_textures_fit() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        let fits = 3 * layer_bytes(256, 256) + layer_bytes(128, 128);
        h.store.set_memory_budget(fits);
        for _ in 0..3 {
            h.frame();
        }
        assert_eq!(dropped(&h, &textures), [1, 0, 0, 0]);
        assert_eq!(h.store.memory_bytes(), fits);
        // The level would fit no more, so nothing asks for it.
        assert_eq!(h.store.take_reload(), None);
    }

    /// No figure of the budget counts the target of a render pass, and no texture drops for one.
    #[test]
    fn the_target_of_a_render_pass_does_not_count_toward_the_budget() {
        let mut h = Harness::new();
        // A first target makes the white texel that stands in for each one, which does count.
        h.store.create_pass(1, 8, 8, format::RGBA16_FLOAT).unwrap();
        let textures = loaded(&mut h, 4, 256);
        h.frame();
        let taken = h.store.memory_bytes();
        let (wanted, floor) = (h.store.memory_wanted(), h.store.memory_floor());
        assert_eq!(h.store.pass_bytes(), 8 * 8 * 8);
        h.store.set_memory_budget(taken);
        h.store
            .create_pass(2, 2048, 2048, format::RGBA16_FLOAT)
            .unwrap();
        for _ in 0..3 {
            h.frame();
        }
        assert_eq!(dropped(&h, &textures), [0, 0, 0, 0]);
        assert_eq!(h.store.memory_bytes(), taken);
        assert_eq!(h.store.memory_wanted(), wanted);
        assert_eq!(h.store.memory_floor(), floor);
        assert_eq!(h.store.pass_bytes(), 8 * (8 * 8 + 2048 * 2048));
    }

    #[test]
    fn a_texture_drops_at_most_three_levels_and_never_below_the_smallest_worth_dropping() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 2, 1024);
        h.store.set_memory_budget(1);
        for _ in 0..8 {
            h.frame();
        }
        assert_eq!(dropped(&h, &textures), [3, 3]);
        let tiny = loaded(&mut h, 1, 64);
        h.frame();
        h.frame();
        assert_eq!(
            dropped(&h, &tiny),
            [0],
            "a 64-texel texture saves too little"
        );
        assert_eq!(
            h.store.memory_bytes(),
            2 * layer_bytes(128, 128) + layer_bytes(64, 64)
        );
        // What the textures ask for counts the levels that they lack.
        assert_eq!(
            h.store.memory_wanted(),
            2 * layer_bytes(1024, 1024) + layer_bytes(64, 64)
        );
    }

    /// What the textures ask for counts content alone, as the meshes' figure does: no free layer, no
    /// GPU texture that an array left, no hidden texture of a load again and no pass's target.
    #[test]
    fn what_the_textures_ask_for_does_not_depend_on_the_order_of_the_loads() {
        let asked = 3 * layer_bytes(256, 256);
        let mut h = Harness::new();
        let textures = settled(&mut h, 4, 256);
        h.store.destroy(textures[1], h.frame).unwrap();
        h.frame();
        assert!(h.store.memory_bytes() > asked, "the array has a free layer");
        assert_eq!(h.store.memory_wanted(), asked);
        h.store
            .create_pass(1, 512, 512, format::RGBA8_UNORM)
            .unwrap();
        let target = h.store.memory_wanted() - asked;
        assert!(target <= 4, "at most the white texel, not {target} bytes");
        let asked = asked + target;
        h.store.set_memory_budget(500_000);
        let mut retired = false;
        for _ in 0..12 {
            h.frame();
            retired |= !h.store.retired.is_empty();
            assert_eq!(h.store.memory_wanted(), asked);
        }
        assert!(retired, "an array left a GPU texture");
        assert!(h.store.dropped().0 > 0);
        h.store.set_memory_budget(1 << 40);
        h.frame();
        let texture = h.store.take_reload().unwrap();
        let (_, hidden) = h.store.reload_of(texture).unwrap();
        assert!(h.store.is_live(hidden));
        assert_eq!(h.store.memory_wanted(), asked);
        h.frame();
        assert_eq!(h.store.memory_wanted(), asked);
    }

    /// A change to a preset without a budget gives every level back, needed by a view or not.
    #[test]
    fn dropped_levels_come_back_once_there_is_no_budget() {
        let mut h = Harness::new();
        let texture = settled(&mut h, 1, 512)[0];
        h.store.set_memory_budget(1);
        for _ in 0..16 {
            h.frame();
        }
        assert_eq!(h.store.dropped_levels(texture), Ok(MAX_DROPPED_LEVELS));
        for slot in &mut h.store.textures {
            slot.unneeded = MAX_DROPPED_LEVELS;
        }
        h.store.set_memory_budget(0);
        for _ in 0..12 {
            h.frame();
            while let Some(texture) = h.store.take_reload() {
                let (level, hidden) = h.store.reload_of(texture).unwrap();
                h.image(hidden, 512 >> level, 512 >> level);
                h.arrive(h.images.len() as u32);
            }
        }
        assert_eq!(h.store.dropped(), (0, 0));
        assert_eq!(h.store.used_bytes().maps, layer_bytes(512, 512));
    }

    #[test]
    fn a_texture_the_page_cannot_load_again_keeps_its_levels() {
        let mut h = Harness::new();
        let texture = h.texture(512, 512);
        h.image(texture, 512, 512);
        h.arrive(1);
        h.store.set_memory_budget(1);
        h.frame();
        h.frame();
        assert_eq!(h.store.dropped_levels(texture), Ok(0));
        assert_eq!(h.store.memory_bytes(), layer_bytes(512, 512));
    }

    #[test]
    fn a_one_texel_texture_holds_no_second_level() {
        // The GPU allows as many levels as the largest side's chain has, and a one-texel side has
        // one. A directional light map of that size keeps its direction in a texture of its own.
        let mut h = Harness::new();
        let refused = h.store.create(TextureDesc {
            mipmaps: false,
            levels: 2,
            ..desc(1, 1)
        });
        assert!(refused.is_err(), "a one-texel texture has one level");
    }

    #[test]
    fn a_texture_keeps_its_levels_when_no_smaller_array_fits_the_store() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        h.fill_arrays(0);
        let arrays = h.store.arrays.len();
        h.store.set_memory_budget(1_000_000);
        h.frame();
        assert_eq!(h.store.arrays.len(), arrays);
        assert_eq!(dropped(&h, &textures), [0; 4]);
        for texture in textures {
            assert!(h.store.ready_layer(texture).is_some());
        }
    }

    #[test]
    fn a_data_texture_with_two_levels_keeps_both_under_the_budget() {
        let mut h = Harness::new();
        // A light map's radiance and direction: the direction lies in the second level, so a
        // budget that drops a level would draw without it.
        let texture = h
            .store
            .create(TextureDesc {
                mipmaps: false,
                levels: 2,
                ..desc(256, 256)
            })
            .unwrap();
        fill(&mut h.store, texture, 256, 256);
        h.store.set_memory_budget(1);
        for _ in 0..4 {
            h.frame();
        }
        assert_eq!(h.store.dropped_levels(texture), Ok(0));
        assert_eq!(
            h.store.memory_bytes(),
            format::layer_bytes(format::RGBA8_UNORM_SRGB, 256, 256, 2)
        );
    }

    #[test]
    fn the_floor_is_the_memory_that_the_textures_take_once_the_budget_dropped_all_it_can() {
        let mut h = Harness::new();
        // Files: a large one drops three levels, a 256-texel one two, until its chain holds less
        // than the smallest worth dropping, and a 64-texel one none.
        let files = [1024, 256, 64].map(|size| loaded(&mut h, 1, size)[0]);
        // A texture that the page cannot load again, and a light map's two levels of data.
        let image = h.texture(512, 512);
        h.image(image, 512, 512);
        h.arrive(h.images.len() as u32);
        let light = h
            .store
            .create(TextureDesc {
                mipmaps: false,
                levels: 2,
                ..desc(256, 256)
            })
            .unwrap();
        fill(&mut h.store, light, 256, 256);
        h.frame();
        let floor = h.store.memory_floor();
        let light_bytes = format::layer_bytes(format::RGBA8_UNORM_SRGB, 256, 256, 2);
        assert_eq!(
            floor,
            layer_bytes(128, 128) + 2 * layer_bytes(64, 64) + layer_bytes(512, 512) + light_bytes
        );
        h.store.set_memory_budget(1);
        for _ in 0..16 {
            h.frame();
        }
        assert_eq!(dropped(&h, &files), [3, 2, 0]);
        assert_eq!(h.store.memory_bytes(), floor, "the drops end at the floor");
        assert_eq!(h.store.memory_floor(), floor, "the drops do not move it");
        // A load again fills a hidden texture, which counts in its owner's place.
        h.store.set_memory_budget(1 << 40);
        h.frame();
        let texture = h.store.take_reload().unwrap();
        let (_, hidden) = h.store.reload_of(texture).unwrap();
        assert!(h.store.is_live(hidden));
        assert_eq!(h.store.memory_floor(), floor);
    }

    #[test]
    fn the_floor_holds_whole_the_textures_that_the_budget_never_drops_a_level_of() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_ASTC);
        let whole = |h: &mut Harness, texture: Handle, width: u32, height: u32| {
            fill(&mut h.store, texture, width, height);
            h.store.set_reloadable(texture, false).unwrap();
            h.frame();
            let slot = *h.store.slot(texture).unwrap();
            assert_eq!(h.store.drop_kind(&slot), None, "the budget keeps it whole");
            h.store.bytes(texture).unwrap()
        };
        // From files, each at least the smallest worth dropping: a cube, a 3D texture, one level
        // of a 2D texture, and blocks of 4 x 4 texels whose next size splits into no whole blocks.
        let cube = h.store.create_cube(128, 5, format::RGBA16_FLOAT).unwrap();
        let volume = h
            .store
            .create_volume(64, 64, 16, format::RGBA8_UNORM)
            .unwrap();
        let single = h
            .store
            .create(TextureDesc {
                mipmaps: false,
                levels: 1,
                ..desc(512, 512)
            })
            .unwrap();
        let blocks = h.store.create(astc_desc(1028, 1028, 2)).unwrap();
        let mut sum = whole(&mut h, cube, 128, 128);
        sum += whole(&mut h, volume, 64, 64);
        sum += whole(&mut h, single, 512, 512);
        sum += whole(&mut h, blocks, 1028, 1028);
        assert!(sum > 4 * MIN_DROP_BYTES);
        assert_eq!(h.store.memory_floor(), sum);
        // A file in the same blocks whose sizes split into whole ones drops to its third level.
        let even = h.store.create(astc_desc(1024, 1024, 11)).unwrap();
        fill(&mut h.store, even, 1024, 1024);
        h.store.set_reloadable(even, false).unwrap();
        h.frame();
        let slot = *h.store.slot(even).unwrap();
        assert!(h.store.drop_kind(&slot).is_some());
        let third = format::layer_bytes(format::ASTC_4X4_UNORM_SRGB, 128, 128, 8);
        assert_eq!(h.store.memory_floor(), sum + third);
    }

    #[test]
    fn drops_follow_godots_order_of_need_then_time_unseen_then_size() {
        let mut h = Harness::new();
        let big = loaded(&mut h, 1, 512)[0];
        let seen = loaded(&mut h, 1, 256)[0];
        let unseen = loaded(&mut h, 1, 256)[0];
        let far = loaded(&mut h, 1, 256)[0];
        let set = |h: &mut Harness, t: Handle, seen: u32, unneeded: u32| {
            let slot = h.store.slot_mut(t).unwrap();
            (slot.seen, slot.unneeded) = (seen, unneeded);
        };
        let frame = h.frame + 1;
        set(&mut h, big, frame, 0);
        set(&mut h, seen, frame, 0);
        set(&mut h, unseen, 0, 0);
        set(&mut h, far, frame, 2);
        let next = |h: &Harness| h.store.drop_candidate(frame).unwrap().0;
        assert_eq!(next(&h), far, "more detail than any view needs comes first");
        set(&mut h, far, frame, 0);
        assert_eq!(next(&h), unseen, "then the texture unseen the longest");
        set(&mut h, unseen, frame, 0);
        assert_eq!(next(&h), big, "then the largest");
    }

    #[test]
    fn the_texture_unseen_the_longest_drops_first_across_the_wrap_of_the_frame_count() {
        let mut h = Harness::new();
        let [before, after] = loaded(&mut h, 2, 256)[..] else {
            unreachable!()
        };
        let frame = next_frame(next_frame(FIRST_FRAME));
        for (texture, seen) in [(before, u32::MAX - 2), (after, FIRST_FRAME)] {
            h.store.slot_mut(texture).unwrap().seen = seen;
        }
        assert_eq!(
            h.store.drop_candidate(frame).unwrap().0,
            before,
            "the texture last seen before the count went round"
        );
    }

    #[test]
    fn compressed_texels_that_wait_lose_their_largest_level_in_engine_memory() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_ASTC);
        let texture = h.store.create(astc_desc(256, 256, 9)).unwrap();
        fill(&mut h.store, texture, 256, 256);
        h.store.set_reloadable(texture, false).unwrap();
        let first = format::level_bytes(format::ASTC_4X4_UNORM_SRGB, 256, 256, 0) / 4;
        let words = h.store.data[0].len() as u64;
        h.store.set_memory_budget(1);
        assert!(
            h.store.fit_memory(),
            "the texture moves to an array of 128 texels"
        );
        assert_eq!(h.store.dropped_levels(texture), Ok(1));
        assert_eq!(h.store.data[0].len() as u64, words - first);
        assert_eq!(
            u64::from(h.store.data[0][0]),
            first,
            "level 1 leads the texels now"
        );
        let (commands, _) = h.frame();
        let created = ops(&commands, Op::CreateTexture);
        assert_eq!(created[0][1..3], [128, 128]);
        assert_eq!(created[0][7], 8, "eight levels");
        assert!(ops(&commands, Op::CopyTextureToTexture).is_empty());
    }

    #[test]
    fn compressed_texels_on_the_gpu_load_again_without_their_largest_level() {
        let mut h = Harness::with_capabilities(Capabilities::TEXTURE_ASTC);
        let texture = h.store.create(astc_desc(256, 256, 9)).unwrap();
        fill(&mut h.store, texture, 256, 256);
        h.store.set_reloadable(texture, false).unwrap();
        h.frame();
        let full = h.store.bytes(texture).unwrap();
        // The sums by hand, at sixteen bytes a block of 4 x 4 texels: the 256-texel chain holds
        // 5,463 blocks, and the 128-texel chain that the load gives 1,367.
        assert_eq!(h.store.used_bytes().maps, 5_463 * 16);
        let epoch = h.store.budget_epoch();
        h.store.set_memory_budget(1);
        h.frame();
        assert_ne!(h.store.budget_epoch(), epoch, "the page sees the request");
        assert_eq!(h.store.reload_of(texture), Some((1, Handle::NONE)));
        assert_eq!(h.store.take_reload(), Some(texture));
        assert_eq!(h.store.take_reload(), None, "one load again at a time");
        let (level, hidden) = h.store.reload_of(texture).unwrap();
        assert_eq!(level, 1);
        assert!(
            h.store.ready_layer(texture).is_some(),
            "the old levels still draw"
        );
        fill(&mut h.store, hidden, 128, 128);
        h.frame();
        // Until the swap, the texture holds its old levels and its hidden texture the new ones, so
        // the used bytes count both, as the GPU holds them.
        assert!(h.store.is_live(hidden));
        assert_eq!(h.store.used_bytes().maps, 5_463 * 16 + 1_367 * 16);
        h.frame();
        assert_eq!(h.store.dropped_levels(texture), Ok(1));
        assert_eq!(
            h.store.used_bytes().maps,
            1_367 * 16,
            "after the swap, the smaller size alone"
        );
        assert!(
            !h.store.is_live(hidden),
            "the hidden texture is gone after the swap"
        );
        assert!(h.store.ready_layer(texture).is_some());
        h.frame();
        let smaller = h.store.bytes(texture).unwrap();
        assert!(smaller < full / 3);
        assert_eq!(h.store.memory_bytes(), smaller);
    }

    #[test]
    fn shared_exponent_texels_on_the_gpu_load_again_too() {
        let mut h = Harness::new();
        let texture = h
            .store
            .create(TextureDesc {
                format: format::RGB9E5_UFLOAT,
                ..astc_desc(256, 256, 9)
            })
            .unwrap();
        fill(&mut h.store, texture, 256, 256);
        h.store.set_reloadable(texture, false).unwrap();
        h.frame();
        h.store.set_memory_budget(1);
        h.frame();
        assert_eq!(
            h.store.take_reload(),
            Some(texture),
            "no GPU path copies the format, so the file loads again"
        );
        assert_eq!(h.store.reload_of(texture).map(|(level, _)| level), Some(1));
    }

    /// True when a texture has an array to itself, whose first layer materials sample.
    fn stands_alone(h: &Harness, texture: Handle) -> bool {
        let slot = h.store.slot(texture).unwrap();
        let array = &h.store.arrays[slot.array as usize];
        (slot.layer, array.live, array.key.shared()) == (0, 1, false)
    }

    #[test]
    fn a_texture_that_a_shader_reads_as_an_array_moves_out_of_a_shared_array_with_a_copy() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 3, 16);
        assert_eq!(h.store.ready_layer(textures[1]), Some(1));
        let group = h.store.group_id(textures[1]).unwrap();
        assert_eq!(h.store.read_as_array(textures[1]), Ok(true));
        assert_eq!(h.store.read_as_array(textures[1]), Ok(false), "once");
        assert_ne!(h.store.group_id(textures[1]).unwrap(), group);
        assert_eq!(
            h.store.ready_layer(textures[1]),
            Some(0),
            "it keeps drawing"
        );
        assert!(h.store.take_layers_changed());
        let (commands, _) = h.frame();
        assert!(ops(&commands, Op::UploadImage).is_empty());
        let copies = ops(&commands, Op::CopyTextureToTexture);
        let levels: Vec<(u32, u32, u32, u32)> =
            copies.iter().map(|c| (c[1], c[4], c[6], c[9])).collect();
        assert_eq!(
            levels,
            [
                (0, 1, 0, 0),
                (1, 1, 1, 0),
                (2, 1, 2, 0),
                (3, 1, 3, 0),
                (4, 1, 4, 0)
            ],
            "every level, from the shared layer to the first of the new array"
        );
        assert!(stands_alone(&h, textures[1]));
        assert_eq!(h.store.ready_layer(textures[0]), Some(0));
        assert_eq!(h.store.ready_layer(textures[2]), Some(2));
        let next = h.texture(16, 16);
        assert_eq!(h.store.slot(next).unwrap().layer, 1, "the layer is free");
        assert!(stands_alone(&h, textures[1]));
    }

    #[test]
    fn a_waiting_texture_that_a_shader_reads_as_an_array_uploads_once_into_its_own_array() {
        let mut h = Harness::new();
        let first = h.texture(16, 16);
        let texture = h.texture(16, 16);
        h.image(first, 16, 16);
        h.image(texture, 16, 16);
        assert_eq!(h.store.read_as_array(texture), Ok(true));
        h.arrive(2);
        let (commands, _) = h.frame();
        assert!(ops(&commands, Op::CopyTextureToTexture).is_empty());
        assert_eq!(ops(&commands, Op::UploadImage).len(), 2);
        assert!(stands_alone(&h, texture));
        // An image of another size keeps the texture apart from the others of that size.
        let other = h.texture(8, 8);
        h.image(texture, 8, 8);
        assert!(stands_alone(&h, texture));
        assert_ne!(
            h.store.slot(texture).unwrap().array,
            h.store.slot(other).unwrap().array
        );
        // A texture of several layers has an array of its own already.
        let layers = h
            .store
            .create(TextureDesc {
                depth: 2,
                ..desc(16, 16)
            })
            .unwrap();
        assert_eq!(h.store.read_as_array(layers), Ok(false));
    }

    #[test]
    fn a_texture_that_a_shader_reads_as_an_array_stays_alone_as_its_levels_go_and_come_back() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        h.store.set_memory_budget(1_000_000);
        // The budget has just moved the texture, and its copy is still to come.
        h.store.fit_memory();
        assert_eq!(dropped(&h, &textures), [1, 1, 0, 0]);
        assert_eq!(h.store.slot(textures[1]).unwrap().layer, 1);
        assert_eq!(h.store.read_as_array(textures[1]), Ok(true));
        let (commands, _) = h.frame();
        assert!(stands_alone(&h, textures[1]));
        let array = h.store.slot(textures[1]).unwrap().array;
        let target = h.store.array_id(array);
        let copies: Vec<(u32, u32)> = ops(&commands, Op::CopyTextureToTexture)
            .iter()
            .filter(|c| c[5] == target)
            .map(|c| (c[1], c[6]))
            .collect();
        let expected: Vec<(u32, u32)> = (0..8).map(|level| (level + 1, level)).collect();
        assert_eq!(
            copies, expected,
            "the kept levels, straight to the new array"
        );
        h.store.set_memory_budget(100_000_000);
        h.frame();
        let mut restored = 0;
        while let Some(texture) = h.store.take_reload() {
            let (_, hidden) = h.store.reload_of(texture).unwrap();
            assert_eq!(stands_alone(&h, hidden), texture == textures[1]);
            h.image(hidden, 256, 256);
            restored += 1;
        }
        assert_eq!(restored, 2);
        h.arrive(h.images.len() as u32);
        h.frame();
        h.frame();
        assert_eq!(dropped(&h, &textures), [0; 4]);
        assert!(stands_alone(&h, textures[1]));
    }

    #[test]
    fn the_full_chain_of_a_progressive_texture_stands_alone_too() {
        let mut h = Harness::new();
        for before in [true, false] {
            let _shared = h.texture(16, 16);
            let texture = h.texture(16, 16);
            h.image(texture, 16, 16);
            if before {
                assert_eq!(h.store.read_as_array(texture), Ok(true));
            }
            assert_eq!(h.store.set_progressive(texture, 1), Ok(1));
            if !before {
                assert_eq!(h.store.read_as_array(texture), Ok(true));
            }
            let hidden = h.store.slot(texture).unwrap().incoming;
            assert!(stands_alone(&h, texture) && stands_alone(&h, hidden));
        }
    }

    #[test]
    fn levels_come_back_when_room_returns_through_a_hidden_texture() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        h.store.set_memory_budget(1_000_000);
        h.frame();
        h.frame();
        assert_eq!(dropped(&h, &textures), [1, 1, 0, 0]);
        h.store.destroy(textures[2], h.frame).unwrap();
        h.store.destroy(textures[3], h.frame).unwrap();
        h.frame();
        // Each texture that comes back adds 262,144 bytes, and both fit under 950,000.
        let first = h.store.take_reload().unwrap();
        assert_eq!(first, textures[0], "the lower slot of two equal textures");
        let (level, hidden) = h.store.reload_of(first).unwrap();
        assert_eq!(level, 0);
        let second = h.store.take_reload().unwrap();
        let (_, other) = h.store.reload_of(second).unwrap();
        h.image(hidden, 256, 256);
        h.image(other, 256, 256);
        h.arrive(h.images.len() as u32);
        h.frame();
        h.frame();
        assert_eq!(dropped(&h, &textures[..2]), [0, 0]);
        assert_eq!(h.store.dropped(), (0, 0));
        h.frame();
        assert_eq!(h.store.memory_bytes(), 2 * layer_bytes(256, 256));
    }

    #[test]
    fn a_load_again_waits_in_its_owners_residency_group_and_the_swap_keeps_both_groups() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        h.store.set_residency(textures[0], 3).unwrap();
        h.store.set_memory_budget(1_000_000);
        h.frame();
        h.frame();
        h.store.destroy(textures[2], h.frame).unwrap();
        h.store.destroy(textures[3], h.frame).unwrap();
        h.frame();
        let first = h.store.take_reload().unwrap();
        assert_eq!(first, textures[0]);
        let (_, hidden) = h.store.reload_of(first).unwrap();
        let second = h.store.take_reload().unwrap();
        let (_, other) = h.store.reload_of(second).unwrap();
        let bind_groups = (
            h.store.slot(first).unwrap().group,
            h.store.slot(hidden).unwrap().group,
        );
        h.image(hidden, 256, 256);
        h.image(other, 256, 256);
        assert_eq!(
            (h.store.waiting_in(0), h.store.waiting_in(3)),
            (0, 0),
            "a load again does not hold the first-map wait"
        );
        assert_eq!(
            (h.store.waiting_full_in(0), h.store.waiting_full_in(3)),
            (1, 1),
            "each load again waits in its owner's group's full count"
        );
        assert_eq!(h.store.waiting_groups(), 0);
        h.store.set_residency(first, 1).unwrap();
        assert_eq!(
            (h.store.waiting_full_in(1), h.store.waiting_full_in(3)),
            (1, 0),
            "a group change moves the load again with its owner"
        );
        h.arrive(h.images.len() as u32);
        h.frame();
        h.frame();
        assert_eq!(dropped(&h, &textures[..2]), [0, 0]);
        assert_eq!(h.store.waiting_groups(), 0);
        assert_eq!(
            (h.store.waiting_full_in(1), h.store.waiting_full_in(3)),
            (0, 0),
            "the swaps end both full waits"
        );
        let slot = h.store.slot(first).unwrap();
        assert_eq!(
            slot.residency, 1,
            "the swap keeps the owner's residency group"
        );
        assert_eq!(
            slot.group, bind_groups.1,
            "the swap takes the hidden texture's bind group, as before"
        );
        assert_ne!(bind_groups.0, bind_groups.1);
    }

    #[test]
    fn new_texels_from_the_page_give_a_texture_its_levels_and_end_its_loads_again() {
        let mut h = Harness::new();
        let textures = loaded(&mut h, 4, 256);
        h.store.set_memory_budget(1_000_000);
        h.frame();
        h.store.set_memory_budget(0);
        h.image(textures[0], 256, 256);
        assert_eq!(h.store.dropped_levels(textures[0]), Ok(0));
        assert_eq!(h.store.dropped(), (1, 1));
        assert!(!h.store.slot(textures[0]).unwrap().reloadable);
    }

    #[test]
    fn a_texture_whose_texels_a_new_gpu_lost_loads_them_again() {
        let mut h = Harness::new();
        let texture = loaded(&mut h, 1, 256)[0];
        h.frame();
        h.frame();
        h.store.reset_gpu();
        assert_eq!(h.store.reload_of(texture), Some((0, Handle::NONE)));
        load_again(&mut h, texture);
        assert!(
            h.store.ready_layer(texture).is_none(),
            "nothing to draw yet"
        );
        for _ in 0..3 {
            h.frame();
        }
        assert!(
            h.store.ready_layer(texture).is_some(),
            "the texture draws again"
        );
        assert_eq!(h.store.reload_of(texture), None);
        assert_eq!(h.store.used_bytes().maps, layer_bytes(256, 256));
    }

    #[test]
    fn a_texture_of_every_shape_loads_every_level_again_and_drops_none() {
        let mut h = Harness::new();
        // A light map whose second level holds its direction, an environment map and a table.
        let light = TextureDesc {
            width: 256,
            height: 256,
            depth: 1,
            format: format::RGBA8_UNORM_SRGB,
            mipmaps: false,
            levels: 2,
            sampling: Sampling::default(),
        };
        let shapes = [
            (h.store.create(light).unwrap(), 256),
            (
                h.store.create_cube(16, 3, format::RGB9E5_UFLOAT).unwrap(),
                16,
            ),
            (
                h.store.create_volume(4, 4, 4, format::RGBA8_UNORM).unwrap(),
                4,
            ),
        ];
        for (texture, side) in shapes {
            h.store.set_data(texture, side, side).unwrap();
            h.store.set_reloadable(texture, true).unwrap();
        }
        h.frame();
        let held = h.store.used_bytes();
        h.store.set_memory_budget(1);
        for _ in 0..4 {
            h.frame();
        }
        for (texture, _) in shapes {
            assert_eq!(h.store.dropped_levels(texture), Ok(0));
        }
        h.store.set_memory_budget(0);
        h.frame();
        h.store.reset_gpu();
        for (texture, side) in shapes {
            assert_eq!(h.store.empty(texture), Ok(true));
            assert_eq!(h.store.take_reload(), Some(texture));
            let (level, hidden) = h.store.reload_of(texture).unwrap();
            assert_eq!(level, 0);
            h.store.set_data(hidden, side, side).unwrap();
        }
        for _ in 0..3 {
            h.frame();
        }
        for (texture, _) in shapes {
            assert!(h.store.ready_layer(texture).is_some(), "it draws again");
        }
        assert_eq!(h.store.used_bytes(), held, "with the levels that it had");
    }

    #[test]
    fn a_file_that_failed_to_load_again_is_asked_for_at_the_next_loss_and_not_before() {
        let mut h = Harness::new();
        let texture = settled(&mut h, 1, 256)[0];
        for _ in 0..2 {
            h.lose_gpu();
            assert_eq!(h.store.take_reload(), Some(texture));
            h.store.fail_reload(texture);
            for _ in 0..4 {
                h.frame();
            }
            assert_eq!(h.store.take_reload(), None);
            assert_eq!(h.store.ready_layer(texture), None);
        }
        h.lose_gpu();
        load_again(&mut h, texture);
        h.frame();
        h.frame();
        assert!(h.store.ready_layer(texture).is_some());
    }

    #[test]
    fn a_full_array_comes_back_at_the_size_that_it_had() {
        let mut h = Harness::new();
        let textures = settled(&mut h, 16, 1024);
        let held = h.store.memory_bytes();
        assert_eq!(held, 16 * layer_bytes(1024, 1024), "no layer is free");
        // The second loss comes while the files load again.
        for losses in 0..2 {
            h.lose_gpu();
            let count = if losses == 0 { 5 } else { usize::MAX };
            for _ in 0..count {
                let Some(texture) = h.store.take_reload() else {
                    break;
                };
                let (_, hidden) = h.store.reload_of(texture).unwrap();
                h.image(hidden, 1024, 1024);
                h.arrive(h.images.len() as u32 - u32::from(losses == 0));
                h.frame();
                assert!(h.store.memory_bytes() <= held, "while the files arrive");
            }
        }
        assert_eq!(h.store.take_reload(), None);
        for _ in 0..40 {
            h.frame();
            assert!(h.store.memory_bytes() <= held, "while the texels upload");
        }
        let mut layers: Vec<u32> = textures
            .iter()
            .map(|&texture| h.store.ready_layer(texture).unwrap())
            .collect();
        layers.sort_unstable();
        assert_eq!(layers, (0..16).collect::<Vec<_>>());
        assert_eq!(h.store.memory_bytes(), held);
        for texture in textures {
            h.store.destroy(texture, h.frame).unwrap();
        }
        h.frame();
        h.frame();
        assert_eq!(h.store.used_bytes().maps, 0, "every layer is free once");
    }

    #[test]
    fn a_layer_that_a_load_again_fills_is_free_once_after_a_change_in_the_middle() {
        // What happens to the first texture while its hidden texture shares its layer.
        type Change = fn(&mut Harness, Handle);
        let changes: [Change; 4] = [
            |h, texture| h.store.destroy(texture, h.frame).unwrap(),
            |h, texture| h.store.fail_reload(texture),
            |h, texture| assert_eq!(h.store.read_as_array(texture), Ok(true)),
            |h, texture| {
                h.image(texture, 32, 32);
            },
        ];
        for (k, change) in changes.into_iter().enumerate() {
            for uploaded in [false, true] {
                let mut h = Harness::new();
                let textures = settled(&mut h, 2, 64);
                h.lose_gpu();
                assert_eq!(h.store.take_reload(), Some(textures[0]));
                let (_, hidden) = h.store.reload_of(textures[0]).unwrap();
                let place = |h: &Harness, texture: Handle| {
                    let slot = h.store.slot(texture).unwrap();
                    (slot.array, slot.layer)
                };
                assert_eq!(place(&h, hidden), place(&h, textures[0]));
                h.image(hidden, 64, 64);
                if uploaded {
                    h.arrive(h.images.len() as u32);
                    h.frame();
                }
                change(&mut h, textures[0]);
                h.arrive(h.images.len() as u32);
                for _ in 0..4 {
                    h.frame();
                }
                for (index, array) in h.store.arrays.iter().enumerate() {
                    let mut layers: Vec<u32> = h
                        .store
                        .handles
                        .live()
                        .iter_ones()
                        .map(|slot| &h.store.textures[slot as usize])
                        .filter(|slot| slot.array == index as u32)
                        .map(|slot| slot.layer)
                        .collect();
                    layers.sort_unstable();
                    let used: Vec<u32> = (0..MAX_LAYERS).filter(|&l| array.is_used(l)).collect();
                    assert_eq!(
                        layers, used,
                        "change {k}, uploaded {uploaded}, array {index}"
                    );
                    assert_eq!(array.live, used.len() as u32);
                }
            }
        }
    }

    #[test]
    fn a_progressive_image_draws_again_whenever_the_gpu_goes_away() {
        // The GPU goes away before the first map is up, with the first map up, with the full chain
        // up beside it, and long after the full chain took its place.
        for frames in [0, 1, 2, 3, 8] {
            let mut h = Harness::new();
            let texture = h.texture(32, 32);
            h.image(texture, 32, 32);
            assert_eq!(h.store.set_progressive(texture, 1), Ok(1));
            h.image(texture, 16, 16);
            h.store.set_reloadable(texture, false).unwrap();
            h.arrive(h.images.len() as u32);
            for _ in 0..frames {
                h.frame();
            }
            // The page tells the store which frame was drawn last before it tells it of the loss.
            h.store.sync(h.images.len() as u32, h.frame);
            h.store.reset_gpu();
            let mut asked = 0;
            for _ in 0..8 {
                if h.store
                    .reload_of(texture)
                    .is_some_and(|(_, hidden)| hidden == Handle::NONE)
                {
                    load_again(&mut h, texture);
                    asked += 1;
                }
                h.frame();
            }
            assert!(asked <= 1, "one load again after {frames} frames");
            assert!(
                h.store.ready_layer(texture).is_some(),
                "after {frames} frames"
            );
            assert_eq!(h.store.reload_of(texture), None, "after {frames} frames");
            assert_eq!(
                h.store.used_bytes().maps,
                layer_bytes(32, 32),
                "the full chain after {frames} frames"
            );
        }
    }

    #[test]
    fn a_region_that_waits_as_its_texture_drops_a_level_leaves_the_copy_in_place() {
        for moves_on in [false, true] {
            let mut h = Harness::new();
            let texture = settled(&mut h, 1, 16)[0];
            assert!(h.store.drop_level(texture, Drop::Copy));
            if moves_on {
                // The copy under way goes straight to the array of its own.
                assert!(h.store.read_as_array(texture).unwrap());
            }
            let region = h.store.set_region(texture, 0, 0, 4, 4).unwrap();
            region.unwrap().fill(1);
            let layer = h.store.ready_layer(texture);
            assert_eq!(layer, Some(0), "moves on: {moves_on}");
            let (commands, _) = h.frame();
            let copies = ops(&commands, Op::CopyTextureToTexture);
            assert!(!copies.is_empty(), "moves on: {moves_on}");
            let layer = h.store.ready_layer(texture);
            assert_eq!(layer, Some(0), "moves on: {moves_on}");
        }
    }

    #[test]
    fn the_estimate_keeps_one_level_more_than_one_texel_per_pixel() {
        assert_eq!(unneeded_levels(1024, 1024.0), 0);
        assert_eq!(unneeded_levels(1024, 256.0), 1);
        assert_eq!(unneeded_levels(1024, 128.0), 2);
        assert_eq!(unneeded_levels(1024, 16.0), MAX_DROPPED_LEVELS);
        assert_eq!(unneeded_levels(1024, 0.0), MAX_DROPPED_LEVELS, "unseen");
        let lens = Perspective {
            fov_degrees: 90.0,
            near: 0.1,
            far: 1000.0,
            shift: [0.0; 2],
        };
        let projection = Lens::Perspective(lens).projection(1.0);
        let view = NeedView {
            camera: CellPosition {
                cell: [0; 3],
                local: [0.0; 3],
            },
            frustum: Frustum::from_view_projection(&projection),
            lens: Lens::Perspective(lens),
            height: 1000.0,
            frame: 1,
            parity: 0,
            background: Handle::NONE,
        };
        // A sphere of radius 1 at distance 10 straight ahead covers a tenth of the height.
        let ahead = view.pixels([0.0, 0.0, -10.0], 1.0);
        assert!((ahead - 100.0).abs() < 0.5, "{ahead}");
        assert_eq!(view.pixels([0.0, 0.0, 10.0], 1.0), 0.0, "behind the camera");
        assert_eq!(view.pixels([0.0, 0.0, -0.5], 1.0), INSIDE);
    }
}
