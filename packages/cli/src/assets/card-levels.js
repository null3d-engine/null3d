// The tool's group-card levels of leaf cards. The step itself is the engine's
// (`@null3d/engine/levels-card-groups`): this file finds the card lists whose material it can
// paint, reads their streams and textures, and writes each level as a primitive of its own, with
// a copy of the material that reads the generated textures.
import { CardGroupRefusal, cardGroupLevels } from '@null3d/engine/levels-card-groups';
import { encodePng } from '../png.js';
import { decodeImage } from './images.js';
import { decodedValues, slotCoordinates } from './mesh-reader.js';
import { markPainted, slotKind } from './textures.js';

/** @import { Accessor, Buffer, Document, Material, Primitive, Property, Texture, TextureInfo } from '@gltf-transform/core' */
/** @import { CardGroups, CardLevel, CardList, CardMap, GroupLevel } from '@null3d/engine/levels-card-groups' */
/** @import { PlanningList } from './levels.js' */

/** The images whose texels the step reads. */
const PAINTED_TYPES = new Set(['image/png', 'image/jpeg']);

/** glTF's wrap modes: clamp to the edge, which the generated textures take, and repeat. */
const CLAMP = 33071;
const REPEAT = 10497;

/** The seed of every random choice of the step, so that the same file gives the same bytes. */
const SEED = 1;

/** glTF's mode of separate triangles. */
const TRIANGLES = 4;

/**
 * A card list of a mesh, and its levels: the cards for each group card and the surface error of
 * each, from the finest level down.
 *
 * @typedef {object} CardEntry
 * @property {Primitive} prim
 * @property {PlanningList} list The list as the planner welds it, with its cards.
 * @property {CardLevel[]} levels
 */

/**
 * A material slot that reads a texture with the first texture coordinates.
 *
 * @typedef {object} CardSlot
 * @property {Property} owner The material, or the material's extension that holds the slot.
 * @property {string} slot
 * @property {Record<string, unknown>} attributes The slot's link to its texture, as the copy takes it.
 * @property {number} map The slot's map, by its place in the material's maps.
 */

/**
 * A card list's material, as the step paints it: its maps, with the base color first, the slots
 * that read them, and the coverage from which a texel counts as covered.
 *
 * @typedef {object} CardMaterial
 * @property {Material} material
 * @property {CardSlot[]} slots
 * @property {CardMap[]} maps
 * @property {number} cutoff
 */

/**
 * The texture slots of a material and of its extensions, with each slot's texture and its
 * texture info.
 *
 * @param {Document} doc
 * @param {Material} material
 */
function textureSlots(doc, material) {
	const graph = doc.getGraph();
	/** @type {{ owner: Property, slot: string, texture: Texture, info: TextureInfo | null, attributes: Record<string, unknown> }[]} */
	const slots = [];
	for (const owner of /** @type {Property[]} */ ([material, ...material.listExtensions()]))
		for (const edge of graph.listChildEdges(owner)) {
			const texture = /** @type {Property} */ (edge.getChild());
			if (texture.propertyType !== 'Texture') continue;
			const slot = edge.getName();
			slots.push({
				owner,
				slot,
				texture: /** @type {Texture} */ (texture),
				info: /** @type {any} */ (owner).getRef(`${slot}Info`) ?? null,
				attributes: edge.getAttributes(),
			});
		}
	return slots;
}

/**
 * The material of a card list as the step paints it, or why the list keeps the planner's thinning.
 * The material cuts out, and reads a PNG or JPEG base color texture with the first texture
 * coordinates; every other texture that reads those coordinates is a PNG or JPEG too, and no slot
 * that reads them moves them with a texture transform.
 *
 * @param {Document} doc
 * @param {Primitive} prim
 * @param {Map<Texture, { width: number, height: number, data: Uint8Array }>} decoded The decoded
 *   textures, which the call adds to.
 * @returns {CardMaterial | string}
 */
