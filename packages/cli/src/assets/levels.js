// The tool's levels of detail. The planner itself is the engine's (`@null3d/engine/levels-planner`),
// which the engine also runs on meshes made in code: this file reads a glTF file's meshes into its
// plain arrays, poses a skinned mesh at rest, and writes the planned levels into the file, as
// MSFT_lod gives them or as separate downloads. A crown of leaf cards takes the engine's card plan
// (`@null3d/engine/cards-planner`) in place of simplification: each vertex gets a card record, and
// each level keeps a leading share of the cards in rank order.
import { CARD_PIXELS, cardLevelValue, planCards } from '@null3d/engine/cards-planner';
import {
	LOD_FLOOR_TRIANGLES,
	LOD_MAX_LEVELS,
	LOD_MIN_TRIANGLES,
	longestSide,
	planMeshLevels,
	simplifyTries as planTries,
	simplifierFlags,
	simplifyStep,
	weldList,
} from '@null3d/engine/levels-planner';
import { MeshoptSimplifier } from 'meshoptimizer';
import {
	cacheOrder,
	reorderVertices,
	setIndices,
	triangleIndices,
	triangleLists,
} from './geometry.js';
import { lodOf, MSFT_LOD, MSFTLod } from './lod-extension.js';
import { decodedValues, multiplyMatrices } from './mesh-reader.js';
import { CARD_ATTRIBUTE } from './shaders.js';

/** @import { Accessor, Buffer, Document, Mesh, Node, Primitive, Skin } from '@gltf-transform/core' */
/** @import { CardPlan } from '@null3d/engine/cards-planner' */
/** @import { Meshopt, PlannedLevel, PlanningList as ListPlan, SimplifierFlag } from '@null3d/engine/levels-planner' */
/** @import { ClusterPlan } from './clusters.js' */

export { LOD_FLOOR_TRIANGLES, LOD_MAX_LEVELS, LOD_MIN_TRIANGLES };

/**
 * The screen height in pixels that the stored screen coverage assumes, for readers of MSFT_lod
 * that pick levels by coverage. The engine reads each level's error instead.
 */
export const LOD_SCREEN_PIXELS = 1080;

/**
 * The largest error of a simplified base mesh by default, as a share of the mesh's longest side:
 * gltfpack's default.
 */
export const SIMPLIFY_MAX_ERROR = 0.01;

/** The planner's calls of meshoptimizer, from its npm package, which the tool awaits first. */
const MESHOPT = /** @type {Meshopt} */ ({
	simplifyWithAttributes: MeshoptSimplifier.simplifyWithAttributes,
	cacheOrder,
});

/**
 * Simplifies a triangle list toward a share of its triangles in each of the simplifier's four
 * ways, as the shared planner's `simplifyTries` does, with the npm package's simplifier: the whole
 * levels and the patches of a cluster tree both choose this way.
 *
 * @param {PlanningList} list
 * @param {Uint32Array} indices The triangles to simplify, a subset of the list's welded ones.
 * @param {number} share
 * @param {number} limit The largest error, in planning units.
 * @param {SimplifierFlag[]} flags
 * @param {[Uint8Array | null, Uint8Array | null]} [locks]
 */
export const simplifyTries = (list, indices, share, limit, flags, locks) =>
	planTries(MESHOPT, list, indices, share, limit, flags, locks);

/**
 * The positions of a skinned triangle list in its skeleton's rest pose: each vertex moved by its
 * joints as the file places them, through their inverse bind matrices. A vertex with no weight
 * keeps its place.
 *
 * @param {Primitive} prim
 * @param {Float32Array} positions
 * @param {Skin} skin
 */
function restPose(prim, positions, skin) {
	const bind = skin.getInverseBindMatrices();
	const matrices = skin
		.listJoints()
		.map((joint, j) =>
			multiplyMatrices(
				joint.getWorldMatrix(),
				bind ? bind.getElement(j, []) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
			),
		);
	const sets = [];
	for (let k = 0; prim.getAttribute(`JOINTS_${k}`) && prim.getAttribute(`WEIGHTS_${k}`); k++)
		sets.push({
			joints: /** @type {ArrayLike<number>} */ (
				/** @type {Accessor} */ (prim.getAttribute(`JOINTS_${k}`)).getArray()
			),
			weights: decodedValues(/** @type {Accessor} */ (prim.getAttribute(`WEIGHTS_${k}`))),
		});
	const out = new Float32Array(positions.length);
	for (let v = 0; v < positions.length / 3; v++) {
		const x = /** @type {number} */ (positions[v * 3]);
		const y = /** @type {number} */ (positions[v * 3 + 1]);
		const z = /** @type {number} */ (positions[v * 3 + 2]);
		let px = 0;
		let py = 0;
		let pz = 0;
		let total = 0;
		for (const { joints, weights } of sets)
			for (let i = v * 4; i < v * 4 + 4; i++) {
				const w = /** @type {number} */ (weights[i]);
				const m = matrices[/** @type {number} */ (joints[i])];
				if (w === 0 || !m) continue;
				const at = (/** @type {number} */ k) => /** @type {number} */ (m[k]);
				px += w * (at(0) * x + at(4) * y + at(8) * z + at(12));
				py += w * (at(1) * x + at(5) * y + at(9) * z + at(13));
				pz += w * (at(2) * x + at(6) * y + at(10) * z + at(14));
				total += w;
			}
		out.set(total > 0 ? [px / total, py / total, pz / total] : [x, y, z], v * 3);
	}
	return out;
}

