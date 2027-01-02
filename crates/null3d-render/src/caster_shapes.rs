//! What gives shadow casters their shapes, and the casters whose shapes changed. A far cascade, and
//! a tile of a spot, point or hero shadow, keeps its depth from frame to frame. A pass, a new image
//! or a new value of a material, such as its opacity, changes a caster's shape without a move, so
//! every map that the caster can land in must then draw again, and no other.
//!
//! A kept map learns of a change in two ways. [`ReshapedCasters::found`] holds the objects and the
//! batches whose material changed, and [`changed_rows`] walks the rows of a batch that changed by
//! themselves.

use std::ops::Range;

use null3d_core::bitset::Bitset;
use null3d_core::handle::Handle;
use null3d_core::instances::{BatchTable, InstanceBatch};
use null3d_core::scene::{SceneStorage, flags};
use null3d_core::world::{MATRIX_FLOATS, ROW_VALUE_FLOATS, WorldArrays};

use crate::frame::NO_MESH;
use crate::levels::Levels;
use crate::materials::{MAP_SLOTS, change};

/// What moves the vertices of a material's casters or cuts their holes: textures, and values of the
/// material.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Shape {
    /// The material's id in the table.
    pub material: u32,
    /// The views whose pass targets the textures show, as a mask of view places.
    pub views: u32,
    /// The kinds of the material's own values, as [`change`] names them.
    pub values: u8,
    /// True when the still map of the sun's cascades holds casters of the material ([`crate::still_shadows`]).
    pub still: bool,
    /// The textures by their slot, whoever writes them, and `Handle::NONE` in the places left over.
    pub textures: [Handle; MAP_SLOTS],
}

/// The shapes of a layout's casters, by material. The casters' layout of a frame builder fills it
/// with its draw tables, not in each frame.
#[derive(Debug, Default)]
pub struct CasterShapes {
    shapes: Vec<Shape>,
    /// The materials of `shapes`, and the place of each one's shape, by its id.
    materials: Bitset,
    places: Vec<u32>,
    /// Every view and the slot of every texture of `shapes`.
    views: u32,
    textures: Bitset,
    /// Counts the layouts, so a list made for an older one is known.
    version: u32,
}

impl CasterShapes {
    /// Forgets every caster, before a layout fills the shapes again.
    pub(crate) fn clear(&mut self) {
        self.shapes.clear();
        self.materials.clear_all();
        self.views = 0;
        self.textures.clear_all();
        self.version = self.version.wrapping_add(1);
    }

    /// Adds the shape of a material's casters. A material whose casters draw in more than one way,
    /// as with meshes that have texture coordinates and meshes that have none, takes all that its
    /// ways need.
    pub(crate) fn add(&mut self, shape: Shape) {
        self.views |= shape.views;
        for texture in shape.textures.iter().filter(|texture| !texture.is_none()) {
            self.textures.insert(texture.slot());
        }
        let id = shape.material as usize;
        if !self.materials.get(shape.material) {
            self.materials.insert(shape.material);
            if self.places.len() <= id {
                self.places.resize(id + 1, 0);
            }
            self.places[id] = self.shapes.len() as u32;
            self.shapes.push(shape);
            return;
        }
        let held = &mut self.shapes[self.places[id] as usize];
        held.views |= shape.views;
        held.values |= shape.values;
        held.still |= shape.still;
        for (held, texture) in held.textures.iter_mut().zip(shape.textures) {
            if held.is_none() {
                *held = texture;
            }
        }
    }

    /// The kinds of values that shape the casters of the material with table id `id`, or `None` for
    /// a material that shapes none.
    fn values_of(&self, id: u32) -> Option<u8> {
        let shape = |id: u32| self.shapes[self.places[id as usize] as usize];
        self.materials.get(id).then(|| shape(id).values)
    }

    /// True when the still map holds casters of the material with table id `id`.
    fn keeps(&self, id: u32) -> bool {
        self.materials.get(id) && self.shapes[self.places[id as usize] as usize].still
    }

    /// The views whose pass targets give a caster its shape, as a mask of view places.
    pub(crate) fn views(&self) -> u32 {
        self.views
    }
}

/// The casters whose shapes changed: noted by material in one frame, and found among the scene's
/// casters in the next, whose shadow maps draw them again.
#[derive(Debug, Default)]
pub(crate) struct ReshapedCasters {
    /// The materials whose casters changed since the last [`Self::find`].
    changed: Bitset,
    /// The casters with a material of the last layout's shapes, and the layout's version while the
    /// lists match it.
    casting: Casting,
    listed: Option<u32>,
    found: Reshaped,
}

