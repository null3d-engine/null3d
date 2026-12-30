//! The geometry memory limit: the GPU bytes that the meshes may take, which the quality preset
//! sets.
//!
//! When the meshes pass the limit, meshes with levels of detail lose their finest triangles: the
//! base mesh takes the triangles of a coarser level, and keeps only the vertices that the levels
//! left still use. Every mesh keeps its id, so each object that draws one draws the coarser level
//! from the next frame on, and nothing disappears. The storage parks what it took out on the CPU,
//! and gives it back once the meshes leave room.
//!
//! # The band
//!
//! Past the limit, meshes drop levels until they fit 5% below it. They get levels back only while
//! the meshes stay below that band, so a level does not go and come back in turn. The storage looks
//! only after its meshes or the limit changed: a frame that changes no mesh costs nothing here.
//!
//! # The order
//!
//! As in the texture budget, a mesh that dropped fewer levels drops first, then the one that gives
//! back the most bytes, then the lowest id. Levels come back the other way round. A mesh drops at
//! most [`MAX_DROPPED_LEVELS`] levels, and no step that gives back less than [`MIN_DROP_BYTES`].
//!
//! # The work of a frame
//!
//! A frame takes at most [`FRAME_STEPS`] steps, and starts none once it copied [`FRAME_BYTES`]. A
//! step writes the mesh's new data after the old, which waits in the pages. The pages pack over the
//! data that waits in a frame of its own: once a quarter of their bytes waits, or once no step is
//! left. So a change of a thousand meshes moves the pages a few times, and not once for each mesh.
//! Two kinds of steps pack in their own frame, before its upload, so a large mesh never has its old
//! data on the GPU beside the new: those that copied [`FRAME_BYTES`] and leave a quarter waiting,
//! and those that give levels back and would pass the limit with what waits. A call that names a
//! mesh's own data gives the mesh all its levels back. The next pass then packs first, so it drops
//! them again before the upload.
//!
//! # What stays
//!
//! A mesh without levels, a mesh with morph targets, a mesh whose vertices a sketch rewrote, a mesh
//! that draws a tree of cluster patches, and a mesh whose levels share vertices in part keep their
//! data. They count toward the limit, and may pass it. A call that names a mesh's own vertices or
//! triangles gives the mesh its data back first ([`MeshStorage::restore`]).
//!
//! Pieces come along where a mesh sits in one part and its pieces are runs of its own list. Other
//! meshes draw whole while they lack levels.

use super::*;

/// The most levels that one mesh drops.
pub const MAX_DROPPED_LEVELS: usize = 3;
/// The least bytes that a dropped level must give back.
pub const MIN_DROP_BYTES: u64 = 4096;
/// The band below the limit inside which the storage neither drops nor restores, in percent.
pub const BAND_PERCENT: u64 = 5;
/// The most levels that go or come back in one frame.
pub const FRAME_STEPS: usize = 64;
/// The bytes that the steps of one frame may copy. The step that passes them is the frame's last.
pub const FRAME_BYTES: u64 = 4 << 20;
/// The mark of a mesh that no pass tries again, in place of its parked data's place.
const REFUSED: u32 = u32::MAX;

/// What a pass changed: the ids of the meshes that draw other data, with those that the storage
/// used for a while, and where the pages changed.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Refit {
    pub meshes: Vec<u32>,
    pub moves: MeshMoves,
}

/// A mesh's pieces, kept while the mesh lacks its own list.
#[derive(Debug, Default)]
struct KeptPieces {
    pieces: Vec<Piece>,
    groups: Vec<Piece>,
    /// The triangles in piece order, for pieces over a list of their own.
    list: Option<Vec<u32>>,
}

/// The whole data of a mesh and its levels, some of which the mesh does not draw now.
#[derive(Debug, Default)]
struct Parked {
    /// The mesh ids from the finest down.
    meshes: Vec<u32>,
    dropped: usize,
    /// The vertices, in geometries without triangles: the base's alone where the levels draw them,
    /// and each mesh's otherwise.
    own: Vec<Geometry>,
    /// Each mesh's triangles.
    lists: Vec<Vec<u32>>,
    pieces: Vec<KeptPieces>,
    /// The bytes that each dropped level gave back, which it takes to come back.
    freed: [u64; MAX_DROPPED_LEVELS],
}

/// The limit, and the data of the meshes that lack levels.
#[derive(Debug, Default)]
pub(super) struct Fit {
    limit: u64,
    /// The mesh bytes outside the pages, as the last pass saw them.
    beside: u64,
    parked: Vec<Parked>,
    /// The meshes that hold the data that steps replaced, until the pages pack over it, and its
    /// bytes.
    gone: Vec<u32>,
    gone_bytes: u64,
    /// The base meshes whose next level gives back too little, so no pass tries them again.
    refused: Vec<u32>,
    /// True from a pass that found the meshes past the limit until one finds them below the band.
    dropping: bool,
    /// True when a mesh got all its levels back since the last pass, for a call that names its data.
    restored: bool,
    /// True when the meshes or the limit changed since the last pass, or a pass left work.
    pub(super) stale: bool,
}

impl Fit {
    /// Notes that mesh `id` took other triangles or levels.
    #[optimize(size)]
    #[inline(never)]
    pub(super) fn changed(&mut self, id: u32) {
        self.stale = true;
        self.refused.retain(|&base| base != id);
    }
}

#[optimize(size)]
fn copied<T: Copy>(list: &[T]) -> Result<Vec<T>, MeshError> {
    let mut out = Vec::new();
    reserve(&mut out, list.len())?;
    out.extend_from_slice(list);
    Ok(out)
}

