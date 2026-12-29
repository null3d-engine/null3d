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
//! back the most bytes, then the lowest id. A mesh drops at most [`MAX_DROPPED_LEVELS`] levels, and
//! no step that gives back less than [`MIN_DROP_BYTES`].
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
/// The bytes that the storage copies before it takes the old data out, so a pass over many meshes
/// needs little room beside them.
const BATCH_BYTES: u64 = 32 << 20;

/// A mesh with its levels: the mesh ids from the finest down.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chain {
    pub meshes: Vec<u32>,
}

/// What a pass changed: the ids of the meshes that draw other data, with those that the pass used
/// for a while, and where the pages changed.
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
#[derive(Debug)]
struct Parked {
    meshes: Vec<u32>,
    dropped: usize,
    /// The data of each mesh with vertices of its own: of the base alone where the levels share its
    /// vertices, and of every mesh otherwise.
    own: Vec<Geometry>,
    /// Each lower level's triangles in the base's numbering, where the levels share its vertices.
    lists: Vec<Vec<u32>>,
    pieces: Vec<KeptPieces>,
    /// The bytes that each dropped level gave back, which it takes to come back.
    freed: [u64; MAX_DROPPED_LEVELS],
}

impl Parked {
    fn shared(&self) -> bool {
        self.own.len() == 1
    }
}

/// The limit, and the data of the meshes that lack levels.
#[derive(Debug, Default)]
pub(super) struct Fit {
    limit: u64,
    parked: Vec<Parked>,
    /// True when the meshes or the limit changed since the last pass.
    pub(super) stale: bool,
}

impl MeshMoves {
    /// Adds the changes of `other`, made after these.
    fn join(&mut self, other: MeshMoves) {
        for (page, vertices, indices) in other.pages {
            match self.pages.iter_mut().find(|entry| entry.0 == page) {
                Some(entry) => {
                    entry.1 = entry.1.min(vertices);
                    entry.2 = entry.2.min(indices);
                }
                None => self.pages.push((page, vertices, indices)),
            }
        }
        self.morph_texels = match (self.morph_texels, other.morph_texels) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
    }
}