/**
 * A triangle list as the simplifier plans it, with the primitive it came from.
 *
 * @typedef {ListPlan & { prim: Primitive }} PlanningList
 */

/**
 * Welds a primitive's vertices for planning, as the shared planner's `weldList` does: vertices
 * merge when they share their place, texture coordinates, color and tangent handedness, and their
 * normals lie within 20 degrees.
 *
 * @param {Primitive} prim
 * @param {Float32Array} positions
 * @param {boolean} posed
 * @param {number} [side] The mesh's longest side, which a texture coordinate's unit weighs; 0
 *   leaves the texture coordinates out of the error, for a caller that reads only the triangles.
 * @returns {PlanningList}
 */
export function weld(prim, positions, posed = false, side = 0) {
	const stream = (/** @type {string} */ semantic) => {
		const accessor = prim.getAttribute(semantic);
		return accessor ? { values: decodedValues(accessor), size: accessor.getElementSize() } : null;
	};
	const list = weldList(
		{
			positions,
			normal: stream('NORMAL'),
			color: stream('COLOR_0'),
			tangent: stream('TANGENT'),
			texcoords: prim
				.listSemantics()
				.filter((s) => s.startsWith('TEXCOORD_'))
				.map((s) => /** @type {{ values: Float32Array, size: number }} */ (stream(s))),
			indices: triangleIndices(prim, positions.length / 3),
		},
		posed,
		side,
	);
	return { ...list, prim };
}

/**
 * The skin of the first node that draws a mesh with one, or null.
 *
 * @param {Mesh} mesh
 */
const skinOf = (mesh) =>
	/** @type {Node[]} */ (mesh.listParents().filter((p) => p.propertyType === 'Node'))
		.map((node) => node.getSkin())
		.find((skin) => skin !== null) ?? null;

/**
 * A mesh's triangle lists as the simplifier plans them, with the mesh's longest side. A skinned
 * mesh plans in its skeleton's rest pose, as it draws, so its distances are in the units of the
 * scene that holds the skeleton.
 *
 * @param {Mesh} mesh
 * @param {Primitive[]} prims
 */
function planningLists(mesh, prims) {
	const skin = skinOf(mesh);
	let side = 0;
	const placed = prims.map((prim) => {
		const own = decodedValues(/** @type {Accessor} */ (prim.getAttribute('POSITION')));
		const posed =
			skin && prim.getAttribute('JOINTS_0') && prim.getAttribute('WEIGHTS_0')
				? restPose(prim, own, skin)
				: own;
		side = Math.max(side, longestSide(posed));
		return { own, posed };
	});
	const lists = prims.map((prim, p) => {
		const { own, posed } = /** @type {{ own: Float32Array, posed: Float32Array }} */ (placed[p]);
		return weld(prim, posed, posed !== own, side);
	});
	return { lists, side };
}

/**
 * True for a mesh whose lists bend, with joints or morph targets, which the simplifier keeps in
 * evener triangles.
 *
 * @param {Primitive[]} prims
 */
const bends = (prims) =>
	prims.some((prim) => prim.getAttribute('JOINTS_0') !== null || prim.listTargets().length > 0);

/**
 * The levels of detail of one mesh: each level's indices for each triangle list, and its error.
 *
 * @typedef {object} MeshLevels
 * @property {Primitive[]} prims The mesh's triangle lists, in the order of each level's indices.
 * @property {number} side The mesh's longest side, in the units of its errors.
 * @property {PlannedLevel[]} levels The lower levels, from the most detailed down. Each names the
 *   mesh's own vertices. The error is the largest distance between the level's surface and the
 *   full mesh's, in the units of the mesh's stored positions, or of the scene that holds its
 *   skeleton for a skinned mesh, in its rest pose. A level of leaf cards stores the error that
 *   switches it where the engine does at the presets' default card size.
 * @property {CardMesh} [cards] The mesh's list of leaf cards, whose levels keep a share of its
 *   cards; the mesh's other lists draw whole at every level.
 */