impl MeshStorage {
    /// Sets the GPU bytes that the meshes may take, or 0 for no limit, from the next pass on.
    pub fn set_memory_limit(&mut self, bytes: u64) {
        self.fit.stale |= self.fit.limit != bytes;
        self.fit.limit = bytes;
    }

    /// The GPU bytes that the meshes may take, or 0 for no limit.
    pub fn memory_limit(&self) -> u64 {
        self.fit.limit
    }

    /// The bytes of every page's vertices and indices, without room to grow.
    #[optimize(size)]
    #[inline(never)]
    pub fn page_bytes(&self) -> u64 {
        let mut bytes = 0;
        for page in &self.pages {
            let (vertices, indices) = page.buffer_bytes();
            bytes += vertices + indices;
        }
        bytes
    }

    /// The levels that the meshes lack now, over every mesh.
    #[optimize(size)]
    #[inline(never)]
    pub fn dropped_levels(&self) -> u32 {
        let mut levels = 0;
        for parked in &self.fit.parked {
            levels += parked.dropped as u32;
        }
        levels
    }

    /// The bytes of the pages without a limit: with the levels that the meshes lack, and without the
    /// data that waits to go.
    #[optimize(size)]
    pub fn wanted_bytes(&self) -> u64 {
        let mut bytes = self.page_bytes() - self.fit.gone_bytes;
        for parked in &self.fit.parked {
            for freed in &parked.freed[..parked.dropped] {
                bytes += freed;
            }
        }
        bytes
    }

    /// Notes that the levels of mesh `base` changed, so the next pass looks at it again.
    pub fn levels_changed(&mut self, base: u32) {
        self.fit.changed(base);
    }

    /// True when a pass may have work: the meshes, the limit or the `beside` bytes outside the pages
    /// changed, and the meshes pass the limit, or some lack levels or wait to go.
    pub fn wants_fit(&mut self, beside: u64) -> bool {
        let fit = &mut self.fit;
        let stale = fit.stale || fit.beside != beside;
        fit.stale = false;
        fit.beside = beside;
        let (limit, idle) = (fit.limit, fit.parked.is_empty() && fit.gone.is_empty());
        stale && (!idle || (limit > 0 && self.page_bytes() + beside > limit))
    }

    /// Runs one frame's share of the work: drops levels of `chains`, each the ids of a mesh and its
    /// levels from the finest down, until the pages with the bytes beside them fit the limit, or
    /// gives levels back while they fit.
    #[optimize(size)]
    #[inline(never)]
    pub fn fit(&mut self, mut chains: Vec<Vec<u32>>) -> Refit {
        let mut refit = Refit::default();
        let limit = match self.fit.limit {
            0 => u64::MAX,
            limit => limit,
        };
        let bottom = limit - limit / 100 * BAND_PERCENT;
        let held = self.page_bytes();
        // What waits to go counts while levels come back. A drop looks at what stays.
        let mut bytes = held + self.fit.beside;
        let kept = bytes - self.fit.gone_bytes;
        let dropping = kept > if self.fit.dropping { bottom } else { limit };
        self.fit.dropping = dropping;
        // A frame that only packed here would upload the whole mesh, and drop its levels after.
        if std::mem::take(&mut self.fit.restored) && dropping {
            self.take_gone(&mut refit);
        }
        let (mut steps, mut work) = (0, 0);
        if self.fit.gone_bytes < held / 4 || self.fit.gone.is_empty() {
            let mut places = Vec::new();
            let order = match dropping {
                true => {
                    bytes = kept;
                    self.keep_droppable(&mut chains);
                    places = self.parked_places();
                    self.droppable(&chains, &places)
                }
                false => self.returnable(),
            };
            for (key, base, at) in order {
                let cost = key & KEY_BYTES;
                let enough = match dropping {
                    true => bytes <= bottom,
                    false => bytes + cost > bottom,
                };
                if enough || steps == FRAME_STEPS || work >= FRAME_BYTES {
                    break;
                }
                steps += 1;
                if dropping {
                    let at = match places[base as usize] as usize {
                        place @ 1.. => place - 1,
                        0 => match self.park(&chains[at as usize]) {
                            Ok(parked) => {
                                self.fit.parked.push(parked);
                                self.fit.parked.len() - 1
                            }
                            Err(_) => continue,
                        },
                    };
                    match self.install(at, 1, &mut work, &mut refit.meshes) {
                        Some(freed) => bytes -= freed.min(bytes),
                        None => self.fit.refused.push(base),
                    }
                } else if self
                    .install(at as usize, -1, &mut work, &mut refit.meshes)
                    .is_some()
                {
                    bytes += cost;
                }
            }
            self.fit.parked.retain(|parked| parked.dropped > 0);
        }
        // The next frame looks for more room, or packs what still waits.
        self.fit.stale = steps > 0 || !self.fit.gone.is_empty();
        // The GPU would hold the old data of these steps beside the new for a frame.
        let held = self.page_bytes();
        let packs = match dropping {
            true => work >= FRAME_BYTES && self.fit.gone_bytes >= held / 4,
            false => held + self.fit.beside > limit,
        };
        if steps == 0 || packs {
            self.take_gone(&mut refit);
        }
        refit
    }

    /// For each mesh, the place of its parked data, counting from 1: 0 for a mesh that lacks
    /// nothing, and [`REFUSED`] for a base mesh that no pass tries again. A pass looks at every
    /// chain, so a search of the parked data for each would take the square of the models' count.
    #[optimize(size)]
    fn parked_places(&self) -> Vec<u32> {
        let mut places = vec![0; self.meshes.len()];
        for (at, parked) in self.fit.parked.iter().enumerate() {
            for &id in &parked.meshes {
                if let Some(place) = places.get_mut(id as usize) {
                    *place = at as u32 + 1;
                }
            }
        }
        for &base in &self.fit.refused {
            if let Some(place) = places.get_mut(base as usize) {
                *place = REFUSED;
            }
        }
        places
    }