/// `list` with each vertex renumbered by `places`.
fn renumbered(list: &[u32], places: &[u32]) -> Result<Vec<u32>, MeshError> {
    let mut out = Vec::new();
    reserve(&mut out, list.len())?;
    out.extend(list.iter().map(|&v| places[v as usize]));
    Ok(out)
}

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
    pub fn page_bytes(&self) -> u64 {
        self.pages
            .iter()
            .map(|page| {
                let (vertices, indices) = page.buffer_bytes();
                vertices + indices
            })
            .sum()
    }

    /// The levels that the meshes lack now, over every mesh.
    pub fn dropped_levels(&self) -> u32 {
        self.fit.parked.iter().map(|p| p.dropped as u32).sum()
    }

    /// Notes that a mesh's levels changed, so the next pass looks at the meshes again.
    pub fn levels_changed(&mut self) {
        self.fit.stale = true;
    }

    /// True when a pass may have a level to drop or to give back: the meshes or the limit changed,
    /// and the meshes, with `other` bytes beside the pages, pass the limit or leave room below its
    /// band while some mesh lacks levels.
    pub fn wants_fit(&mut self, other: u64) -> bool {
        if !std::mem::take(&mut self.fit.stale) {
            return false;
        }
        let limit = self.fit.limit;
        let bytes = self.page_bytes() + other;
        (limit > 0 && bytes > limit) || (!self.fit.parked.is_empty() && bytes < self.bottom())
    }

    /// The bytes under which levels come back: below the band, or any where no limit holds.
    fn bottom(&self) -> u64 {
        match self.fit.limit {
            0 => u64::MAX,
            limit => limit - limit * BAND_PERCENT / 100,
        }
    }

    /// Drops levels of `chains` until the pages, with `other` bytes beside them, fit the limit, or
    /// gives levels back while they fit.
    pub fn fit(&mut self, other: u64, chains: &[Chain]) -> Refit {
        let mut refit = Refit::default();
        let limit = self.fit.limit;
        if limit > 0 && self.page_bytes() + other > limit {
            self.drop_levels(other, chains, &mut refit);
        } else {
            self.give_levels_back(other, &mut refit);
        }
        // The pass's own changes ask for no other pass.
        self.fit.stale = false;
        refit
    }

    fn drop_levels(&mut self, other: u64, chains: &[Chain], refit: &mut Refit) {
        let bottom = self.bottom();
        let mut gone = Vec::new();
        let mut pending = 0;
        // The pages hold the data that `gone` names until the batch takes it out.
        let mut bytes = self.page_bytes() + other;
        for dropped in 0..MAX_DROPPED_LEVELS {
            let mut round: Vec<(u64, u32, usize)> = chains
                .iter()
                .enumerate()
                .filter(|(_, chain)| self.dropped_of(&chain.meshes) == dropped)
                .filter(|(_, chain)| chain.meshes.len() > dropped + 1)
                .map(|(at, chain)| (self.saving(chain, dropped), chain.meshes[0], at))
                .collect();
            heap_sort_by(&mut round, |a, b| (b.0, a.1) < (a.0, b.1));
            for (_, _, at) in round {
                if bytes <= bottom {
                    break;
                }
                let Some(freed) = self.drop_level(&chains[at], &mut gone, refit) else {
                    continue;
                };
                bytes -= freed;
                pending += freed;
                if pending >= BATCH_BYTES {
                    self.take_gone(&mut gone, refit);
                    pending = 0;
                }
            }
        }
        self.take_gone(&mut gone, refit);
    }

    fn give_levels_back(&mut self, other: u64, refit: &mut Refit) {
        let bottom = self.bottom();
        let mut gone = Vec::new();
        let mut bytes = self.page_bytes() + other;
        // The meshes that lack the most levels come first, and of those the smallest.
        let mut order: Vec<(usize, u64, u32)> = Vec::new();
        for lacking in (1..=MAX_DROPPED_LEVELS).rev() {
            order.clear();
            order.extend(
                self.fit
                    .parked
                    .iter()
                    .filter(|p| p.dropped == lacking)
                    .map(|p| (lacking, p.freed[lacking - 1], p.meshes[0])),
            );
            heap_sort_by(&mut order, |a, b| (a.1, a.2) < (b.1, b.2));
            for &(_, cost, base) in &order {
                if bytes.saturating_add(cost) > bottom {
                    break;
                }
                let Some(at) = self.parked_at(base) else {
                    continue;
                };
                let installed = self.install(at, lacking - 1, &mut gone, refit);
                self.take_gone(&mut gone, refit);
                if installed.is_err() {
                    return;
                }
                bytes += cost;
            }
        }
    }

    /// Gives mesh `id`, and the meshes that share its levels, all their data back, before a call
    /// that names the mesh's own vertices or triangles. Returns what changed, or `None` for a mesh
    /// that lacks nothing.
    pub fn restore(&mut self, id: u32) -> Option<Refit> {
        let at = self.parked_at(id)?;
        let mut refit = Refit::default();
        let mut gone = Vec::new();
        let _ = self.install(at, 0, &mut gone, &mut refit);
        self.take_gone(&mut gone, &mut refit);
        self.fit.stale = true;
        Some(refit)
    }

    /// Settles the parked data of the meshes that a removal of `ids` touches: data whose meshes all
    /// go is dropped, and meshes that stay without one of their levels get their own data back.
    pub fn settle_before_removal(&mut self, ids: &[u32]) -> Refit {
        let mut refit = Refit::default();
        let mut k = 0;
        while k < self.fit.parked.len() {
            let parked = &self.fit.parked[k];
            let goes = |id: &u32| ids.contains(id);
            let all =
                parked.meshes.iter().all(goes) || (parked.shared() && goes(&parked.meshes[0]));
            if all {
                self.fit.parked.swap_remove(k);
            } else if parked.meshes.iter().any(goes) {
                let base = parked.meshes[0];
                if let Some(back) = self.restore(base) {
                    refit.meshes.extend(back.meshes);
                    refit.moves.join(back.moves);
                }
                // Without the memory to restore it, the mesh keeps the level that it draws.
                self.fit.parked.retain(|p| p.meshes[0] != base);
            } else {
                k += 1;
            }
        }
        refit
    }

    /// True when the storage can take levels from `chain`: every mesh is live, holds no morph
    /// targets and no vertices that a sketch rewrote, and either every level draws the base's
    /// vertices or none does and none has joints.
    pub fn can_drop(&self, chain: &Chain) -> bool {
        let [base, levels @ ..] = chain.meshes.as_slice() else {
            return false;
        };
        let slots = || chain.meshes.iter().map(|&id| self.mesh(id));
        let plain = slots().all(|slot| slot.is_some_and(|s| s.targets == 0 && s.updates == 0));
        let of_base = |id: &u32| self.shares_vertices_with(*id, *base);
        let apart = || {
            slots().all(|slot| {
                slot.is_some_and(|s| {
                    s.base.is_none()
                        && s.joints == 0
                        && s.format == self.meshes[*base as usize].format
                })
            })
        };
        !levels.is_empty()
            && plain
            && self.meshes[*base as usize].base.is_none()
            && (levels.iter().all(of_base) || apart())
            && !self.drawn_from_outside(&chain.meshes)
    }

    /// True when a live mesh outside `meshes` draws the vertices of one of them, apart from the
    /// triangle lists of their pieces.
    fn drawn_from_outside(&self, meshes: &[u32]) -> bool {
        self.meshes.iter().enumerate().any(|(id, slot)| {
            let id = id as u32;
            self.live[id as usize]
                && slot.base.is_some_and(|base| {
                    meshes.contains(&base) && self.pieces.list(base) != Some(id)
                })
                && !meshes.contains(&id)
        })
    }

    /// The live meshes that hold vertices of their own and that the limit cannot make smaller now,
    /// the largest first: each one's bytes and id. `chains` lists the meshes that can drop levels.
    pub fn largest_fixed(&self, chains: &[Chain]) -> Vec<(u64, u32)> {
        let shrinks = |id: u32| {
            chains.iter().any(|chain| {
                let dropped = self.dropped_of(&chain.meshes);
                chain.meshes.contains(&id)
                    && dropped < MAX_DROPPED_LEVELS
                    && chain.meshes.len() > dropped + 1
            })
        };
        let mut fixed: Vec<(u64, u32)> = (0..self.count())
            .filter(|&id| self.mesh(id).is_some_and(|slot| slot.base.is_none()) && !shrinks(id))
            .map(|id| (self.mesh_bytes(id), id))
            .collect();
        heap_sort_by(&mut fixed, |a, b| (b.0, a.1) < (a.0, b.1));
        fixed
    }

    /// The page bytes that mesh `id` takes for itself: a level that draws its base's vertices takes
    /// its indices alone.
    fn mesh_bytes(&self, id: u32) -> u64 {
        let Some(slot) = self.mesh(id) else {
            return 0;
        };
        let stride = u64::from(vertex::stride(slot.format));
        let bytes = |part: &MeshPart| {
            let vertices = if part.shares_vertices {
                0
            } else {
                part.vertex_count
            };
            u64::from(vertices) * stride + self.placed_indices(part.index_count as usize) as u64 * 2
        };
        self.parts(slot, false).iter().map(bytes).sum()
    }

    fn triangle_indices(&self, id: u32) -> u64 {
        self.mesh(id).map_or(0, |slot| {
            let parts = self.parts(slot, false).iter();
            parts.map(|part| u64::from(part.index_count)).sum()
        })
    }

    fn parked_at(&self, id: u32) -> Option<usize> {
        self.fit.parked.iter().position(|p| p.meshes.contains(&id))
    }

    fn dropped_of(&self, meshes: &[u32]) -> usize {
        self.parked_at(meshes[0])
            .map_or(0, |at| self.fit.parked[at].dropped)
    }

    /// About the bytes that `chain` gives back when it drops level `dropped`: its vertices shrink
    /// about as its triangles do.
    fn saving(&self, chain: &Chain, dropped: usize) -> u64 {
        let now = self.triangle_indices(chain.meshes[0]).max(1);
        let next = self.triangle_indices(chain.meshes[dropped + 1]).min(now);
        self.mesh_bytes(chain.meshes[0]) / now * (now - next)
    }

    /// Drops one more level of `chain`, and returns the bytes that it gives back once the meshes in
    /// `gone` go, or `None` where it gives back too few or the memory holds no copy.
    fn drop_level(&mut self, chain: &Chain, gone: &mut Vec<u32>, refit: &mut Refit) -> Option<u64> {
        let at = match self.parked_at(chain.meshes[0]) {
            Some(at) => at,
            None => {
                let parked = self.park(chain).ok()?;
                self.fit.parked.push(parked);
                self.fit.parked.len() - 1
            }
        };
        let dropped = self.fit.parked[at].dropped;
        let bytes = |storage: &Self| -> u64 {
            let own = chain.meshes.iter().map(|&id| storage.mesh_bytes(id));
            let lists = chain
                .meshes
                .iter()
                .filter_map(|&id| storage.pieces.list(id));
            own.chain(lists.map(|id| storage.mesh_bytes(id))).sum()
        };
        let before = bytes(self);
        let installed = self.install(at, dropped + 1, gone, refit);
        if installed.is_err() {
            if dropped == 0 {
                self.fit.parked.swap_remove(at);
            }
            return None;
        }
        let freed = before.saturating_sub(bytes(self));
        self.fit.parked[at].freed[dropped] = freed;
        Some(freed)
    }

    /// Copies the whole data of `chain`'s meshes and their pieces.
    fn park(&self, chain: &Chain) -> Result<Parked, MeshError> {
        let shared = self.shares_vertices_with(chain.meshes[1], chain.meshes[0]);
        let mut own = Vec::new();
        let mut lists = Vec::new();
        let mut pieces = Vec::new();
        for (level, &id) in chain.meshes.iter().enumerate() {
            if level == 0 || !shared {
                own.push(self.geometry_of(id)?);
            } else {
                lists.push(self.own_indices(id)?);
            }
            let list = match self.pieces.list(id) {
                Some(list) => Some(self.own_indices(list)?),
                None => None,
            };
            pieces.push(KeptPieces {
                pieces: copied(self.pieces.of(id))?,
                groups: copied(self.pieces.groups(id))?,
                list,
            });
        }
        Ok(Parked {
            meshes: copied(&chain.meshes)?,
            dropped: 0,
            own,
            lists,
            pieces,
            freed: [0; MAX_DROPPED_LEVELS],
        })
    }

    /// Mesh `id`'s triangles in the mesh's own numbering.
    fn own_indices(&self, id: u32) -> Result<Vec<u32>, MeshError> {
        let slot = self.mesh(id).ok_or(MeshError::UnknownMesh)?;
        let sources = self.part_sources(slot);
        let mut indices = Vec::new();
        let mut before = 0;
        for part in self.parts(slot, false) {
            let vertices = part.vertex_count as usize;
            let own = sources.map(|sources| &sources[before..before + vertices]);
            before += vertices;
            reserve(&mut indices, part.index_count as usize)?;
            indices.extend(self.part_corners(part, own).map(|(_, own)| own));
        }
        Ok(indices)
    }

    /// Mesh `id`'s vertices and triangles in its own numbering. A vertex of a split mesh that no
    /// triangle uses, which no part holds, reads as zeros.
    fn geometry_of(&self, id: u32) -> Result<Geometry, MeshError> {
        let indices = self.own_indices(id)?;
        let slot = self.mesh(id).ok_or(MeshError::UnknownMesh)?;
        let stride = vertex::stride(slot.format) as usize;
        let mut vertices = Vec::new();
        reserve(&mut vertices, slot.vertex_count as usize * stride)?;
        let sources = self.part_sources(slot);
        let mut before = 0;
        for part in self.parts(slot, false) {
            let page = &self.pages[part.page as usize].vertices;
            let first = part.first_vertex as usize * stride;
            let count = part.vertex_count as usize;
            match sources {
                None => {
                    for run in page.slices(first..first + count * stride) {
                        vertices.extend_from_slice(run);
                    }
                }
                Some(sources) => {
                    vertices.resize(slot.vertex_count as usize * stride, 0);
                    for (local, &own) in sources[before..before + count].iter().enumerate() {
                        let mut to = own as usize * stride;
                        let from = first + local * stride;
                        for run in page.slices(from..from + stride) {
                            vertices[to..to + run.len()].copy_from_slice(run);
                            to += run.len();
                        }
                    }
                }
            }
            before += count;
        }
        Ok(Geometry {
            format: slot.format,
            vertices,
            indices,
        })
    }

    /// Makes the meshes of the parked entry `at` draw as they do with `dropped` levels dropped. The
    /// data that they drew goes into meshes that `gone` lists, which the caller takes out. A drop
    /// that gives back too little fails, and changes nothing.
    fn install(
        &mut self,
        at: usize,
        dropped: usize,
        gone: &mut Vec<u32>,
        refit: &mut Refit,
    ) -> Result<(), MeshError> {
        let mut parked = self.fit.parked.swap_remove(at);
        let made = if parked.shared() {
            self.install_shared(&parked, dropped, gone, refit)
        } else {
            self.install_apart(&parked, dropped, gone, refit)
        };
        if made.is_ok() {
            refit.meshes.extend_from_slice(&parked.meshes);
            self.give_pieces(&parked, dropped);
            parked.dropped = dropped;
        }
        if parked.dropped > 0 || made.is_err() {
            self.fit.parked.push(parked);
            let last = self.fit.parked.len() - 1;
            self.fit.parked.swap(at, last);
        }
        made
    }

    /// Adds `geometry` in place of mesh `id`, whose bounds and joint spheres it takes, and returns
    /// the id that it holds until [`Self::trade`].
    fn add_for(&mut self, id: u32, geometry: &Geometry) -> Result<u32, MeshError> {
        let old = self.meshes[id as usize];
        let new = self.add(geometry)?;
        let first = self.meshes[new as usize].first_sphere as usize;
        // The joint count sizes each skin's palette, so the spheres stay the whole mesh's.
        self.spheres.truncate(first);
        let spheres = old.first_sphere as usize..(old.first_sphere + old.joints) as usize;
        self.spheres.extend_from_within(spheres);
        let slot = &mut self.meshes[new as usize];
        slot.joints = old.joints;
        slot.center = old.center;
        slot.radius = old.radius;
        Ok(new)
    }

    /// Gives mesh `id` the data of mesh `made`, and `made` that of `id`, to go.
    fn trade(&mut self, id: u32, made: u32, gone: &mut Vec<u32>) {
        if let Some(list) = self.pieces.take_list(id) {
            // The list goes with the data that it draws.
            self.meshes[list as usize].base = Some(made);
            gone.push(list);
        }
        self.pieces.clear(id);
        self.piece_check.forget(id);
        self.meshes.swap(id as usize, made as usize);
        gone.push(made);
    }

    fn install_shared(
        &mut self,
        parked: &Parked,
        dropped: usize,
        gone: &mut Vec<u32>,
        refit: &mut Refit,
    ) -> Result<(), MeshError> {
        let whole = &parked.own[0];
        let base = parked.meshes[0];
        let list = |level: usize| match level {
            0 => &whole.indices,
            _ => &parked.lists[level - 1],
        };
        let levels = parked.meshes.len();
        let mut places: Vec<u32> = Vec::new();
        let packed;
        let geometry = if dropped == 0 {
            whole
        } else {
            let stride = whole.stride();
            let count = whole.vertex_count();
            reserve(&mut places, count)?;
            places.resize(count, 0);
            for level in dropped..levels {
                for &v in list(level) {
                    places[v as usize] = 1;
                }
            }
            // The vertices keep their order, so the coarser levels read them as near together as
            // before.
            let mut kept = 0;
            for place in &mut places {
                let used = *place == 1;
                *place = kept;
                kept += u32::from(used);
            }
            let mut vertices = Vec::new();
            reserve(&mut vertices, kept as usize * stride)?;
            for (v, bytes) in whole.vertices.chunks_exact(stride).enumerate() {
                let next = places.get(v + 1).copied().unwrap_or(kept);
                if next > places[v] {
                    vertices.extend_from_slice(bytes);
                }
            }
            packed = Geometry {
                format: whole.format,
                vertices,
                indices: renumbered(list(dropped), &places)?,
            };
            &packed
        };
        if dropped > 0 {
            let indices: usize = (0..levels)
                .map(|level| list(level.max(dropped)).len())
                .sum();
            let next = geometry.vertices.len() + self.placed_indices(indices) * 2;
            let now: u64 = parked.meshes.iter().map(|&id| self.mesh_bytes(id)).sum();
            // A step back up takes more bytes, and only a step down must give some back.
            if dropped > parked.dropped && next as u64 + MIN_DROP_BYTES > now {
                return Err(MeshError::SharedUnavailable);
            }
        }
        let new = self.add_for(base, geometry)?;
        let mut made = vec![new];
        for level in 1..levels {
            let own = list(level.max(dropped));
            let indices = match dropped {
                0 => copied(own),
                _ => renumbered(own, &places),
            };
            let split = self.meshes[new as usize].part_count > 1;
            let added = indices.and_then(|indices| match split {
                true => self.add_split_level(new, &indices, false),
                false => self.add_level(new, &indices),
            });
            match added {
                Ok(id) => made.push(id),
                Err(error) => {
                    // The levels made so far go with their base.
                    gone.push(new);
                    refit.meshes.extend_from_slice(&made);
                    return Err(error);
                }
            }
        }
        for (&id, &new) in parked.meshes.iter().zip(&made) {
            self.trade(id, new, gone);
        }
        for (level, (&id, &old)) in parked.meshes.iter().zip(&made).enumerate() {
            self.meshes[id as usize].base = (level > 0).then_some(base);
            self.meshes[old as usize].base = (level > 0).then_some(new);
        }
        Ok(())
    }

    fn install_apart(
        &mut self,
        parked: &Parked,
        dropped: usize,
        gone: &mut Vec<u32>,
        refit: &mut Refit,
    ) -> Result<(), MeshError> {
        // The meshes finer than both steps change what they draw.
        let changed = dropped.max(parked.dropped);
        if dropped > parked.dropped {
            let size = |g: &Geometry| g.vertices.len() + self.placed_indices(g.indices.len()) * 2;
            let next = size(&parked.own[dropped]) * changed;
            let now: u64 = parked.meshes[..changed]
                .iter()
                .map(|&id| self.mesh_bytes(id))
                .sum();
            if next as u64 + MIN_DROP_BYTES > now {
                return Err(MeshError::SharedUnavailable);
            }
        }
        let mut made = Vec::new();
        for level in 0..changed {
            match self.add_for(parked.meshes[level], &parked.own[level.max(dropped)]) {
                Ok(id) => made.push(id),
                Err(error) => {
                    gone.extend_from_slice(&made);
                    refit.meshes.extend_from_slice(&made);
                    return Err(error);
                }
            }
        }
        for (&id, &new) in parked.meshes.iter().zip(&made) {
            self.trade(id, new, gone);
        }
        Ok(())
    }

    /// Gives the meshes of `parked` the pieces of the triangles that they draw with `dropped`
    /// levels dropped.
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

    /// Takes the meshes in `gone` out, and frees their ids: no object ever named them.
    fn take_gone(&mut self, gone: &mut Vec<u32>, refit: &mut Refit) {
        if gone.is_empty() {
            return;
        }
        // A base takes its levels with it, and their ids go free too.
        for id in 0..self.count() {
            let base = self.mesh(id).and_then(|slot| slot.base);
            if base.is_some_and(|base| gone.contains(&base)) && !gone.contains(&id) {
                gone.push(id);
            }
        }
        refit.moves.join(self.remove(gone));
        self.release(gone);
        refit.meshes.append(gone);
    }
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
    fn shared(storage: &mut MeshStorage, z: f32) -> Chain {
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
        Chain { meshes }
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

    fn all_drawn(storage: &MeshStorage, chain: &Chain) -> Vec<Vec<[[u32; 3]; 3]>> {
        chain.meshes.iter().map(|&id| drawn(storage, id)).collect()
    }

    /// A pass as the frame loop runs it.
    fn pass(storage: &mut MeshStorage, chains: &[Chain]) -> Option<Refit> {
        storage.wants_fit(0).then(|| storage.fit(0, chains))
    }

    fn limited(storage: &mut MeshStorage, bytes: u64, chains: &[Chain]) -> Option<Refit> {
        storage.set_memory_limit(bytes);
        pass(storage, chains)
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
                assert!(storage.can_drop(&chain));
                let whole = all_drawn(&storage, &chain);
                let kept = [other, last].map(|id| drawn(&storage, id));
                let bytes = storage.page_bytes();
                let mesh = *storage.mesh(chain.meshes[0]).unwrap();

                // Under the limit, and at it, nothing changes.
                assert_eq!(limited(&mut storage, bytes, &chains), None);
                assert_eq!(storage.dropped_levels(), 0);

                // A byte past it, the base and its first level draw the first level.
                let refit = limited(&mut storage, bytes - 1, &chains).unwrap();
                assert!(chain.meshes.iter().all(|id| refit.meshes.contains(id)));
                assert_eq!(storage.dropped_levels(), 1);
                assert!(storage.page_bytes() < bytes);
                let one = all_drawn(&storage, &chain);
                assert_eq!(one[0], whole[1]);
                assert_eq!(one[1..], whole[1..]);
                assert_eq!([other, last].map(|id| drawn(&storage, id)), kept);
                // The objects' bounds stay.
                let now = storage.mesh(chain.meshes[0]).unwrap();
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
        assert_eq!(storage.dropped_of(&chains[0].meshes), 1);
        assert_eq!(storage.dropped_of(&chains[1].meshes), 0);
        // Room for the level, but not below the band, gives nothing back.
        if let Some(refit) = limited(&mut storage, bytes + 1000, &chains) {
            assert_eq!(refit, Refit::default());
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
            Chain {
                meshes: vec![base, levels[0], levels[1]],
            }
        };
        let large = shared(&mut storage, 1.0);
        let chains = [small.clone(), large.clone()];
        let bytes = storage.page_bytes();
        limited(&mut storage, bytes - 1, &chains).unwrap();
        assert_eq!(storage.dropped_of(&large.meshes), 1);
        assert_eq!(storage.dropped_of(&small.meshes), 0);
        let now = storage.page_bytes();
        limited(&mut storage, now - 1, &chains).unwrap();
        assert_eq!(storage.dropped_of(&large.meshes), 1);
        assert_eq!(storage.dropped_of(&small.meshes), 1);
    }

    #[test]
    fn levels_with_vertices_of_their_own_take_the_place_of_finer_ones_too() {
        for packing in PACKINGS {
            let mut storage = MeshStorage::new(packing);
            let g = grid(0.0);
            let meshes: Vec<u32> = [1, 2, 4]
                .map(|step| storage.add(&alone(&g, squares(step))).unwrap())
                .to_vec();
            let chain = Chain { meshes };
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
    fn a_mesh_that_cannot_shrink_keeps_its_data_and_is_named_largest_first() {
        let mut storage = MeshStorage::new(Packing::SharedBuffers);
        let small = storage.add(&alone(&grid(3.0), squares(8))).unwrap();
        let plain = storage.add(&grid(2.0)).unwrap();
        let moved = shared(&mut storage, 1.0);
        let chain = shared(&mut storage, 0.0);
        let zeros = [0u8; 12];
        let position = vertex::POSITION;
        storage
            .update_vertices(moved.meshes[0], position, 3, 0, 1, &zeros)
            .unwrap();
        assert!(!storage.can_drop(&moved));
        let chains = [chain.clone()];
        assert!(storage.can_drop(&chain));
        let named = |storage: &MeshStorage| -> Vec<u32> {
            let fixed = storage.largest_fixed(&chains);
            fixed.iter().map(|&(_, id)| id).collect()
        };
        assert_eq!(named(&storage), [plain, moved.meshes[0], small]);
        limited(&mut storage, 1, &chains).unwrap();
        // The mesh that dropped all that it can is fixed too.
        assert!(named(&storage).contains(&chain.meshes[0]));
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
        assert!(!storage.can_drop(&Chain {
            meshes: meshes.to_vec()
        }));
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
        let chains = [Chain {
            meshes: vec![base, level],
        }];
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
        let refit = storage.settle_before_removal(&chains[0].meshes[..1]);
        assert_eq!(refit, Refit::default(), "the levels go with their base");
        storage.remove(&chains[0].meshes[..1]);
        assert_eq!(storage.fit.parked.len(), 1);
        // One level of the second goes alone: the base draws its own triangles again.
        let level = chains[1].meshes[1];
        let refit = storage.settle_before_removal(&[level]);
        assert!(refit.meshes.contains(&chains[1].meshes[0]));
        storage.remove(&[level]);
        assert_eq!(drawn(&storage, chains[1].meshes[0]), whole[0]);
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
        let [base, first, ..] = chain.meshes[..] else {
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
        assert!(storage.can_drop(&chain));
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
            let slot = storage.mesh(chain.meshes[0]).unwrap();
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