/// The scene slots and the batches that cast with some materials, each with that material's id.
#[derive(Debug, Default)]
struct Casting {
    slots: Vec<(u32, u32)>,
    batches: Vec<(Handle, u32)>,
}

/// The casters whose shapes changed before this frame. They may be hidden, share no layer with a
/// light or stand out of its reach, so each shadow map asks for itself.
#[derive(Debug, Default)]
pub struct Reshaped {
    /// The scene slots of objects.
    pub slots: Vec<u32>,
    pub batches: Vec<Handle>,
    /// Those of the slots and of the batches whose casters the still map may hold.
    pub still_slots: Vec<u32>,
    pub still_batches: Vec<Handle>,
}

impl Reshaped {
    fn clear(&mut self) {
        self.slots.clear();
        self.batches.clear();
        self.still_slots.clear();
        self.still_batches.clear();
    }
}

impl ReshapedCasters {
    /// Notes that a call changed the values `what` ([`change`]) of the material with table id `id`,
    /// which counts where one of them gives the material's casters their shape in `shapes`. In a
    /// frame that changes the structure, `shapes` may not know a material that gets its first
    /// displacement map, so its displacement counts there too.
    pub(crate) fn note_values(
        &mut self,
        shapes: &CasterShapes,
        id: u32,
        what: u8,
        structure_changed: bool,
    ) {
        let unknown = if structure_changed { change::HEIGHT } else { 0 };
        if what & shapes.values_of(id).unwrap_or(unknown) != 0 {
            self.changed.insert(id);
        }
    }

    /// Notes the materials of `shapes` that take their shape from a target of a view in `written`,
    /// a mask of view places.
    pub(crate) fn note_written(&mut self, shapes: &CasterShapes, written: u32) {
        if written & shapes.views != 0 {
            for shape in shapes.shapes.iter().filter(|s| s.views & written != 0) {
                self.changed.insert(shape.material);
            }
        }
    }

    /// Notes the materials of `shapes` that take their shape from a texture of `texels`, a set of
    /// texture slots.
    pub(crate) fn note_texels(&mut self, shapes: &CasterShapes, texels: &Bitset) {
        if texels.intersects(&shapes.textures) {
            for shape in &shapes.shapes {
                let mut textures = shape.textures.iter().filter(|texture| !texture.is_none());
                if textures.any(|texture| texels.get(texture.slot())) {
                    self.changed.insert(shape.material);
                }
            }
        }
    }

    /// Finds the casters of the materials noted since the last call, whether a caster draws with one
    /// at its own mesh or at one of the mesh's `levels`. `shapes` are those of the last layout. A
    /// frame that changes the structure may bring casters that only the layout which it builds
    /// later will know, so it looks through the whole scene. Every other frame reads a list that is
    /// made once for each layout, and only when a caster of it changes.
    pub(crate) fn find(
        &mut self,
        shapes: &CasterShapes,
        scene: &SceneStorage,
        batches: &BatchTable,
        levels: &Levels,
        structure_changed: bool,
    ) {
        self.found.clear();
        if structure_changed {
            self.listed = None;
        }
        if !self.changed.any() {
            return;
        }
        if structure_changed || self.changed.intersects(&shapes.materials) {
            if self.listed != Some(shapes.version) {
                let wanted = if structure_changed {
                    &self.changed
                } else {
                    self.listed = Some(shapes.version);
                    &shapes.materials
                };
                self.casting.list(scene, batches, levels, wanted);
            }
            let changed = &self.changed;
            for &(slot, id) in self.casting.slots.iter().filter(|(_, id)| changed.get(*id)) {
                self.found.slots.push(slot);
                if shapes.keeps(id) {
                    self.found.still_slots.push(slot);
                }
            }
            for &(batch, id) in self
                .casting
                .batches
                .iter()
                .filter(|(_, id)| changed.get(*id))
            {
                self.found.batches.push(batch);
                if shapes.keeps(id) {
                    self.found.still_batches.push(batch);
                }
            }
        }
        self.changed.clear_all();
    }

    /// The casters that the last [`Self::find`] found.
    pub(crate) fn found(&self) -> &Reshaped {
        &self.found
    }
}