    /// The chains that can drop a level now, in the order that they go: each one's order and bytes,
    /// its base and its place in `chains`.
    #[optimize(size)]
    fn droppable(&self, chains: &[Vec<u32>], places: &[u32]) -> Vec<Step> {
        let mut order = Vec::new();
        for (at, chain) in chains.iter().enumerate() {
            let base = chain[0];
            let dropped = match places[base as usize] {
                REFUSED => continue,
                0 => 0,
                place => self.fit.parked[place as usize - 1].dropped,
            };
            if dropped >= MAX_DROPPED_LEVELS || chain.len() <= dropped + 1 {
                continue;
            }
            // Its vertices shrink about as its triangles do.
            let (bytes, now) = self.mesh_bytes(base);
            let next = self.mesh_bytes(chain[dropped + 1]).1.min(now);
            let saving = bytes * (now - next) / now.max(1);
            if saving >= MIN_DROP_BYTES {
                order.push(step(dropped, KEY_BYTES - saving, base, at));
            }
        }
        sorted(order)
    }

    /// The parked meshes in the order that their levels come back: those that lack the most levels
    /// first, and of those the smallest.
    #[optimize(size)]
    fn returnable(&self) -> Vec<Step> {
        let mut order = Vec::new();
        for (at, parked) in self.fit.parked.iter().enumerate() {
            let dropped = parked.dropped;
            let cost = parked.freed[dropped - 1];
            order.push(step(
                MAX_DROPPED_LEVELS - dropped,
                cost,
                parked.meshes[0],
                at,
            ));
        }
        sorted(order)
    }

    /// Gives mesh `id`, and the meshes that share its levels, all their data back, before a call
    /// that names the mesh's own vertices or triangles. Returns the meshes that changed: none for a
    /// mesh that lacks nothing.
    #[optimize(size)]
    #[inline(never)]
    pub fn restore(&mut self, id: u32) -> Vec<u32> {
        let mut changed = Vec::new();
        if let Some(at) = self.parked_at(id) {
            let all = self.fit.parked[at].dropped as isize;
            self.install(at, -all, &mut 0, &mut changed);
            self.fit.parked.retain(|parked| parked.dropped > 0);
            self.fit.restored = true;
            self.fit.stale = true;
        }
        changed
    }

    /// Settles the parked data of the meshes that a removal of `ids` touches: data whose meshes all
    /// go is dropped, and meshes that stay without one of their levels get their own data back.
    /// Returns the meshes that changed.
    #[optimize(size)]
    #[inline(never)]
    pub fn settle_before_removal(&mut self, ids: &[u32]) -> Vec<u32> {
        let mut changed = Vec::new();
        for &id in ids {
            let Some(at) = self.parked_at(id) else {
                continue;
            };
            let parked = &self.fit.parked[at];
            let base = parked.meshes[0];
            // Levels that draw the base's vertices go with it.
            let mut stays = false;
            if parked.own.len() == parked.meshes.len() || !ids.contains(&base) {
                for mesh in &parked.meshes {
                    stays |= !ids.contains(mesh);
                }
            }
            if stays {
                changed.append(&mut self.restore(base));
            }
            // Without the memory to restore it, a mesh that stays keeps the level that it draws.
            self.fit.parked.retain(|parked| parked.meshes[0] != base);
        }
        changed
    }

    /// Keeps of `chains` those whose levels the storage can take: every mesh is live in one chain
    /// alone, has the base's vertex format, no morph targets and no vertices that a sketch rewrote,
    /// either every level draws the base's vertices or none does and none has joints, and no other
    /// mesh draws the vertices of one of them, apart from the triangle lists of their pieces.
    #[optimize(size)]
    #[inline(never)]
    pub fn keep_droppable(&self, chains: &mut Vec<Vec<u32>>) {
        /// The chain of a mesh that several name.
        const SEVERAL: u32 = u32::MAX;
        let mut owners = vec![0u32; self.meshes.len()];
        for (at, chain) in chains.iter().enumerate() {
            for &id in chain {
                if let Some(owner) = owners.get_mut(id as usize) {
                    *owner = if *owner == 0 { at as u32 + 1 } else { SEVERAL };
                }
            }
        }
        let mut shared_outside = vec![false; chains.len()];
        for (id, slot) in self.meshes.iter().enumerate() {
            let Some(base) = slot.base else {
                continue;
            };
            let owner = owners[base as usize];
            let outside = owner != owners[id] && self.pieces.list(base) != Some(id as u32);
            if self.live[id]
                && outside
                && let Some(shared) = shared_outside.get_mut((owner as usize).wrapping_sub(1))
            {
                *shared = true;
            }
        }
        let mut at = 0;
        chains.retain(|chain| {
            at += 1;
            let base = chain[0];
            let format = self.mesh(base).map(|slot| slot.format);
            let over_base = chain.len() > 1 && self.shares_vertices_with(chain[1], base);
            let mut keeps = chain.len() > 1 && !shared_outside[at - 1];
            for (level, &id) in chain.iter().enumerate() {
                keeps &= self.mesh(id).is_some_and(|slot| {
                    let wanted = (over_base && level > 0).then_some(base);
                    owners[id as usize] == at as u32
                        && slot.targets + slot.updates == 0
                        && Some(slot.format) == format
                        && slot.base == wanted
                        && (over_base || slot.joints == 0)
                });
            }
            keeps
        });
    }