/**
 * True for a mesh that a file's own levels already use, as the full mesh or as a level.
 *
 * @param {Mesh} mesh
 */
const hasLevels = (mesh) =>
	mesh
		.listParents()
		.some(
			(p) =>
				p.propertyType === 'Node' &&
				(lodOf(/** @type {Node} */ (p)) !== null ||
					p.listParents().some((q) => q.propertyType === 'Lod')),
		);

/**
 * The least ratio of the area of a list's cards, added up, to the largest face of the box around
 * them, for the list to count as a crown of leaves. The cards of a crown overlap, so they cover
 * that face more than once: a dense tree's crown many times, a low clump of a few broad leaves
 * about one and a half times. A floor, a wall or a fence of separate quads covers it once at most,
 * and would show holes if its cards thinned.
 */
export const CARD_COVER = 1.25;

/** The node extras that give the engine a mesh's leaf cards. */
export const NULL3D_CARDS = 'NULL3D_cards';

/**
 * A mesh's list of leaf cards, with its card plan.
 *
 * @typedef {object} CardMesh
 * @property {string} name The mesh's name, or its place in the file for a mesh without one.
 * @property {Primitive} prim The list of cards.
 * @property {number} list Its place among the mesh's triangle lists.
 * @property {CardPlan} plan
 * @property {number} meters The median card's size, in the units of the positions before they
 *   were quantized.
 * @property {number} size The median card's size, in the units of the stored positions.
 */

/**
 * A mesh with a list of cut-out cards that keeps all its cards, and why.
 *
 * @typedef {object} CardSkip
 * @property {string} mesh
 * @property {string} reason
 */

/**
 * The area of a list's cards, added up, over the largest face of the box around them. A card's
 * vertices hold a rank above 0 in the plan's record; the vertices of the list's other pieces hold
 * 0.
 *
 * @param {Float32Array} positions
 * @param {CardPlan} plan
 */
function cardCover(positions, plan) {
	const { indices, record } = plan;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	const p = (/** @type {number} */ i) => /** @type {number} */ (positions[i]);
	let area = 0;
	for (let t = 0; t < indices.length; t += 3) {
		const a = /** @type {number} */ (indices[t]) * 3;
		if (/** @type {number} */ (record[(a / 3) * 4 + 3]) === 0) continue;
		const b = /** @type {number} */ (indices[t + 1]) * 3;
		const c = /** @type {number} */ (indices[t + 2]) * 3;
		const [ux, uy, uz] = [p(b) - p(a), p(b + 1) - p(a + 1), p(b + 2) - p(a + 2)];
		const [wx, wy, wz] = [p(c) - p(a), p(c + 1) - p(a + 1), p(c + 2) - p(a + 2)];
		const [x, y, z] = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
		// The square root rounds exactly as IEEE 754 says, where the hypotenuse may not, so the
		// cover counts the same on every machine.
		area += Math.sqrt(x * x + y * y + z * z) / 2;
		for (const v of [a, b, c])
			for (let k = 0; k < 3; k++) {
				const value = p(v + k);
				if (value < /** @type {number} */ (min[k])) min[k] = value;
				if (value > /** @type {number} */ (max[k])) max[k] = value;
			}
	}
	const [x, y, z] = /** @type {[number, number, number]} */ (
		max.map((v, k) => v - /** @type {number} */ (min[k]))
	);
	const face = Math.max(x * y, y * z, z * x);
	return face > 0 ? area / face : Number.POSITIVE_INFINITY;
}

/**
 * Finds each mesh whose one cut-out list of separate cards is a crown of leaves, with the shared
 * card plan (`planCards`), and gives that list its card record as the {@link CARD_ATTRIBUTE}
 * attribute: each vertex's anchor, which its card grows and shrinks about, in the units of the
 * positions, then its card's place in the crown's card area. The list keeps its vertices and
 * triangles as they are; its levels take leading shares of the plan's rank order later.
 *
 * A list counts when its material is cut out by a mask, the plan finds enough cards in it, and
 * its cards pass {@link CARD_COVER}. A mesh that a skin poses, that has morph targets or whose
 * file gives it levels of its own keeps its cards, and so does a mesh with more than one such
 * list; the second figure of the result names each one with the reason. A blended list keeps its
 * cards too, since the engine sorts blended draws on the CPU and draws their cards whole.
 *
 * Run after the vertex reorder and before quantizing: the record's anchors take the positions'
 * own units, and the quantizing box takes the anchors in.
 *
 * @param {Document} doc
 * @returns {{ meshes: Map<Mesh, CardMesh>, skipped: CardSkip[] }}
 */