impl Casting {
    /// Lists the objects and the batches of the scene that cast shadows with a material of
    /// `wanted`, at any of their meshes' `levels`.
    fn list(
        &mut self,
        scene: &SceneStorage,
        batches: &BatchTable,
        levels: &Levels,
        wanted: &Bitset,
    ) {
        let id_of = |material: u32| material.checked_sub(1).filter(|&id| wanted.get(id));
        let ids_of = |mesh: u32, material: u32| {
            let named = levels.of(mesh).into_iter().flat_map(|set| set.materials());
            std::iter::once(material).chain(named).filter_map(id_of)
        };
        let (slot_flags, meshes) = (scene.flags(), scene.meshes());
        self.slots.clear();
        let high = scene.slots().high_water() as usize;
        for (slot, &material) in scene.materials().iter().enumerate().take(high) {
            if slot_flags[slot] & flags::CAST_SHADOWS != 0
                && meshes[slot] != NO_MESH
                && !scene.in_overlay(slot)
            {
                let ids = ids_of(meshes[slot], material);
                self.slots.extend(ids.map(|id| (slot as u32, id)));
            }
        }
        self.batches.clear();
        for (handle, batch) in batches.iter() {
            if batch.shadows() & flags::CAST_SHADOWS != 0 && !batches.in_overlay(batch) {
                let ids = ids_of(batch.mesh(), batch.material());
                self.batches.extend(ids.map(|id| (handle, id)));
            }
        }
    }
}

/// The rows that [`changed_rows`] compares at once, before it looks at each.
const ROW_BLOCK: usize = 64;

/// Calls `found` with each active row of `batch` whose caster the batch's last update changed, in
/// the frame of parity `parity`: a row that moved, also by whole cells, turned or scaled, and with
/// `by_values` one whose color or own values changed, which a custom material's caster may read. It
/// stops once `found` returns false.
///
/// It compares the rows that the update wrote with the frame before's, a block at a time, so the
/// rows of a dynamic batch that stand still cost little. A static batch at rest writes none.
pub(crate) fn changed_rows(
    batch: &InstanceBatch,
    parity: usize,
    by_values: bool,
    mut found: impl FnMut(usize) -> bool,
) {
    let worlds = [batch.world(parity), batch.world(parity ^ 1)];
    let active = batch.frame_active_count(parity) as usize;
    for range in batch.changed_ranges() {
        let mut start = range.start as usize;
        let end = (start + range.count as usize).min(active);
        while start < end {
            let block = start..end.min(start + ROW_BLOCK);
            start = block.end;
            let changed = |rows: Range<usize>| {
                changed_cells(batch, rows.clone()) || rows_differ(worlds, rows, by_values)
            };
            if !changed(block.clone()) {
                continue;
            }
            for row in block {
                if changed(row..row + 1) && !found(row) {
                    return;
                }
            }
        }
    }
}

/// True when the last update of `batch` moved some row of `rows` into another cell. A row that moved
/// by whole cells has the same sphere and matrix as before, relative to its cell.
pub(crate) fn changed_cells(batch: &InstanceBatch, rows: Range<usize>) -> bool {
    let changes = batch.cell_changes();
    let first = rows.start.max(changes.start as usize);
    let end = rows.end.min((changes.start + changes.count) as usize);
    (first..end).any(|row| batch.changed_cell(row as u32))
}

/// True when some row of `rows` casts another shape or stands elsewhere in its cell in one of
/// `worlds` than in the other. The spheres come first, as a row that moves differs there.
fn rows_differ(worlds: [&WorldArrays; 2], rows: Range<usize>, by_values: bool) -> bool {
    spheres_differ(worlds, rows.clone())
        || differ(worlds.map(WorldArrays::matrices), &rows, MATRIX_FLOATS)
        || (by_values && differ(worlds.map(WorldArrays::row_values), &rows, ROW_VALUE_FLOATS))
}

/// True when the bounding sphere of some row of `rows` differs between `worlds`.
pub(crate) fn spheres_differ(worlds: [&WorldArrays; 2], rows: Range<usize>) -> bool {
    [
        WorldArrays::xs,
        WorldArrays::ys,
        WorldArrays::zs,
        WorldArrays::radii,
    ]
    .iter()
    .any(|of| differ(worlds.map(of), &rows, 1))
}

/// True when some float of `rows`, each of `floats` floats, differs between `arrays`.
fn differ(arrays: [&[f32]; 2], rows: &Range<usize>, floats: usize) -> bool {
    let [now, before] = arrays.map(|array| &array[rows.start * floats..rows.end * floats]);
    let pairs = now.iter().zip(before);
    // One fold over the bits with no early end, which the compiler turns into wide steps.
    pairs.fold(0, |all, (a, b)| all | (a.to_bits() ^ b.to_bits())) != 0
}

#[cfg(test)]
mod tests {
    use null3d_core::scene::Command;

    use super::*;

    fn shape(id: u32, views: u32, texture: u32) -> Shape {
        let mut textures = [Handle::NONE; MAP_SLOTS];
        textures[1] = Handle::new(texture, 1);
        Shape {
            material: id,
            views,
            values: 0,
            still: false,
            textures,
        }
    }