function cardMaterial(doc, prim, decoded) {
	const material = prim.getMaterial();
	if (material?.getAlphaMode() !== 'MASK') return 'its material does not cut out';
	const base = material.getBaseColorTexture();
	if (!base) return 'its material has no base color texture';
	if (!prim.getAttribute('TEXCOORD_0')) return 'it has no texture coordinates';
	if (prim.listTargets().length > 0) return 'it has morph targets';
	const alpha = material.getBaseColorFactor()[3] ?? 1;
	if (!(alpha > 0)) return 'its base color factor is fully clear';
	const all = textureSlots(doc, material).filter(
		({ info }) => info !== null && slotCoordinates(info).set === 0,
	);
	const color = all.find(({ owner, slot }) => owner === material && slot === 'baseColorTexture');
	if (!color) return 'its base color texture reads other texture coordinates';
	if (all.some(({ info }) => info?.getExtension('KHR_texture_transform')))
		return 'a texture that reads its texture coordinates has a texture transform';
	if (all.some(({ texture }) => !PAINTED_TYPES.has(texture.getMimeType())))
		return 'the tool paints only PNG and JPEG textures';
	/** @type {CardMaterial} */
	const out = { material, slots: [], maps: [], cutoff: material.getAlphaCutoff() / alpha };
	// Slots that read one texture alike share its map.
	/** @type {Map<Texture, number>} */
	const ids = new Map();
	/** @type {Map<string, number>} */
	const keys = new Map();
	for (const { owner, slot, texture, info, attributes } of [
		color,
		...all.filter((s) => s !== color),
	]) {
		const kind = slotKind(slot);
		const wrapS = info?.getWrapS() ?? REPEAT;
		const wrapT = info?.getWrapT() ?? REPEAT;
		if (!ids.has(texture)) ids.set(texture, ids.size);
		const key = `${ids.get(texture)} ${kind} ${wrapS} ${wrapT}`;
		let map = keys.get(key);
		if (map === undefined) {
			let pixels = decoded.get(texture);
			if (!pixels) {
				pixels = decodeImage(/** @type {Uint8Array} */ (texture.getImage()), texture.getMimeType());
				decoded.set(texture, pixels);
			}
			map = out.maps.length;
			out.maps.push({ ...pixels, kind, wrapS, wrapT });
			keys.set(key, map);
		}
		out.slots.push({ owner, slot, attributes, map });
	}
	return out;
}

/**
 * A card list's streams as the step reads them.
 *
 * @param {CardEntry} entry
 * @returns {CardList}
 */
function cardList({ prim, list }) {
	/** @param {string} semantic */
	const values = (semantic) => {
		const accessor = prim.getAttribute(semantic);
		return accessor ? decodedValues(accessor) : null;
	};
	const color = prim.getAttribute('COLOR_0');
	const tangent = prim.getAttribute('TANGENT');
	return {
		positions: list.positions,
		normals: values('NORMAL'),
		uvs: /** @type {Float32Array} */ (values('TEXCOORD_0')),
		color: color ? { values: decodedValues(color), size: color.getElementSize() } : null,
		tangents: tangent?.getElementSize() === 4 ? decodedValues(tangent) : null,
		cards: list.cards ?? [],
	};
}

/**
 * A copy of a vertex stream with new values, in the stream's own component type and form, so that
 * a level keeps the base mesh's vertex formats. A normalized integer takes each value times its
 * type's largest, and every integer takes the nearest step within its type's range.
 *
 * @param {Document} doc
 * @param {Accessor} base
 * @param {Float32Array} values Values as the stream decodes them.
 * @param {Buffer} buffer
 */