export function planCardMeshes(doc) {
	/** @type {Map<Mesh, CardMesh>} */
	const meshes = new Map();
	/** @type {CardSkip[]} */
	const skipped = [];
	/** @type {Buffer | undefined} */
	let buffer;
	doc
		.getRoot()
		.listMeshes()
		.forEach((mesh, index) => {
			const name = mesh.getName() || `mesh ${index}`;
			const prims = triangleLists(mesh);
			/** @type {{ prim: Primitive, list: number, plan: CardPlan }[]} */
			const found = [];
			/** @type {string[]} */
			const reasons = [];
			prims.forEach((prim, list) => {
				const mode = prim.getMaterial()?.getAlphaMode();
				if (mode !== 'MASK' && mode !== 'BLEND') return;
				const position = /** @type {Accessor} */ (prim.getAttribute('POSITION'));
				const positions = decodedValues(position);
				const plan = planCards(positions, triangleIndices(prim, position.getCount()));
				if (!plan) return;
				if (mode === 'BLEND') {
					reasons.push('its cards blend, and the engine draws blended cards whole');
					return;
				}
				const cover = cardCover(positions, plan);
				if (cover < CARD_COVER) {
					reasons.push(
						`its cards cover the largest face of their box ${cover.toFixed(2)} times, under the ${CARD_COVER} of leaves, as a floor or a fence of separate quads does`,
					);
					return;
				}
				found.push({ prim, list, plan });
			});
			if (found.length === 0) {
				if (reasons.length > 0) skipped.push({ mesh: name, reason: reasons.join('; ') });
				return;
			}
			const refusal =
				skinOf(mesh) !== null
					? 'a skin poses it'
					: prims.some((prim) => prim.listTargets().length > 0)
						? 'it has morph targets'
						: hasLevels(mesh)
							? 'the file gives it levels of detail of its own'
							: found.length > 1
								? `it holds ${found.length} lists of leaf cards; give each list a mesh of its own`
								: undefined;
			if (refusal) {
				skipped.push({ mesh: name, reason: refusal });
				return;
			}
			const { prim, list, plan } = /** @type {(typeof found)[number]} */ (found[0]);
			buffer ??= doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
			prim.setAttribute(
				CARD_ATTRIBUTE,
				doc
					.createAccessor()
					.setType('VEC4')
					.setArray(/** @type {Float32Array<ArrayBuffer>} */ (plan.record))
					.setBuffer(buffer),
			);
			meshes.set(mesh, {
				name,
				prim,
				list,
				plan,
				meters: plan.size,
				size: plan.size,
			});
		});
	return { meshes, skipped };
}

/**
 * Gives each mesh of leaf cards its card size in the units of its stored positions: the size over
 * the step of the box that its positions quantized into, as the file's level errors take it.
 *
 * @param {Map<Mesh, CardMesh>} cards
 * @param {Map<Mesh, { scale: number }>} volumes The quantizing box of each mesh whose positions
 *   the tool stores as integers.
 */
export function cardsInStoredUnits(cards, volumes) {
	for (const [mesh, card] of cards) card.size = card.meters / (volumes.get(mesh)?.scale ?? 1);
}

/**
 * The levels of a mesh of leaf cards, one for each level of its card plan: the card list draws a
 * leading share of the plan's rank order of its triangles, and the mesh's other lists draw whole.
 * A level's error is the one at which a reader that picks levels by error switches it where the
 * engine does at the presets' default card size: the card size at which the level switches in,
 * over that size's pixels.
 *
 * @param {Primitive[]} prims The mesh's triangle lists.
 * @param {CardMesh} card
 * @returns {MeshLevels}
 */
function cardLevels(prims, card) {
	const { plan, list, size } = card;
	const own = prims.map((prim) => {
		const count = /** @type {Accessor} */ (prim.getAttribute('POSITION')).getCount();
		return triangleIndices(prim, count);
	});
	const side = Math.max(
		0,
		...prims.map((prim) =>
			longestSide(decodedValues(/** @type {Accessor} */ (prim.getAttribute('POSITION')))),
		),
	);
	const levels = plan.levels.map(({ share, indexCount }) => {
		const indices = own.map((indices, p) =>
			p === list ? plan.indices.slice(0, indexCount) : indices,
		);
		return {
			indices,
			error: cardLevelValue(size, share) / CARD_PIXELS,
			triangles: indices.reduce((sum, list) => sum + list.length / 3, 0),
		};
	});
	return { prims, side, levels, cards: card };
}

/**
 * Writes the {@link NULL3D_CARDS} extras of each node that draws a mesh of leaf cards: the median
 * card's size in the units of the stored positions, the least share of its card area that the mesh
 * keeps, and the share of the card area that each of its levels keeps, in the order of its levels.
 * The engine reads them with the card list's {@link CARD_ATTRIBUTE} attribute, which names the list.
 *
 * @param {Map<Mesh, CardMesh>} cards
 */