    /// The page bytes that mesh `id` takes for itself, and its indices: a level that draws its
    /// base's vertices takes its indices alone.
    #[optimize(size)]
    #[inline(never)]
    fn mesh_bytes(&self, id: u32) -> (u64, u64) {
        let (mut bytes, mut indices) = (0, 0);
        if let Some(slot) = self.mesh(id) {
            for part in self.parts(slot, false) {
                if !part.shares_vertices {
                    bytes += u64::from(part.vertex_count) * u64::from(vertex::stride(slot.format));
                }
                indices += u64::from(part.index_count);
                bytes += self.placed_indices(part.index_count as usize) as u64 * 2;
            }
        }
        (bytes, indices)
    }

    /// The page bytes that the meshes `ids` take, with the triangle lists of their pieces.
    #[optimize(size)]
    #[inline(never)]
    fn taken_bytes(&self, ids: &[u32]) -> u64 {
        let mut bytes = 0;
        for &id in ids {
            bytes += self.mesh_bytes(id).0;
            if let Some(list) = self.pieces.list(id) {
                bytes += self.mesh_bytes(list).0;
            }
        }
        bytes
    }

    #[optimize(size)]
    #[inline(never)]
    fn parked_at(&self, id: u32) -> Option<usize> {
        let parked = &self.fit.parked;
        (0..parked.len()).find(|&at| parked[at].meshes.contains(&id))
    }

    /// Copies the whole data of the meshes of `chain` and their pieces.
    #[optimize(size)]
    fn park(&self, chain: &[u32]) -> Result<Parked, MeshError> {
        let mut parked = Parked {
            meshes: copied(chain)?,
            ..Parked::default()
        };
        for &id in chain {
            if !self.shares_vertices_with(id, chain[0]) {
                parked.own.push(self.vertices_of(id)?);
            }
            parked.lists.push(self.own_indices(id)?);
            parked.pieces.push(KeptPieces {
                pieces: copied(self.pieces.of(id))?,
                groups: copied(self.pieces.groups(id))?,
                list: match self.pieces.list(id) {
                    Some(list) => Some(self.own_indices(list)?),
                    None => None,
                },
            });
        }
        Ok(parked)
    }

    /// Mesh `id`'s triangles in the mesh's own numbering.
    #[optimize(size)]
    #[inline(never)]
    fn own_indices(&self, id: u32) -> Result<Vec<u32>, MeshError> {
        let slot = self.mesh(id).ok_or(MeshError::UnknownMesh)?;
        let sources = self.part_sources(slot);
        let mut indices = Vec::new();
        let mut before = 0;
        for part in self.parts(slot, false) {
            reserve(&mut indices, part.index_count as usize)?;
            for (_, own) in self.part_corners(part, sources.map(|sources| &sources[before..])) {
                indices.push(own);
            }
            before += part.vertex_count as usize;
        }
        Ok(indices)
    }

    /// Mesh `id`'s vertices in its own order. A vertex of a split mesh that no triangle uses, which
    /// no part holds, reads as zeros.
    #[optimize(size)]
    fn vertices_of(&self, id: u32) -> Result<Geometry, MeshError> {
        let slot = self.mesh(id).ok_or(MeshError::UnknownMesh)?;
        let stride = vertex::stride(slot.format) as usize;
        let sources = self.part_sources(slot);
        let mut vertices = Vec::new();
        let bytes = slot.vertex_count as usize * stride;
        reserve(&mut vertices, bytes)?;
        vertices.resize(bytes, 0);
        let mut before = 0;
        for part in self.parts(slot, false) {
            let page = &self.pages[part.page as usize].vertices;
            let first = part.first_vertex as usize * stride;
            let count = part.vertex_count as usize;
            // A mesh in one part copies as one run, and each vertex of a split one goes to its place.
            let run = if sources.is_some() { 1 } else { count.max(1) };
            for local in (0..count).step_by(run) {
                let own = sources.map_or(local, |sources| sources[before + local] as usize);
                let (from, mut to) = (first + local * stride, own * stride);
                for bytes in page.slices(from..from + run * stride) {
                    vertices[to..to + bytes.len()].copy_from_slice(bytes);
                    to += bytes.len();
                }
            }
            before += count;
        }
        Ok(Geometry {
            format: slot.format,
            vertices,
            indices: Vec::new(),
        })
    }

    /// Makes the meshes of the parked entry `at` draw as they do with `more` levels dropped than
    /// now. The data that they drew waits in meshes that go with the next packing. Adds the bytes
    /// that it copies to `work` and the meshes that change to `changed`, and returns the bytes that
    /// the step gives back. A drop that gives back too little changes nothing and returns `None`,
    /// as does a step that the memory cannot hold.
    #[optimize(size)]
    #[inline(never)]
    fn install(
        &mut self,
        at: usize,
        more: isize,
        work: &mut u64,
        changed: &mut Vec<u32>,
    ) -> Option<u64> {
        let mut parked = std::mem::take(&mut self.fit.parked[at]);
        let dropped = parked.dropped.wrapping_add_signed(more);
        let levels = parked.meshes.len();
        let held = self.page_bytes();
        let before = self.taken_bytes(&parked.meshes);
        // Meshes that share vertices change together. Of the others, only those finer than both
        // steps change what they draw.
        let shared = parked.own.len() < levels;
        let groups = match shared {
            true => 1,
            false => dropped.max(parked.dropped),
        };
        let mut made = Vec::new();
        let mut done = true;
        for group in 0..groups {
            let own = &parked.own[if shared { 0 } else { group.max(dropped) }];
            let members = if shared { 0..levels } else { group..group + 1 };
            let whole = !shared || dropped == 0;
            done &= self
                .add_group(&parked, own, members, dropped, whole, &mut made)
                .is_ok();
        }
        let unchanged = self.taken_bytes(&parked.meshes[made.len().min(levels)..]);
        let mut after = self.taken_bytes(&made) + unchanged;
        done &= more < 0 || after + MIN_DROP_BYTES <= before;
        changed.extend_from_slice(&made);
        if done {
            for (&id, &made) in parked.meshes.iter().zip(&made) {
                self.trade(id, made);
            }
            if shared {
                for level in 1..levels {
                    self.meshes[parked.meshes[level] as usize].base = Some(parked.meshes[0]);
                    self.meshes[made[level] as usize].base = Some(made[0]);
                }
            }
            self.give_pieces(&parked, dropped);
            after = self.taken_bytes(&parked.meshes);
            changed.extend_from_slice(&parked.meshes);
            if more > 0 {
                parked.freed[parked.dropped] = before.saturating_sub(after);
            }
            parked.dropped = dropped;
        }
        *work += before + self.page_bytes() - held;
        // Either the old data or the refused copy waits to go.
        self.fit.gone_bytes += self.taken_bytes(&made);
        self.fit.gone.append(&mut made);
        self.fit.parked[at] = parked;
        done.then(|| before.saturating_sub(after))
    }