    /// A scene of casters with the materials of ids 0 to 2, and the casters' slots.
    fn casters() -> (SceneStorage, [u32; 3]) {
        let mut scene = SceneStorage::with_capacity(16);
        let slots = [1, 2, 3].map(|material| {
            let object = scene.reserve().unwrap();
            let shown = flags::VISIBLE | flags::CAST_SHADOWS;
            let commands = [
                Command::create(object, Handle::NONE, 1, shown),
                Command::set_material(object, material),
            ];
            scene.apply_commands(&commands, 1).unwrap();
            object.slot()
        });
        (scene, slots)
    }

    #[test]
    fn a_texture_or_a_view_reshapes_the_casters_that_read_it_alone() {
        let (scene, slots) = casters();
        let (batches, levels) = (BatchTable::with_capacity(1), Levels::default());
        let mut shapes = CasterShapes::default();
        shapes.add(shape(0, 1 << 4, 7));
        shapes.add(shape(1, 1 << 5, 9));
        let mut reshaped = ReshapedCasters::default();
        let mut texels = Bitset::default();
        texels.insert(9);
        reshaped.note_texels(&shapes, &texels);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert_eq!(reshaped.found().slots, [slots[1]]);
        reshaped.note_written(&shapes, 1 << 4);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert_eq!(reshaped.found().slots, [slots[0]]);
        // The empty places of a shape read no texture, not the one in the first slot.
        texels.clear_all();
        texels.insert(0);
        texels.insert(7);
        reshaped.note_texels(&shapes, &texels);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert_eq!(reshaped.found().slots, [slots[0]]);
    }

    #[test]
    fn a_new_layout_replaces_the_shapes_and_the_list_of_their_casters() {
        let (scene, slots) = casters();
        let (batches, levels) = (BatchTable::with_capacity(1), Levels::default());
        let mut shapes = CasterShapes::default();
        shapes.add(shape(0, 1 << 4, 7));
        let mut reshaped = ReshapedCasters::default();
        reshaped.changed.insert(0);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert_eq!(reshaped.found().slots, [slots[0]]);
        shapes.clear();
        assert!(shapes.values_of(0).is_none() && shapes.views() == 0);
        shapes.add(shape(2, 1 << 4, 7));
        reshaped.note_written(&shapes, 1 << 4);
        reshaped.changed.insert(0);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert_eq!(reshaped.found().slots, [slots[2]], "the new layout's alone");
    }

    #[test]
    fn a_change_names_the_casters_that_the_still_map_holds() {
        let (scene, slots) = casters();
        let (batches, levels) = (BatchTable::with_capacity(1), Levels::default());
        let mut shapes = CasterShapes::default();
        shapes.add(shape(0, 1 << 4, 7));
        // One mesh of the second material moves, and another stands still.
        for still in [true, false] {
            shapes.add(Shape {
                still,
                ..shape(1, 1 << 4, 7)
            });
        }
        let mut reshaped = ReshapedCasters::default();
        reshaped.note_written(&shapes, 1 << 4);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert_eq!(reshaped.found().slots, slots[..2]);
        assert_eq!(reshaped.found().still_slots, [slots[1]]);
        reshaped.find(&shapes, &scene, &batches, &levels, false);
        assert!(reshaped.found().still_slots.is_empty(), "once");
    }

    #[test]
    fn a_value_reshapes_the_casters_that_take_their_shape_from_its_kind() {
        let (scene, slots) = casters();
        let (batches, levels) = (BatchTable::with_capacity(1), Levels::default());
        let mut shapes = CasterShapes::default();
        let mask = Shape {
            values: change::OPACITY,
            ..shape(1, 0, 7)
        };
        shapes.add(mask);
        // The same material on a mesh with texture coordinates: both ways count.
        shapes.add(Shape {
            values: change::UV,
            ..mask
        });
        let mut reshaped = ReshapedCasters::default();
        let mut find = |id, what, structure| {
            reshaped.note_values(&shapes, id, what, structure);
            reshaped.find(&shapes, &scene, &batches, &levels, structure);
            reshaped.found().slots.clone()
        };
        for structure in [false, true] {
            assert_eq!(find(1, change::OPACITY, structure), [slots[1]]);
            assert_eq!(find(1, change::UV | change::ROW, structure), [slots[1]]);
            assert!(find(1, change::ROW | change::OWN, structure).is_empty());
            assert!(find(1, change::HEIGHT, structure).is_empty());
            assert!(find(0, change::OPACITY, structure).is_empty());
        }
        assert!(find(0, change::HEIGHT, false).is_empty());
        assert_eq!(find(0, change::HEIGHT, true), [slots[0]], "its first map");
    }
}