export function streamAccessor(doc, base, values, buffer) {
	const Type =
		/** @type {Float32ArrayConstructor | Uint16ArrayConstructor | Int16ArrayConstructor | Uint8ArrayConstructor | Int8ArrayConstructor | Uint32ArrayConstructor} */ (
			/** @type {ArrayLike<number>} */ (base.getArray()).constructor
		);
	const out = new Type(values.length);
	if (Type === Float32Array) out.set(values);
	else {
		const normalized = base.getNormalized();
		const unsigned = Type === Uint8Array || Type === Uint16Array || Type === Uint32Array;
		const bits = 8 * Type.BYTES_PER_ELEMENT;
		const max = unsigned ? 2 ** bits - 1 : 2 ** (bits - 1) - 1;
		const min = unsigned ? 0 : normalized ? -max : -max - 1;
		const scale = normalized ? max : 1;
		for (let i = 0; i < values.length; i++)
			out[i] = Math.min(max, Math.max(min, Math.round(/** @type {number} */ (values[i]) * scale)));
	}
	return doc
		.createAccessor(base.getName())
		.setType(base.getType())
		.setNormalized(base.getNormalized())
		.setArray(out)
		.setBuffer(buffer);
}

/**
 * A copy of a vertex stream that holds the values of some of its vertices, as stored.
 *
 * @param {Document} doc
 * @param {Accessor} base
 * @param {Uint32Array} sources The base vertex of each new vertex.
 * @param {Buffer} buffer
 */
function pickedAccessor(doc, base, sources, buffer) {
	const source = /** @type {Float32Array} */ (base.getArray());
	const size = base.getElementSize();
	const Type = /** @type {Float32ArrayConstructor} */ (source.constructor);
	const out = new Type(sources.length * size);
	sources.forEach((from, v) => {
		out.set(source.subarray(from * size, from * size + size), v * size);
	});
	return doc
		.createAccessor(base.getName())
		.setType(base.getType())
		.setNormalized(base.getNormalized())
		.setArray(out)
		.setBuffer(buffer);
}

/**
 * The copy of a card list's material that its group levels draw with: each slot that reads the
 * first texture coordinates reads the generated texture of its map instead, clamped at its edges.
 *
 * @param {CardMaterial} setup
 * @param {Texture[]} textures The generated texture of each map.
 */
function groupMaterial(setup, textures) {
	const { material, slots } = setup;
	const copy = material.clone().setName(`${material.getName() || 'material'} cards`);
	// A clone shares its source's extensions, so an extension that holds a painted slot is copied too.
	/** @type {Map<Property, Property>} */
	const owners = new Map([[material, copy]]);
	for (const { owner } of slots)
		if (owner !== material && !owners.has(owner)) {
			const extension = /** @type {any} */ (owner);
			const own = extension.clone();
			copy.setExtension(extension.extensionName, own);
			owners.set(owner, own);
		}
	for (const { owner, slot, attributes, map } of slots) {
		const target = /** @type {any} */ (owners.get(owner));
		target.setRef(slot, textures[map], attributes);
		/** @type {TextureInfo | null} */
		const info = target.getRef(`${slot}Info`);
		info?.setWrapS(CLAMP).setWrapT(CLAMP);
	}
	return copy;
}

/**
 * Builds the group-card levels of card lists, as `@null3d/engine/levels-card-groups` gives them:
 * the lists whose material it can paint get a primitive for each level, with streams of their own
 * in the base list's formats and a copy of the material that reads generated textures; every other
 * list, and every list whose cards the step refuses, such as cards that repeat their texture or
 * whose group cards miss the full cards' cover, gets the reason that it keeps the planner's
 * thinning. Lists that share a material share its copy and its textures, which hold the cells of
 * every level of every list.
 *
 * @param {Document} doc
 * @param {CardEntry[]} entries
 * @returns {Map<CardEntry, Primitive[] | string>} Each list's primitive for each level, or the
 *   reason that it has none.
 */