    /// Adds the meshes `members` of `parked`, which draw the vertices `own`, as they draw with
    /// `dropped` levels dropped, and lists their ids in `made`. All vertices come along where
    /// `whole`, and those that the triangles use otherwise. The first mesh has the bounds and the
    /// joint spheres of the mesh that it stands for.
    #[optimize(size)]
    fn add_group(
        &mut self,
        parked: &Parked,
        own: &Geometry,
        members: std::ops::Range<usize>,
        dropped: usize,
        whole: bool,
        made: &mut Vec<u32>,
    ) -> Result<(), MeshError> {
        let list = |level: usize| &parked.lists[level.max(dropped)];
        let mut places: Vec<u32> = Vec::new();
        reserve(&mut places, own.vertex_count())?;
        places.resize(own.vertex_count(), u32::from(whole));
        for level in members.clone() {
            for &v in list(level) {
                places[v as usize] = 1;
            }
        }
        // The vertices keep their order, so the coarser levels read them as near together as before.
        let stride = own.stride();
        let mut geometry = Geometry {
            format: own.format,
            ..Geometry::default()
        };
        let mut kept = 0;
        for &used in &places {
            kept += used as usize;
        }
        reserve(&mut geometry.vertices, kept * stride)?;
        kept = 0;
        for (place, bytes) in places.iter_mut().zip(own.vertices.chunks_exact(stride)) {
            if std::mem::replace(place, kept as u32) == 1 {
                geometry.vertices.extend_from_slice(bytes);
                kept += 1;
            }
        }
        for level in members.clone() {
            let mut indices = Vec::new();
            reserve(&mut indices, list(level).len())?;
            for &v in list(level) {
                indices.push(places[v as usize]);
            }
            if level > members.start {
                let base = made[0];
                made.push(match self.meshes[base as usize].part_count > 1 {
                    true => self.add_split_level(base, &indices, false),
                    false => self.add_level(base, &indices),
                }?);
                continue;
            }
            geometry.indices = indices;
            let old = self.meshes[parked.meshes[level] as usize];
            let new = self.add(&geometry)?;
            made.push(new);
            let slot = &mut self.meshes[new as usize];
            (slot.center, slot.radius) = (old.center, old.radius);
            // The joint count sizes each skin's palette, so the spheres stay the whole mesh's.
            slot.joints = old.joints;
            let first = old.first_sphere as usize;
            self.spheres.truncate(slot.first_sphere as usize);
            self.spheres
                .extend_from_within(first..first + old.joints as usize);
        }
        Ok(())
    }

    /// Gives mesh `id` the data of mesh `made`, and `made` that of `id`, to go.
    #[optimize(size)]
    fn trade(&mut self, id: u32, made: u32) {
        if let Some(list) = self.pieces.take_list(id) {
            // The list goes with the data that it draws.
            self.meshes[list as usize].base = Some(made);
            self.fit.gone_bytes += self.taken_bytes(&[list]);
            self.fit.gone.push(list);
        }
        self.pieces.clear(id);
        self.piece_check.forget(id);
        self.meshes.swap(id as usize, made as usize);
    }

    /// Gives the meshes of `parked` the pieces of the triangles that they draw with `dropped`
    /// levels dropped.
    #[optimize(size)]
    fn give_pieces(&mut self, parked: &Parked, dropped: usize) {
        for (level, &id) in parked.meshes.iter().enumerate() {
            let kept = &parked.pieces[level.max(dropped)];
            if kept.pieces.is_empty() {
                continue;
            }
            // A mesh whose pieces do not fit draws whole.
            let whole = self.mesh(id).is_some_and(|slot| slot.part_count == 1);
            let _ = match &kept.list {
                Some(list) if dropped == 0 => {
                    self.set_piece_list(id, list, &kept.pieces, &kept.groups)
                }
                None if dropped == 0 || whole => self.set_pieces(id, &kept.pieces, &kept.groups),
                _ => Ok(()),
            };
        }
    }

    /// Packs the pages over the meshes that wait to go, and frees their ids: no object ever named
    /// them.
    #[optimize(size)]
    fn take_gone(&mut self, refit: &mut Refit) {
        let gone = std::mem::take(&mut self.fit.gone);
        self.fit.gone_bytes = 0;
        if !gone.is_empty() {
            // A pass can pack twice, and these meshes have no morph deltas to move.
            refit.moves.pages.append(&mut self.remove(&gone).pages);
            self.release(&gone);
            refit.meshes.extend(gone);
        }
    }
}

/// A step that a pass can take: its order in the high bits with its bytes in the low ones, the base
/// mesh, and a place in a list.
type Step = (u64, u32, u32);
/// The bits of a step's key that hold its bytes.
const KEY_BYTES: u64 = (1 << 48) - 1;