export function storeCards(cards) {
	for (const [mesh, { size, plan }] of cards) {
		const value = {
			size,
			floor: plan.floor,
			shares: plan.levels.map((level) => level.share),
		};
		for (const parent of mesh.listParents()) {
			if (parent.propertyType !== 'Node') continue;
			const node = /** @type {Node} */ (parent);
			node.setExtras({ ...node.getExtras(), [NULL3D_CARDS]: value });
		}
	}
}

/**
 * Plans levels of detail for each mesh of enough triangles, with the shared planner
 * (`planMeshLevels`). Meshes whose levels the file already has keep them.
 *
 * A mesh with a tree of cluster patches gets the same levels, whatever `simplify` says: a viewer
 * that draws no patches, and every copy that draws whole levels, draws them in place of the tree.
 *
 * A mesh of leaf cards takes its card plan's levels instead (see {@link cardLevels}).
 *
 * Run after quantizing: the planning reads the positions as stored, so the errors are in the
 * units that the file's mesh has.
 *
 * @param {Document} doc
 * @param {Map<Primitive, ClusterPlan>} [trees] The trees of cluster patches, by the primitive that
 *   draws each.
 * @param {boolean} [simplify] Whether meshes without a tree get levels too.
 * @param {Map<Mesh, CardMesh>} [cards] The meshes of leaf cards, with their card size in the units
 *   of their stored positions.
 * @returns {Promise<Map<Mesh, MeshLevels>>}
 */
export async function planLevels(doc, trees = new Map(), simplify = true, cards = new Map()) {
	await MeshoptSimplifier.ready;
	/** @type {Map<Mesh, MeshLevels>} */
	const plans = new Map();
	for (const mesh of doc.getRoot().listMeshes()) {
		const prims = triangleLists(mesh);
		const card = cards.get(mesh);
		if (card) {
			const plan = cardLevels(prims, card);
			if (plan.levels.length > 0) plans.set(mesh, plan);
			continue;
		}
		const total = prims.reduce((sum, prim) => {
			const count = /** @type {Accessor} */ (prim.getAttribute('POSITION')).getCount();
			return sum + (prim.getIndices()?.getCount() ?? count) / 3;
		}, 0);
		if (total < LOD_MIN_TRIANGLES || hasLevels(mesh)) continue;
		if (!simplify && !prims.some((prim) => trees.has(prim))) continue;
		const { lists, side } = planningLists(mesh, prims);
		if (side === 0) continue;
		const levels = planMeshLevels(MESHOPT, lists, total, side, simplifierFlags(bends(prims)));
		if (levels.length > 0) plans.set(mesh, { prims, side, levels });
	}
	return plans;
}

/**
 * Orders each planned mesh's vertices so that a coarse level names a prefix of them, as
 * meshoptimizer's README advises: the coarsest level's vertices first, then each finer level's new
 * ones, then the base mesh's own, and any vertex that no triangle uses last. A viewer can then send
 * a coarse level's part of the buffer first and add the finer parts as they download. The base and
 * every level keep their triangles: only the vertex numbering changes.
 *
 * @param {Document} doc
 * @param {Map<Mesh, MeshLevels>} plans
 * @param {Map<Primitive, ClusterPlan>} [trees] The trees whose indices name the same vertices,
 *   which the new numbering renames too.
 */
export function orderLevels(doc, plans, trees = new Map()) {
	for (const [, plan] of plans) {
		plan.prims.forEach((prim, p) => {
			const count = /** @type {Accessor} */ (prim.getAttribute('POSITION')).getCount();
			/** @type {number[]} */
			const order = [];
			const seen = new Uint8Array(count);
			/** @param {Uint32Array} indices */
			const take = (indices) => {
				for (const vertex of indices)
					if (!seen[vertex]) {
						seen[vertex] = 1;
						order.push(vertex);
					}
			};
			// The coarsest level first, then each finer one, then the base mesh itself.
			for (let k = plan.levels.length - 1; k >= 0; k--) {
				const level = plan.levels[k];
				if (level) take(/** @type {Uint32Array} */ (level.indices[p]));
			}
			take(triangleIndices(prim, count));
			for (let vertex = 0; vertex < count; vertex++) if (!seen[vertex]) order.push(vertex);
			const remap = new Uint32Array(count);
			order.forEach((vertex, at) => {
				remap[vertex] = at;
			});
			reorderVertices(doc, prim, remap);
			for (const level of plan.levels) {
				const indices = /** @type {Uint32Array} */ (level.indices[p]);
				level.indices[p] = Uint32Array.from(
					indices,
					(vertex) => /** @type {number} */ (remap[vertex]),
				);
			}
			const tree = trees.get(prim);
			if (tree)
				for (let i = 0; i < tree.indices.length; i++)
					tree.indices[i] = /** @type {number} */ (remap[/** @type {number} */ (tree.indices[i])]);
		});
	}
}