export function groupCardLists(doc, entries) {
	/** @type {Map<CardEntry, Primitive[] | string>} */
	const out = new Map();
	/** @type {Map<Texture, { width: number, height: number, data: Uint8Array }>} */
	const decoded = new Map();
	/** @type {{ setup: CardMaterial, entries: CardEntry[], levels: CardLevel[] }[]} */
	const groups = [];
	/** @param {CardLevel[]} a @param {CardLevel[]} b */
	const prefix = (a, b) => a.every(({ every }, k) => b[k]?.every === every);
	for (const entry of entries) {
		const setup = cardMaterial(doc, entry.prim, decoded);
		if (typeof setup === 'string') {
			out.set(entry, setup);
			continue;
		}
		// Lists of one material share textures when one's levels lead the other's. Each shared level
		// takes the least error of its lists, so its cells are large enough for each.
		const group = groups.find(
			(g) =>
				g.setup.material === setup.material &&
				(prefix(g.levels, entry.levels) || prefix(entry.levels, g.levels)),
		);
		if (!group)
			groups.push({ setup, entries: [entry], levels: entry.levels.map((l) => ({ ...l })) });
		else {
			group.entries.push(entry);
			entry.levels.forEach(({ every, error }, k) => {
				const level = group.levels[k];
				if (!level) group.levels.push({ every, error });
				else level.error = Math.min(level.error, error);
			});
		}
	}
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	for (const { setup, entries: lists, levels } of groups) {
		/** @type {CardGroups} */
		let result;
		try {
			result = cardGroupLevels(lists.map(cardList), setup.maps, levels, {
				cutoff: setup.cutoff,
				seed: SEED,
			});
		} catch (error) {
			if (!(error instanceof CardGroupRefusal)) throw error;
			for (const entry of lists) out.set(entry, error.reason);
			continue;
		}
		const name = setup.material.getName() || 'material';
		const textures = result.maps.map((image, m) => {
			const slot = setup.slots.find((s) => s.map === m)?.slot ?? 'texture';
			const texture = doc
				.createTexture(`${name} cards ${slot}`)
				.setImage(encodePng(image))
				.setMimeType('image/png');
			// The step's first map is the base color, whose alpha the cutoff reads.
			markPainted(texture, m === 0 ? setup.cutoff : undefined);
			return texture;
		});
		const material = groupMaterial(setup, textures);
		lists.forEach((entry, i) => {
			const levels = /** @type {GroupLevel[]} */ (result.levels[i]);
			out.set(
				entry,
				entry.levels.map((_, k) =>
					groupPrimitive(doc, entry.prim, material, /** @type {GroupLevel} */ (levels[k]), buffer),
				),
			);
		});
	}
	return out;
}

/**
 * A group level as a primitive: the streams that the step sets take its values, and every other
 * stream the value of each vertex's nearest card vertex.
 *
 * @param {Document} doc
 * @param {Primitive} prim The card list.
 * @param {Material} material
 * @param {GroupLevel} level
 * @param {Buffer} buffer
 */
function groupPrimitive(doc, prim, material, level, buffer) {
	/** @type {Record<string, Float32Array | null>} */
	const set = {
		POSITION: level.positions,
		NORMAL: level.normals,
		TANGENT: level.tangents,
		TEXCOORD_0: level.uvs,
		COLOR_0: level.colors,
	};
	const vertices = level.positions.length / 3;
	const copy = doc
		.createPrimitive()
		.setMode(TRIANGLES)
		.setMaterial(material)
		.setIndices(
			doc
				.createAccessor()
				.setType('SCALAR')
				.setArray(
					vertices <= 0xffff ? Uint16Array.from(level.indices) : Uint32Array.from(level.indices),
				)
				.setBuffer(buffer),
		);
	for (const semantic of prim.listSemantics()) {
		const base = /** @type {Accessor} */ (prim.getAttribute(semantic));
		const values = set[semantic];
		copy.setAttribute(
			semantic,
			values
				? streamAccessor(doc, base, values, buffer)
				: pickedAccessor(doc, base, level.sources, buffer),
		);
	}
	return copy;
}