fn step(rank: usize, bytes: u64, base: u32, at: usize) -> Step {
    ((rank as u64) << 48 | bytes, base, at as u32)
}

/// `order` with the smallest key first, and of those the lowest id.
#[optimize(size)]
#[inline(never)]
fn sorted(mut order: Vec<Step>) -> Vec<Step> {
    heap_sort_by(&mut order, |a, b| (a.0, a.1) < (b.0, b.1));
    order
}

#[cfg(test)]
mod tests {
    use super::*;

    const PACKINGS: [Packing; 2] = [Packing::Pages, Packing::SharedBuffers];
    const COLUMNS: u32 = 64;

    /// The triangles of a grid of `COLUMNS` squares each way that joins every `step`th vertex.
    fn squares(step: u32) -> Vec<u32> {
        let row = COLUMNS + 1;
        let mut indices = Vec::new();
        for y in (0..COLUMNS).step_by(step as usize) {
            for x in (0..COLUMNS).step_by(step as usize) {
                let (a, b) = (y * row + x, (y + step) * row + x);
                indices.extend_from_slice(&[a, a + step, b, b, a + step, b + step]);
            }
        }
        indices
    }

    /// A flat grid at height `z`, whose vertices all differ.
    fn grid(z: f32) -> Geometry {
        let mut g = Geometry::default();
        for y in 0..=COLUMNS {
            for x in 0..=COLUMNS {
                for value in [x as f32, y as f32, z, 0.0, 0.0, 1.0] {
                    g.vertices.extend_from_slice(&value.to_le_bytes());
                }
            }
        }
        g.indices = squares(1);
        g
    }

    /// `g` with the triangles `indices` and only the vertices that they use.
    fn alone(g: &Geometry, indices: Vec<u32>) -> Geometry {
        let stride = g.stride();
        let mut out = Geometry {
            format: g.format,
            ..Geometry::default()
        };
        for v in indices {
            let at = v as usize * stride;
            out.vertices.extend_from_slice(&g.vertices[at..at + stride]);
            out.indices.push(out.indices.len() as u32);
        }
        out
    }

    /// Adds the grid at `z` with three lower levels that share its vertices.
    fn shared(storage: &mut MeshStorage, z: f32) -> Vec<u32> {
        let base = storage.add(&grid(z)).unwrap();
        let split = storage.mesh(base).unwrap().part_count > 1;
        let mut meshes = vec![base];
        for step in [2, 4, 8] {
            meshes.push(
                match split {
                    true => storage.add_split_level(base, &squares(step), false),
                    false => storage.add_level(base, &squares(step)),
                }
                .unwrap(),
            );
        }
        meshes
    }

    /// The positions that mesh `id` draws, sorted by triangle: a split mesh may draw its triangles
    /// in another order.
    fn drawn(storage: &MeshStorage, id: u32) -> Vec<[[u32; 3]; 3]> {
        let triangles = storage.triangles(id).unwrap();
        let mut all: Vec<_> = (0..triangles.count())
            .map(|i| triangles.triangle(i).map(|p| p.map(f32::to_bits)))
            .collect();
        all.sort();
        all
    }

    fn all_drawn(storage: &MeshStorage, chain: &[u32]) -> Vec<Vec<[[u32; 3]; 3]>> {
        chain.iter().map(|&id| drawn(storage, id)).collect()
    }

    /// The passes of the frames that follow, until one leaves nothing to do. Returns the meshes that
    /// changed, or `None` where no frame ran a pass.
    fn pass(storage: &mut MeshStorage, chains: &[Vec<u32>]) -> Option<Vec<u32>> {
        let mut changed = None;
        for _ in 0..10_000 {
            if !storage.wants_fit(0) {
                return changed;
            }
            let refit = storage.fit(chains.to_vec());
            changed.get_or_insert_with(Vec::new).extend(refit.meshes);
        }
        panic!("the passes never settle");
    }

    fn limited(storage: &mut MeshStorage, bytes: u64, chains: &[Vec<u32>]) -> Option<Vec<u32>> {
        storage.set_memory_limit(bytes);
        pass(storage, chains)
    }

    fn can_drop(storage: &MeshStorage, chain: &[u32]) -> bool {
        let mut chains = vec![chain.to_vec()];
        storage.keep_droppable(&mut chains);
        !chains.is_empty()
    }

    #[test]
    fn the_bytes_that_the_meshes_ask_for_stay_while_levels_go_and_come_back() {
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let chains = [shared(&mut storage, 0.0), shared(&mut storage, 1.0)];
        let whole = storage.page_bytes();
        assert_eq!(storage.wanted_bytes(), whole);
        storage.set_memory_limit(1);
        while storage.wants_fit(0) {
            storage.fit(chains.to_vec());
            assert_eq!(storage.wanted_bytes(), whole);
        }
        assert!(storage.page_bytes() < whole);
        limited(&mut storage, 0, &chains).unwrap();
        assert_eq!([storage.wanted_bytes(), storage.page_bytes()], [whole; 2]);
    }

    fn dropped_of(storage: &MeshStorage, chain: &[u32]) -> usize {
        let at = storage.parked_at(chain[0]);
        at.map_or(0, |at| storage.fit.parked[at].dropped)
    }