/**
 * Simplifies each triangle list to a share of its triangles, as far as an error limit allows, as
 * gltfpack's `-si` and `-se` do. The base mesh then draws fewer triangles at
 * every distance. A list that cannot lose a triangle keeps its own indices. Vertices that no
 * triangle uses stay until the reorder step drops them.
 *
 * @param {Document} doc
 * @param {number} share From 0 to 1.
 * @param {number} [maxError] The largest error, as a share of each mesh's longest side.
 */
export async function simplifyMeshes(doc, share, maxError = SIMPLIFY_MAX_ERROR) {
	await MeshoptSimplifier.ready;
	for (const mesh of doc.getRoot().listMeshes()) {
		const prims = triangleLists(mesh);
		if (prims.length === 0 || hasLevels(mesh)) continue;
		const { lists, side } = planningLists(mesh, prims);
		if (side === 0) continue;
		const step = simplifyStep(
			MESHOPT,
			lists,
			lists.map((list) => list.indices),
			share,
			maxError * side,
			simplifierFlags(bends(prims)),
		);
		prims.forEach((prim, p) => {
			const indices = /** @type {Uint32Array} */ (step.indices[p]);
			const list = /** @type {PlanningList} */ (lists[p]);
			if (indices.length === list.indices.length) return;
			const count = /** @type {Accessor} */ (prim.getAttribute('POSITION')).getCount();
			setIndices(doc, prim, indices, count);
		});
	}
}

/**
 * The screen coverage of each level, for readers that pick levels by it: the share of the
 * screen's height below which the level after it errs by less than a pixel of a screen
 * {@link LOD_SCREEN_PIXELS} high. The lowest level's is 0, so it draws at any distance.
 *
 * @param {readonly { error: number }[]} levels The lower levels.
 * @param {number} side The mesh's longest side, in the units of the errors.
 */
export function levelCoverage(levels, side) {
	const coverage = levels.map(({ error }) =>
		error > 0 ? Math.min(1, side / (LOD_SCREEN_PIXELS * error)) : 1,
	);
	return [...coverage, 0];
}

/**
 * The magic number that a stage file starts with, as the word `N3DS` counted little-endian.
 * @type {number}
 */
export const STAGE_MAGIC = 0x5344334e;
/** The version of the stage layout that the tool writes. */
export const STAGE_VERSION = 1;
/** The kind of a stage that holds a level's triangles, one list for each of a mesh's primitives. */
export const STAGE_LEVELS = 0;
/** The kind of a stage that holds one band of a tree of cluster patches. */
export const STAGE_BAND = 1;
/** The words of a stage file's header: its magic number, its version, its kind and a count. */
export const STAGE_HEADER_SIZE = 4;

/**
 * A stage file: its header, then for each triangle list its index count, the number of bytes of
 * each index, and its indices padded to a whole word. The lists follow the order of a mesh's
 * primitives. Every number counts little-endian, as the engine reads it.
 *
 * @param {Uint32Array[]} lists
 * @returns {Uint8Array}
 */
export function stageFile(lists) {
	const placed = lists.map((indices) => {
		const size = indices.some((index) => index > 0xffff) ? 4 : 2;
		return { indices, size, bytes: Math.ceil((indices.length * size) / 4) * 4 };
	});
	const length = STAGE_HEADER_SIZE * 4 + placed.reduce((sum, list) => sum + 8 + list.bytes, 0);
	const out = new Uint8Array(length);
	const view = new DataView(out.buffer);
	view.setUint32(0, STAGE_MAGIC, true);
	view.setUint32(4, STAGE_VERSION, true);
	view.setUint32(8, STAGE_LEVELS, true);
	view.setUint32(12, lists.length, true);
	let at = STAGE_HEADER_SIZE * 4;
	for (const { indices, size, bytes } of placed) {
		view.setUint32(at, indices.length, true);
		view.setUint32(at + 4, size, true);
		const array = size === 2 ? new Uint16Array(bytes / 2) : new Uint32Array(bytes / 4);
		array.set(indices);
		out.set(new Uint8Array(array.buffer), at + 8);
		at += 8 + bytes;
	}
	return out;
}

/**
 * A stage file of one band of a tree of cluster patches: the header with the band's kind and its
 * count of 1, then the patch count, then each patch's sphere and record, then the band's indices as
 * kind 0 frames a list. A record's first index counts from the band's own indices, and its parent
 * names a patch that the model file or an earlier band holds. Every number counts little-endian,
 * as the engine reads it.
 *
 * @param {Float32Array} bounds Each patch's centre and radius, as four floats.
 * @param {Uint32Array} records Each patch's first index, index count, parent's place plus one, and
 *   error's bits, as four integers.
 * @param {Uint32Array} indices The band's indices.
 * @returns {Uint8Array}
 */