    #[test]
    fn meshes_past_the_limit_draw_a_coarser_level_and_get_theirs_back_with_the_room() {
        for packing in PACKINGS {
            // One part, and a mesh that small pages split.
            for page_limit in [MAX_BUFFER_BYTES, 32768] {
                let mut storage = MeshStorage::with_page_limit(packing, page_limit);
                let other = storage.add(&grid(9.0)).unwrap();
                let chain = shared(&mut storage, 0.0);
                let last = storage.add(&grid(5.0)).unwrap();
                let chains = [chain.clone()];
                assert!(can_drop(&storage, &chain));
                let whole = all_drawn(&storage, &chain);
                let kept = [other, last].map(|id| drawn(&storage, id));
                let bytes = storage.page_bytes();
                let mesh = *storage.mesh(chain[0]).unwrap();

                // Under the limit, and at it, nothing changes.
                assert_eq!(limited(&mut storage, bytes, &chains), None);
                assert_eq!(storage.dropped_levels(), 0);

                // A byte past it, the base and its first level draw the first level.
                let refit = limited(&mut storage, bytes - 1, &chains).unwrap();
                assert!(chain.iter().all(|id| refit.contains(id)));
                assert_eq!(storage.dropped_levels(), 1);
                assert!(storage.page_bytes() < bytes);
                let one = all_drawn(&storage, &chain);
                assert_eq!(one[0], whole[1]);
                assert_eq!(one[1..], whole[1..]);
                assert_eq!([other, last].map(|id| drawn(&storage, id)), kept);
                // The objects' bounds stay.
                let now = storage.mesh(chain[0]).unwrap();
                assert_eq!((now.center, now.radius), (mesh.center, mesh.radius));
                // A frame that changes nothing runs no pass.
                assert_eq!(pass(&mut storage, &chains), None);

                // The smallest limit takes three levels and no more, and leaves the others whole.
                limited(&mut storage, 1, &chains).unwrap();
                assert_eq!(storage.dropped_levels(), 3);
                let least = all_drawn(&storage, &chain);
                assert!(least.iter().all(|level| *level == whole[3]));
                assert_eq!([other, last].map(|id| drawn(&storage, id)), kept);

                // No limit gives every level back, in the bytes that they took.
                limited(&mut storage, 0, &chains).unwrap();
                assert_eq!(storage.dropped_levels(), 0);
                assert_eq!(all_drawn(&storage, &chain), whole);
                assert_eq!(storage.page_bytes(), bytes);
                assert!(storage.fit.parked.is_empty());
                // The meshes that the passes used are free again.
                assert_eq!(storage.add(&grid(1.0)).unwrap(), last + 1);
            }
        }
    }

    #[test]
    fn levels_come_back_only_while_the_meshes_stay_below_the_band() {
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let chains = [shared(&mut storage, 0.0), shared(&mut storage, 1.0)];
        let bytes = storage.page_bytes();
        limited(&mut storage, bytes * 3 / 4, &chains).unwrap();
        // The lowest id drops first of two alike.
        assert_eq!(dropped_of(&storage, &chains[0]), 1);
        assert_eq!(dropped_of(&storage, &chains[1]), 0);
        // Room for the level, but not below the band, gives nothing back.
        if let Some(refit) = limited(&mut storage, bytes + 1000, &chains) {
            assert!(refit.is_empty());
        }
        assert_eq!(storage.dropped_levels(), 1);
        limited(&mut storage, bytes * 100 / 95 + 1000, &chains).unwrap();
        assert_eq!(storage.dropped_levels(), 0);
    }

    #[test]
    fn every_mesh_drops_a_level_before_one_drops_two_and_the_largest_goes_first() {
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let small = {
            let base = storage.add(&alone(&grid(0.0), squares(4))).unwrap();
            let half: Vec<u32> = (0..squares(8).len() as u32).collect();
            let quarter: Vec<u32> = (0..96).collect();
            let levels = [half, quarter].map(|list| storage.add_level(base, &list).unwrap());
            vec![base, levels[0], levels[1]]
        };
        let large = shared(&mut storage, 1.0);
        let chains = [small.clone(), large.clone()];
        let bytes = storage.page_bytes();
        limited(&mut storage, bytes - 1, &chains).unwrap();
        assert_eq!(dropped_of(&storage, &large), 1);
        assert_eq!(dropped_of(&storage, &small), 0);
        let now = storage.page_bytes();
        limited(&mut storage, now - 1, &chains).unwrap();
        assert_eq!(dropped_of(&storage, &large), 1);
        assert_eq!(dropped_of(&storage, &small), 1);
    }

    #[test]
    fn levels_with_vertices_of_their_own_take_the_place_of_finer_ones_too() {
        for packing in PACKINGS {
            let mut storage = MeshStorage::new(packing);
            let g = grid(0.0);
            let chain: Vec<u32> = [1, 2, 4]
                .map(|step| storage.add(&alone(&g, squares(step))).unwrap())
                .to_vec();
            let chains = [chain.clone()];
            let whole = all_drawn(&storage, &chain);
            let bytes = storage.page_bytes();
            limited(&mut storage, bytes - 1, &chains).unwrap();
            assert_eq!(all_drawn(&storage, &chain)[0], whole[1]);
            assert!(storage.page_bytes() < bytes);
            limited(&mut storage, 1, &chains).unwrap();
            assert_eq!(storage.dropped_levels(), 2);
            let least = all_drawn(&storage, &chain);
            assert!(least.iter().all(|level| *level == whole[2]));
            limited(&mut storage, 0, &chains).unwrap();
            assert_eq!(all_drawn(&storage, &chain), whole);
            assert_eq!(storage.page_bytes(), bytes);
        }
    }

    #[test]
    fn a_mesh_that_cannot_shrink_keeps_its_data() {
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let small = storage.add(&alone(&grid(3.0), squares(8))).unwrap();
        let plain = storage.add(&grid(2.0)).unwrap();
        let moved = shared(&mut storage, 1.0);
        let chain = shared(&mut storage, 0.0);
        let zeros = [0u8; 12];
        let position = vertex::POSITION;
        storage
            .update_vertices(moved[0], position, 3, 0, 1, &zeros)
            .unwrap();
        assert!(!can_drop(&storage, &moved));
        let chains = [chain.clone()];
        assert!(can_drop(&storage, &chain));
        let kept = [small, moved[0]].map(|id| drawn(&storage, id));
        limited(&mut storage, 1, &chains).unwrap();
        assert_eq!(dropped_of(&storage, &chain), 3);
        assert_eq!([small, moved[0]].map(|id| drawn(&storage, id)), kept);
        assert_eq!(drawn(&storage, plain).len(), squares(1).len() / 3);
        // A level with vertices of another layout cannot stand in for the base's.
        let mut other = alone(&grid(0.0), squares(2));
        let stride = other.stride();
        other.format = vertex::UV0;
        other.vertices = other
            .vertices
            .chunks(stride)
            .flat_map(|v| [v, &[0; 8]].concat())
            .collect();
        let meshes = [grid(0.0), other].map(|g| storage.add(&g).unwrap());
        assert!(!can_drop(&storage, &meshes));
    }

    #[test]
    fn a_skinned_mesh_keeps_its_joints() {
        let format = vertex::JOINTS | vertex::WEIGHTS;
        let mut g = Geometry {
            format,
            ..Geometry::default()
        };
        // 600 triangles apart, each of a joint of its own up to 100.
        for v in 0..1800u32 {
            for value in [v as f32, (v % 3) as f32, 0.0, 0.0, 1.0, 0.0] {
                g.vertices.extend_from_slice(&f32::to_le_bytes(value));
            }
            g.vertices.extend_from_slice(&[(v / 18) as u8, 0, 0, 0]);
            for w in [1.0f32, 0.0, 0.0, 0.0] {
                g.vertices.extend_from_slice(&w.to_le_bytes());
            }
            g.indices.push(v);
        }
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let base = storage.add(&g).unwrap();
        // The level names the first joints alone.
        let level = storage.add_level(base, &g.indices[..90]).unwrap();
        let chains = [vec![base, level]];
        let joints = |storage: &MeshStorage, id| {
            let slot = storage.mesh(id).unwrap();
            storage.joint_spheres(slot).to_vec()
        };
        let spheres = joints(&storage, base);
        assert_eq!(spheres.len(), 100);
        limited(&mut storage, 1, &chains).unwrap();
        assert_eq!(drawn(&storage, base).len(), 30);
        assert_eq!(joints(&storage, base), spheres);
        assert_eq!(joints(&storage, level), spheres);
        limited(&mut storage, 0, &chains).unwrap();
        assert_eq!(drawn(&storage, base).len(), 600);
        assert_eq!(joints(&storage, base), spheres);
        assert_eq!(storage.spheres.len(), 100);
    }

    #[test]
    fn a_removal_drops_the_parked_data_or_restores_the_meshes_that_stay() {
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let chains = [shared(&mut storage, 0.0), shared(&mut storage, 1.0)];
        let whole = all_drawn(&storage, &chains[1]);
        limited(&mut storage, 1, &chains).unwrap();
        let refit = storage.settle_before_removal(&chains[0][..1]);
        assert!(refit.is_empty(), "the levels go with their base");
        storage.remove(&chains[0][..1]);
        assert_eq!(storage.fit.parked.len(), 1);
        // One level of the second goes alone: the base draws its own triangles again.
        let level = chains[1][1];
        let refit = storage.settle_before_removal(&[level]);
        assert!(refit.contains(&chains[1][0]));
        storage.remove(&[level]);
        assert_eq!(drawn(&storage, chains[1][0]), whole[0]);
        assert!(storage.fit.parked.is_empty());
    }

    #[test]
    fn pieces_follow_the_triangles_that_a_mesh_draws() {
        let half = |list: &[u32]| {
            let triangles = list.len() as u32 / 3;
            [triangles / 4, triangles - triangles / 4].map(|triangles| Piece {
                triangles,
                sphere: [0.0, 0.0, 0.0, 100.0],
                cone: [0.0, 0.0, 1.0, 2.0],
            })
        };
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let chain = shared(&mut storage, 0.0);
        let [base, first, ..] = chain[..] else {
            panic!("four meshes")
        };
        let own = half(&squares(1));
        let coarse = half(&squares(2));
        // The base's pieces lie over a list of their own, and the level's over its list.
        storage
            .set_piece_list(base, &squares(1), &own, &[])
            .unwrap();
        storage.set_pieces(first, &coarse, &[]).unwrap();
        let chains = [chain.clone()];
        assert!(can_drop(&storage, &chain));
        let bytes = storage.page_bytes();
        limited(&mut storage, bytes - 1, &chains).unwrap();
        assert_eq!(storage.pieces(base), coarse);
        assert_eq!(
            storage.piece_parts(base)[0].index_count,
            squares(2).len() as u32
        );
        limited(&mut storage, 0, &chains).unwrap();
        assert_eq!(storage.pieces(base), own);
        assert_eq!(storage.pieces(first), coarse);
        assert_eq!(
            storage.piece_parts(base)[0].index_count,
            squares(1).len() as u32
        );
        assert_eq!(storage.page_bytes(), bytes);
    }

    #[test]
    fn edge_lists_follow_the_triangles_that_a_mesh_draws() {
        for packing in PACKINGS {
            let mut storage = MeshStorage::new(packing);
            let chain = shared(&mut storage, 0.0);
            storage.keep_edges();
            let chains = [chain.clone()];
            let bytes = storage.page_bytes();
            limited(&mut storage, bytes - 1, &chains).unwrap();
            let slot = storage.mesh(chain[0]).unwrap();
            let edges: u32 = storage
                .parts(slot, true)
                .iter()
                .map(|p| p.index_count)
                .sum();
            assert_eq!(edges, 2 * squares(2).len() as u32);
            limited(&mut storage, 0, &chains).unwrap();
            assert_eq!(storage.page_bytes(), bytes);
        }
    }
}