export function bandFile(bounds, records, indices) {
	const patches = records.length / 4;
	const size = indices.some((index) => index > 0xffff) ? 4 : 2;
	const bytes = Math.ceil((indices.length * size) / 4) * 4;
	const length = (STAGE_HEADER_SIZE + 1) * 4 + patches * 32 + 8 + bytes;
	const out = new Uint8Array(length);
	const view = new DataView(out.buffer);
	view.setUint32(0, STAGE_MAGIC, true);
	view.setUint32(4, STAGE_VERSION, true);
	view.setUint32(8, STAGE_BAND, true);
	view.setUint32(12, 1, true);
	view.setUint32(16, patches, true);
	let at = (STAGE_HEADER_SIZE + 1) * 4;
	// Eight words a patch: its sphere's four floats, then its record's four integers.
	for (let k = 0; k < patches; k++) {
		for (let c = 0; c < 4; c++) {
			view.setFloat32(at, /** @type {number} */ (bounds[k * 4 + c]), true);
			at += 4;
		}
		for (let c = 0; c < 4; c++) {
			view.setUint32(at, /** @type {number} */ (records[k * 4 + c]), true);
			at += 4;
		}
	}
	view.setUint32(at, indices.length, true);
	view.setUint32(at + 4, size, true);
	const array = size === 2 ? new Uint16Array(bytes / 2) : new Uint32Array(bytes / 4);
	array.set(indices);
	out.set(new Uint8Array(array.buffer), at + 8);
	return out;
}

/**
 * A mesh's level as a new accessor of its triangles, in the type that holds its vertex count.
 *
 * @param {Document} doc
 * @param {Accessor} positions
 * @param {Uint32Array} indices
 * @param {Buffer} buffer
 */
function indicesAccessor(doc, positions, indices, buffer) {
	const count = positions.getCount();
	return doc
		.createAccessor()
		.setType('SCALAR')
		.setArray(count <= 0xffff ? Uint16Array.from(indices) : Uint32Array.from(indices))
		.setBuffer(buffer);
}

/**
 * A level's triangle lists as index arrays, one for each of the mesh's primitives.
 *
 * @param {MeshLevels['levels'][number]} level
 * @returns {Uint32Array[]}
 */
function levelIndices(level) {
	return level.indices.map((indices) => /** @type {Uint32Array} */ (indices));
}

/**
 * Stores the planned levels as separate downloads, for a model that draws its coarse level first:
 * each mesh's own triangles become its coarsest level, and each finer level goes into a stage file
 * of its own beside the model. Every node that draws the mesh names its stages in
 * `NULL3D_stages`, with the error of each level, so the engine downloads them from the coarsest
 * down and draws each as it arrives.
 *
 * A mesh of leaf cards keeps its levels in the file as `MSFT_lod` gives them: the engine thins
 * its cards from the record, and each level switches in only once the shader has shrunk the cards
 * that it drops, so its levels draw no coarser picture to stream first. A mesh with one level has
 * nothing to stream, and keeps its levels in the file too. A mesh with a tree of cluster
 * patches keeps its whole levels in the file as well: the tree's bands are what stream, and the
 * levels draw the mesh whole on the paths that draw no patches.
 *
 * @param {Document} doc
 * @param {Map<Mesh, MeshLevels>} plans
 * @param {Map<string, Uint8Array>} stages The stage files by their address beside the model.
 * @param {string} prefix The model's name, which the stages' names start with.
 * @param {Map<Primitive, ClusterPlan>} [trees] The trees that the mesh's primitives draw.
 * @returns {{ meshes: number, files: number, bytes: number, levels: number }} The staged meshes.
 */
export function storeStages(doc, plans, stages, prefix, trees = new Map()) {
	const extension = doc.createExtension(MSFTLod);
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	const summary = { meshes: 0, files: 0, bytes: 0, levels: 0 };
	const meshes = doc.getRoot().listMeshes();
	plans.forEach((plan, mesh) => {
		const { prims, levels } = plan;
		if (prims.some((prim) => trees.has(prim))) {
			storeLevels(doc, new Map([[mesh, plan]]), extension);
			return;
		}
		if (plan.cards || levels.length < 2) {
			storeLevels(doc, new Map([[mesh, plan]]), extension);
			return;
		}
		const own = prims.map((prim) => prim.getIndices()?.getArray());
		if (own.some((values) => values === undefined)) {
			storeLevels(doc, new Map([[mesh, plan]]), extension);
			return;
		}
		const index = meshes.indexOf(mesh);
		/** @type {{ url: string, bytes: number, error: number }[]} */
		const names = [];
		/**
		 * Puts the triangles of one level, or of the mesh itself, into a stage file.
		 *
		 * @param {Uint32Array[]} lists
		 * @param {number} error
		 */
		const stage = (lists, error) => {
			const name = `${prefix}.m${index}.lod${names.length + 1}.bin`;
			const file = stageFile(lists);
			stages.set(name, file);
			summary.files += 1;
			summary.bytes += file.byteLength;
			summary.levels += 1;
			names.push({ url: name, bytes: file.byteLength, error });
		};
		// The file keeps the coarsest level. The stages follow from the next coarsest down to the
		// mesh itself, so each one refines the triangles that the one before it drew, and the
		// finest picture is the full mesh.
		const coarsest = /** @type {MeshLevels['levels'][number]} */ (levels[levels.length - 1]);
		prims.forEach((prim, p) => {
			const positions = /** @type {Accessor} */ (prim.getAttribute('POSITION'));
			prim.setIndices(
				indicesAccessor(doc, positions, /** @type {Uint32Array} */ (coarsest.indices[p]), buffer),
			);
		});
		for (let k = levels.length - 2; k >= 0; k--) {
			const level = /** @type {MeshLevels['levels'][number]} */ (levels[k]);
			stage(levelIndices(level), level.error);
		}
		stage(
			own.map((indices) => Uint32Array.from(/** @type {Uint16Array | Uint32Array} */ (indices))),
			0,
		);
		const staged = { error: coarsest.error, levels: names };
		for (const node of mesh.listParents().filter((p) => p.propertyType === 'Node')) {
			const base = /** @type {Node} */ (node);
			base.setExtras({ ...base.getExtras(), NULL3D_stages: staged });
		}
		summary.meshes += 1;
	});
	// The extension stays only when some mesh keeps its levels in the file.
	if (
		!doc
			.getRoot()
			.listExtensionsUsed()
			.some((e) => e.extensionName === MSFT_LOD)
	)
		extension.dispose();
	return summary;
}

/**
 * Stores the planned levels in the document, as MSFT_lod gives them: a mesh for each level, whose
 * triangle lists share the mesh's vertex streams and materials, and a node for each level beside
 * each node that draws the mesh, with that node's transform, skin and instances. The lists of a
 * mesh of leaf cards that hold no cards draw whole at every level, so their levels name the base
 * list's own indices. The node names its levels and gives each level's error and screen coverage.
 *
 * @param {Document} doc
 * @param {Map<Mesh, MeshLevels>} plans
 * @param {MSFTLod} [own] The extension to use, where a caller stores some meshes as downloads and
 *   keeps others in the file.
 */
export function storeLevels(doc, plans, own) {
	if (plans.size === 0) return;
	const extension = own ?? doc.createExtension(MSFTLod);
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	for (const [mesh, { prims, side, levels, cards }] of plans) {
		const meshes = levels.map((level, k) => {
			const lower = doc.createMesh(`${mesh.getName()}_lod${k + 1}`);
			prims.forEach((prim, p) => {
				const indices = /** @type {Uint32Array} */ (level.indices[p]);
				if (indices.length === 0) return;
				const positions = /** @type {Accessor} */ (prim.getAttribute('POSITION'));
				const whole = cards !== undefined && p !== cards.list ? prim.getIndices() : null;
				const copy = doc
					.createPrimitive()
					.setMode(prim.getMode())
					.setMaterial(prim.getMaterial())
					.setIndices(whole ?? indicesAccessor(doc, positions, indices, buffer));
				for (const semantic of prim.listSemantics())
					copy.setAttribute(semantic, /** @type {Accessor} */ (prim.getAttribute(semantic)));
				for (const target of prim.listTargets()) copy.addTarget(target);
				lower.addPrimitive(copy);
			});
			return lower;
		});
		const coverage = levelCoverage(levels, side);
		const errors = levels.map((level) => level.error);
		for (const node of mesh.listParents().filter((p) => p.propertyType === 'Node')) {
			const base = /** @type {Node} */ (node);
			const instancing = base.getExtension('EXT_mesh_gpu_instancing');
			const lod = extension.createLod().setCoverage(coverage).setErrors(errors);
			meshes.forEach((lower, k) => {
				const level = doc
					.createNode(`${base.getName()}_lod${k + 1}`)
					.setMesh(lower)
					.setSkin(base.getSkin())
					.setTranslation(base.getTranslation())
					.setRotation(base.getRotation())
					.setScale(base.getScale());
				if (instancing)
					level.setExtension('EXT_mesh_gpu_instancing', /** @type {any} */ (instancing).clone());
				lod.addLevel(level);
			});
			base.setExtension(MSFT_LOD, /** @type {any} */ (lod));
		}
	}
}
