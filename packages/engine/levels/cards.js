// The leaf-card thinning plan that the asset tool and the engine share. A mesh of leaf cards keeps
// all its cards near the camera and fewer of them as it gets smaller on the screen. The plan finds
// the cards, ranks them so that every leading share of the order spreads evenly over the crown,
// and gives each vertex a card record: the point that its card grows about and the card's share of
// the crown's card area. The engine's vertex shaders shrink the cards past the object's keep share
// and grow the others from that record, so the crown keeps the area that its dropped cards covered.
// The triangles sort by rank, so each lower level keeps a leading share of them and draws the base
// mesh's own vertices.
//
// The module reads plain arrays and imports nothing, so the asset tool runs it in Node on a glTF
// file's accessors, and the engine runs it on a job worker on a mesh made in code.

/** The fewest cards that a mesh thins. */
export const CARD_MIN = 16;

/** The least share of a mesh's triangles that its cards hold for the mesh to thin. */
export const CARD_TRIANGLE_SHARE = 0.5;

/**
 * The least keep share of any mesh: a crown never draws fewer than a sixteenth of its cards, each
 * grown four times.
 */
export const CARD_FLOOR = 1 / 16;

/**
 * The widest that a grown card may get against its crown's width. A crown whose median card is
 * wide against the crown keeps a larger share, so its grown cards stay inside the outline.
 */
export const CARD_WIDTH_SHARE = 0.45;

/**
 * The share of its reach by which a card's growth point lies outward of its middle. A grown card
 * then moves toward the crown's middle by that share of its extra reach, so the outline holds.
 */
export const CARD_PULL = 0.4;

/**
 * The band over which a card past the keep share shrinks away, as a share of the keep share: a
 * card ranked past the share over one minus the band has no size.
 */
export const CARD_BAND = 0.3;

/**
 * How far past the share where the shader has shrunk every card that a level drops the level
 * switches in, as a factor of the switch distance.
 */
export const CARD_MARGIN = 1.03;

/**
 * The shares of the cards that the lower levels keep, from the most detailed down. The shares
 * below the fixed floor serve the far shadow maps and mirrors, which thin below it by their own
 * texels or pixels; the camera stops at its floor.
 */
export const CARD_SHARES = [
	0.7, 0.5, 0.35, 0.25, 0.18, 0.125, 0.09, 0.07, 0.054, 0.042, 0.032, 0.025, 0.019, 0.015, 0.011,
];

/** A rank in a card record counts in parts of this many, so a 16-bit integer holds it. */
export const CARD_RANK_SCALE = 65536;

/**
 * The size on the screen, in pixels, at which a median card starts to thin at the quality
 * presets' default: the `cardThinning` setting's default at a threshold of one pixel. A file's
 * card levels store the error that switches them there, for readers that pick levels by error.
 */
export const CARD_PIXELS = 12;

/**
 * The value of a lower level that keeps `share` of a mesh's cards, in the units of the mesh's
 * positions: the median card size at which the level switches in. The level then draws once the
 * shader has shrunk away every card past the share, at the switch's margin.
 *
 * @param {number} size The median card's size.
 * @param {number} share
 */
export function cardLevelValue(size, share) {
	return (size * CARD_MARGIN) / Math.sqrt((1 - CARD_BAND) * share);
}

/**
 * The triangle count of each card shape, by its distinct corners: a quad of four corners and two
 * triangles, a tent of four corners and a raised middle in four triangles, and a card folded along
 * its middle, of six corners and four triangles.
 */
const CARD_SHAPES = new Map([
	[4, 2],
	[5, 4],
	[6, 4],
]);

/**
 * A card: a separate piece of a mesh in one of the card shapes.
 *
 * @typedef {object} Card
 * @property {number[]} vertices The vertices that its triangles name, by number.
 * @property {number[]} triangles Its triangles, by number.
 * @property {[number, number, number]} middle The middle of its distinct corners.
 * @property {number} reach The farthest that any of its vertices lies from its middle.
 */

/**
 * A mesh's thinning plan.
 *
 * @typedef {object} CardPlan
 * @property {Float32Array} record Four values for each vertex: the point that its card grows
 *   about, then the card's place in the crown's card area, in parts of {@link CARD_RANK_SCALE}. A
 *   vertex of no card holds its own position and rank 0, so it never moves.
 * @property {Uint32Array} indices The mesh's triangles: those of no card first, then each card's
 *   in rank order.
 * @property {{ share: number, indexCount: number }[]} levels Each lower level: the share of the
 *   crown's card area that it keeps, and the leading indices that draw them.
 * @property {number} size The median card's size: its reach times the square root of two.
 * @property {number} floor The least share of its cards that the mesh keeps.
 * @property {number} widthFloor The least share that its crown's width asks for, at most 1.
 * @property {number} cards The mesh's card count.
 */

/**
 * The cards of a triangle list, and the triangles of its other pieces. The pieces join triangles
 * that share a vertex or a position, so a card whose corners split for their normals stays whole.
 * Returns null for a list with no card.
 *
 * @param {Float32Array} positions Three values for each vertex.
 * @param {Uint32Array} indices
 * @returns {{ cards: Card[], fixed: number[] } | null}
 */
export function findCards(positions, indices) {
	const vertexCount = positions.length / 3;
	const triangleCount = indices.length / 3;
	const place = samePlaces(positions);
	const parent = new Uint32Array(vertexCount);
	for (let v = 0; v < vertexCount; v++) parent[v] = v;
	/** @param {number} v */
	const find = (v) => {
		let root = v;
		while (parent[root] !== root) root = /** @type {number} */ (parent[root]);
		while (parent[v] !== root) {
			const next = /** @type {number} */ (parent[v]);
			parent[v] = root;
			v = next;
		}
		return root;
	};
	for (let t = 0; t < triangleCount; t++) {
		const a = find(/** @type {number} */ (place[/** @type {number} */ (indices[t * 3])]));
		const b = find(/** @type {number} */ (place[/** @type {number} */ (indices[t * 3 + 1])]));
		const c = find(/** @type {number} */ (place[/** @type {number} */ (indices[t * 3 + 2])]));
		parent[b] = a;
		parent[find(c)] = a;
	}
	/** @type {Map<number, number[]>} */
	const pieces = new Map();
	for (let t = 0; t < triangleCount; t++) {
		const root = find(/** @type {number} */ (place[/** @type {number} */ (indices[t * 3])]));
		const piece = pieces.get(root);
		if (piece) piece.push(t);
		else pieces.set(root, [t]);
	}
	/** @type {Card[]} */
	const cards = [];
	/** @type {number[]} */
	const fixed = [];
	for (const triangles of pieces.values()) {
		const vertices = new Set();
		const corners = new Set();
		for (const t of triangles)
			for (let k = 0; k < 3; k++) {
				const v = /** @type {number} */ (indices[t * 3 + k]);
				vertices.add(v);
				corners.add(place[v]);
			}
		if (CARD_SHAPES.get(corners.size) !== triangles.length) {
			fixed.push(...triangles);
			continue;
		}
		/** @type {[number, number, number]} */
		const middle = [0, 0, 0];
		for (const v of corners)
			for (let k = 0; k < 3; k++)
				middle[k] =
					/** @type {number} */ (middle[k]) +
					/** @type {number} */ (positions[v * 3 + k]) / corners.size;
		let reach = 0;
		for (const v of vertices) reach = Math.max(reach, gap(positions, v * 3, middle, 0));
		cards.push({ vertices: [...vertices], triangles, middle, reach });
	}
	if (cards.length === 0) return null;
	fixed.sort((a, b) => a - b);
	return { cards, fixed };
}

/**
 * Each vertex's first vertex at the same position, by the bits of its three values: a hash table
 * of open addressing over the values' bits, which finds a card whose halves share no vertex.
 *
 * @param {Float32Array} positions Three values for each vertex.
 * @returns {Uint32Array}
 */
function samePlaces(positions) {
	const count = positions.length / 3;
	const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
	const place = new Uint32Array(count);
	let size = 16;
	while (size < count * 2) size *= 2;
	const mask = size - 1;
	// Each slot holds a vertex number plus one, 0 for an empty slot.
	const slots = new Uint32Array(size);
	for (let v = 0; v < count; v++) {
		const x = /** @type {number} */ (bits[v * 3]);
		const y = /** @type {number} */ (bits[v * 3 + 1]);
		const z = /** @type {number} */ (bits[v * 3 + 2]);
		let at = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
		for (;;) {
			const held = /** @type {number} */ (slots[at]);
			if (held === 0) {
				slots[at] = v + 1;
				place[v] = v;
				break;
			}
			const u = held - 1;
			if (bits[u * 3] === x && bits[u * 3 + 1] === y && bits[u * 3 + 2] === z) {
				place[v] = u;
				break;
			}
			at = (at + 1) & mask;
		}
	}
	return place;
}

/**
 * The length of the vector from `b` to `a` at values `i` and `j` of their lists, with the
 * engine's own square root, which every JavaScript engine rounds alike.
 *
 * @param {ArrayLike<number>} a
 * @param {number} i
 * @param {ArrayLike<number>} b
 * @param {number} j
 */
function gap(a, i, b, j) {
	const dx = /** @type {number} */ (a[i]) - /** @type {number} */ (b[j]);
	const dy = /** @type {number} */ (a[i + 1]) - /** @type {number} */ (b[j + 1]);
	const dz = /** @type {number} */ (a[i + 2]) - /** @type {number} */ (b[j + 2]);
	return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * A max-heap of points by their distance to the ranked set, the larger first and the lower number
 * first between equal distances. A point's older entries stay in the heap; the ranking skips each
 * entry whose distance is no longer the point's own.
 */
class FarthestHeap {
	/** @param {number} capacity */
	constructor(capacity) {
		this.keys = new Float64Array(Math.max(16, capacity));
		this.ids = new Uint32Array(this.keys.length);
		this.size = 0;
	}

	/** @param {number} a @param {number} b */
	above(a, b) {
		const ka = /** @type {number} */ (this.keys[a]);
		const kb = /** @type {number} */ (this.keys[b]);
		return (
			ka > kb ||
			(ka === kb && /** @type {number} */ (this.ids[a]) < /** @type {number} */ (this.ids[b]))
		);
	}

	/** @param {number} a @param {number} b */
	swap(a, b) {
		const key = /** @type {number} */ (this.keys[a]);
		this.keys[a] = /** @type {number} */ (this.keys[b]);
		this.keys[b] = key;
		const id = /** @type {number} */ (this.ids[a]);
		this.ids[a] = /** @type {number} */ (this.ids[b]);
		this.ids[b] = id;
	}

	/** @param {number} key @param {number} id */
	push(key, id) {
		if (this.size === this.keys.length) {
			const keys = new Float64Array(this.keys.length * 2);
			keys.set(this.keys);
			const ids = new Uint32Array(keys.length);
			ids.set(this.ids);
			this.keys = keys;
			this.ids = ids;
		}
		let at = this.size++;
		this.keys[at] = key;
		this.ids[at] = id;
		while (at > 0) {
			const up = (at - 1) >> 1;
			if (!this.above(at, up)) break;
			this.swap(at, up);
			at = up;
		}
	}

	pop() {
		this.size--;
		if (this.size === 0) return;
		this.keys[0] = /** @type {number} */ (this.keys[this.size]);
		this.ids[0] = /** @type {number} */ (this.ids[this.size]);
		let at = 0;
		for (;;) {
			const left = at * 2 + 1;
			const right = left + 1;
			let top = at;
			if (left < this.size && this.above(left, top)) top = left;
			if (right < this.size && this.above(right, top)) top = right;
			if (top === at) return;
			this.swap(at, top);
			at = top;
		}
	}
}

/**
 * The farthest-point order of `count` points: the point nearest the middle of their box first,
 * then each time the point farthest from every point before it, the lower number first between
 * equal distances. Every leading share of the order then spreads evenly over the points. A grid
 * of the points and a heap of each point's distance to the ranked set keep it fast: a new point
 * can only bring nearer the points within the largest distance left, so it visits only the grid's
 * cells within that distance.
 *
 * @param {Float64Array | Float32Array} points Three values for each point.
 * @param {number} count
 * @returns {Uint32Array} The points' numbers in rank order.
 */
export function rankPoints(points, count) {
	const order = new Uint32Array(count);
	if (count === 0) return order;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < count; i++)
		for (let k = 0; k < 3; k++) {
			const v = /** @type {number} */ (points[i * 3 + k]);
			if (v < /** @type {number} */ (min[k])) min[k] = v;
			if (v > /** @type {number} */ (max[k])) max[k] = v;
		}
	const extent = max.map((v, k) => v - /** @type {number} */ (min[k]));
	const longest = Math.max(...extent);
	// Cells of about two points each, over the box with each side at least a thousandth of the
	// longest, so a flat set of points still spreads over cells.
	// The grid holds at most a few cells for each point, whatever the box's shape.
	const volume = extent.reduce((product, side) => product * Math.max(side, longest * 1e-3), 1);
	let cell = longest > 0 ? Math.cbrt((volume * 2) / count) : 1;
	const cellsAt = (/** @type {number} */ side) => Math.max(1, Math.ceil(side / cell));
	while (extent.reduce((product, side) => product * cellsAt(side), 1) > count * 4 + 64)
		cell *= 1.25;
	const cells = extent.map(cellsAt);
	const [nx, ny, nz] = /** @type {[number, number, number]} */ (cells);
	/** @param {number} value @param {number} axis */
	const cellOf = (value, axis) =>
		Math.max(
			0,
			Math.min(
				/** @type {number} */ (cells[axis]) - 1,
				Math.floor((value - /** @type {number} */ (min[axis])) / cell),
			),
		);
	// The points of each cell, as one list in cell order.
	const cellIndex = new Uint32Array(count);
	const starts = new Uint32Array(nx * ny * nz + 1);
	for (let i = 0; i < count; i++) {
		const c =
			(cellOf(/** @type {number} */ (points[i * 3 + 2]), 2) * ny +
				cellOf(/** @type {number} */ (points[i * 3 + 1]), 1)) *
				nx +
			cellOf(/** @type {number} */ (points[i * 3]), 0);
		cellIndex[i] = c;
		starts[c + 1] = /** @type {number} */ (starts[c + 1]) + 1;
	}
	for (let c = 0; c < nx * ny * nz; c++)
		starts[c + 1] = /** @type {number} */ (starts[c + 1]) + /** @type {number} */ (starts[c]);
	const filled = starts.slice(0, -1);
	const members = new Uint32Array(count);
	for (let i = 0; i < count; i++) {
		const c = /** @type {number} */ (cellIndex[i]);
		members[/** @type {number} */ (filled[c])] = i;
		filled[c] = /** @type {number} */ (filled[c]) + 1;
	}
	const centre = min.map((v, k) => (v + /** @type {number} */ (max[k])) / 2);
	let first = 0;
	let nearest = Infinity;
	for (let i = 0; i < count; i++) {
		const d = gap(points, i * 3, centre, 0);
		if (d < nearest) {
			nearest = d;
			first = i;
		}
	}
	const distance = new Float64Array(count).fill(Infinity);
	const ranked = new Uint8Array(count);
	const heap = new FarthestHeap(count * 4);
	/** Brings nearer each unranked point that point `q` lies nearer, within `reach2` squared. */
	const update = (/** @type {number} */ q, /** @type {number} */ reach2) => {
		const qx = /** @type {number} */ (points[q * 3]);
		const qy = /** @type {number} */ (points[q * 3 + 1]);
		const qz = /** @type {number} */ (points[q * 3 + 2]);
		/** @param {number} i */
		const visit = (i) => {
			if (ranked[i]) return;
			const dx = /** @type {number} */ (points[i * 3]) - qx;
			const dy = /** @type {number} */ (points[i * 3 + 1]) - qy;
			const dz = /** @type {number} */ (points[i * 3 + 2]) - qz;
			const d = dx * dx + dy * dy + dz * dz;
			if (d < /** @type {number} */ (distance[i])) {
				distance[i] = d;
				heap.push(d, i);
			}
		};
		if (!Number.isFinite(reach2)) {
			for (let i = 0; i < count; i++) visit(i);
			return;
		}
		const reach = Math.sqrt(reach2);
		const x0 = cellOf(qx - reach, 0);
		const x1 = cellOf(qx + reach, 0);
		const y0 = cellOf(qy - reach, 1);
		const y1 = cellOf(qy + reach, 1);
		const z0 = cellOf(qz - reach, 2);
		const z1 = cellOf(qz + reach, 2);
		for (let z = z0; z <= z1; z++)
			for (let y = y0; y <= y1; y++)
				for (let x = x0; x <= x1; x++) {
					const c = (z * ny + y) * nx + x;
					const end = /** @type {number} */ (starts[c + 1]);
					for (let at = /** @type {number} */ (starts[c]); at < end; at++)
						visit(/** @type {number} */ (members[at]));
				}
	};
	let current = first;
	let reach2 = Infinity;
	for (let r = 0; r < count; r++) {
		order[r] = current;
		ranked[current] = 1;
		distance[current] = 0;
		if (r === count - 1) break;
		update(current, reach2);
		while (heap.size > 0) {
			const id = /** @type {number} */ (heap.ids[0]);
			const key = /** @type {number} */ (heap.keys[0]);
			if (!ranked[id] && key === distance[id]) break;
			heap.pop();
		}
		current = /** @type {number} */ (heap.ids[0]);
		reach2 = /** @type {number} */ (heap.keys[0]);
		heap.pop();
	}
	return order;
}

/**
 * The least share of its cards that a crown keeps from its width alone: where a grown card stays
 * within {@link CARD_WIDTH_SHARE} of the crown's width, at most 1. The width is the middle of the
 * crown box's three sides, so a column takes its narrow width and a flat crown its wide one.
 *
 * @param {number} size The median card's size.
 * @param {number[]} extent The crown box's three sides.
 */
export function cardWidthFloor(size, extent) {
	const width = /** @type {number} */ ([...extent].sort((a, b) => a - b)[1]);
	if (!(width > 0)) return 1;
	const ratio = size / (CARD_WIDTH_SHARE * width);
	return Math.min(1, ratio * ratio);
}

/**
 * The box of a mesh's leaf-card vertices: the positions of vertices with a nonzero rank in the
 * vertex card record, skipping fixed pieces. Zeros when no vertex is a card.
 *
 * @param {ArrayLike<number>} positions Three values for each vertex.
 * @param {ArrayLike<number>} record Four values for each vertex: the card anchor in the units of
 *   its positions, then its card's rank. A rank above 0 marks a card vertex.
 * @returns {number[]} The three sides of the box.
 */
export function cardExtent(positions, record) {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	const count = Math.floor(Math.min(positions.length / 3, record.length / 4));
	for (let v = 0; v < count; v++) {
		const rank = /** @type {number} */ (record[v * 4 + 3]);
		if (!(rank > 0)) continue;
		for (let k = 0; k < 3; k++) {
			const value = /** @type {number} */ (positions[v * 3 + k]);
			const low = /** @type {number} */ (min[k]);
			const high = /** @type {number} */ (max[k]);
			if (value < low) min[k] = value;
			if (value > high) max[k] = value;
		}
	}
	return [0, 1, 2].map((k) => {
		const low = /** @type {number} */ (min[k]);
		const high = /** @type {number} */ (max[k]);
		return low <= high ? high - low : 0;
	});
}

/**
 * The least share of its cards that a crown keeps: {@link CARD_FLOOR}, or more where its median
 * card is wide against the crown, so that a grown card stays within {@link CARD_WIDTH_SHARE} of
 * the crown's width.
 *
 * @param {number} size The median card's size.
 * @param {number[]} extent The crown box's three sides.
 */
export function cardFloor(size, extent) {
	return Math.max(CARD_FLOOR, cardWidthFloor(size, extent));
}

/**
 * The area of triangle `t` of the mesh.
 *
 * @param {Float32Array} positions
 * @param {Uint32Array} indices
 * @param {number} t
 */
function triangleArea(positions, indices, t) {
	const a = /** @type {number} */ (indices[t * 3]);
	const b = /** @type {number} */ (indices[t * 3 + 1]);
	const c = /** @type {number} */ (indices[t * 3 + 2]);
	/** @param {number} v @param {number} k */
	const at = (v, k) => /** @type {number} */ (positions[v * 3 + k]);
	const ux = at(b, 0) - at(a, 0);
	const uy = at(b, 1) - at(a, 1);
	const uz = at(b, 2) - at(a, 2);
	const vx = at(c, 0) - at(a, 0);
	const vy = at(c, 1) - at(a, 1);
	const vz = at(c, 2) - at(a, 2);
	// Multiplication, addition and the square root round exactly as IEEE 754 says, so the areas,
	// and the shares that the file stores from them, come out the same on every machine.
	const x = uy * vz - uz * vy;
	const y = uz * vx - ux * vz;
	const z = ux * vy - uy * vx;
	return 0.5 * Math.sqrt(x * x + y * y + z * z);
}

/**
 * Plans the thinning of a mesh of leaf cards, or returns null for a mesh that does not thin: one
 * with fewer than {@link CARD_MIN} cards, or whose cards hold less than
 * {@link CARD_TRIANGLE_SHARE} of its triangles.
 *
 * @param {Float32Array} positions Three values for each vertex.
 * @param {Uint32Array} indices
 * @param {{ floor?: number }} [options] `floor` sets the mesh's least keep share in place of the
 *   share that its crown's shape gives. A caller's `floor` also bounds the lower levels that a
 *   far map or a mirror may pick.
 * @returns {CardPlan | null}
 */
export function planCards(positions, indices, options = {}) {
	const found = findCards(positions, indices);
	if (!found) return null;
	const { cards, fixed } = found;
	const triangles = indices.length / 3;
	if (cards.length < CARD_MIN || triangles - fixed.length < triangles * CARD_TRIANGLE_SHARE)
		return null;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (const card of cards)
		for (const v of card.vertices)
			for (let k = 0; k < 3; k++) {
				const value = /** @type {number} */ (positions[v * 3 + k]);
				if (value < /** @type {number} */ (min[k])) min[k] = value;
				if (value > /** @type {number} */ (max[k])) max[k] = value;
			}
	const extent = max.map((v, k) => v - /** @type {number} */ (min[k]));
	const centre = min.map((v, k) => (v + /** @type {number} */ (max[k])) / 2);
	const sizes = cards.map((card) => card.reach * Math.SQRT2).sort((a, b) => a - b);
	const size = /** @type {number} */ (sizes[sizes.length >> 1]);
	const shapeFloor = cardWidthFloor(size, extent);
	const floor = Math.min(1, Math.max(CARD_FLOOR, options.floor ?? shapeFloor));
	const widthFloor = options.floor === undefined ? Math.min(floor, shapeFloor) : floor;
	const middles = new Float64Array(cards.length * 3);
	for (const [i, card] of cards.entries()) middles.set(card.middle, i * 3);
	const order = rankPoints(middles, cards.length);

	// A card's share of the crown's card area, which its rank follows: the shader's cover rule
	// replaces the area of the cards that it drops, and a plant's cards differ in area. The areas
	// are three-dimensional, a proxy for the screen area from any view. The pieces that never drop,
	// such as a pine's needle mats, draw whole at every share, so the card area alone divides them.
	const areas = cards.map((card) =>
		card.triangles.reduce((sum, t) => sum + triangleArea(positions, indices, t), 0),
	);
	const totalArea = areas.reduce((sum, area) => sum + area, 0);

	const vertexCount = positions.length / 3;
	const record = new Float32Array(vertexCount * 4);
	for (let v = 0; v < vertexCount; v++) record.set(positions.subarray(v * 3, v * 3 + 3), v * 4);
	const growth = 1 / Math.sqrt(floor);
	const indexOut = new Uint32Array(indices.length);
	let at = 0;
	for (const t of fixed) {
		indexOut.set(indices.subarray(t * 3, t * 3 + 3), at);
		at += 3;
	}
	const fixedIndices = at;
	/** The index count after each card in rank order. */
	const ends = new Uint32Array(cards.length);
	/** The share of the crown's card area that the cards up to each rank cover. */
	const areaEnds = new Float64Array(cards.length);
	let cumulativeArea = 0;
	order.forEach((c, r) => {
		const card = /** @type {Card} */ (cards[c]);
		// Straight out from the crown's middle through the card's middle.
		const away = card.middle.map((v, k) => v - /** @type {number} */ (centre[k]));
		const depth = gap(away, 0, [0, 0, 0], 0);
		let anchor = card.middle;
		if (depth > 0) {
			const unit = away.map((v) => v / depth);
			const offset =
				growth > 1
					? Math.min(CARD_PULL * card.reach, depth / (growth - 1))
					: CARD_PULL * card.reach;
			anchor = /** @type {[number, number, number]} */ (
				card.middle.map((v, k) => v + /** @type {number} */ (unit[k]) * offset)
			);
		}
		// The rank is the card's place in the crown's card area, at its middle, kept under the
		// scale so that a 16-bit integer holds it whole. A crown of no measured area falls back to
		// its card count.
		const area = /** @type {number} */ (areas[c]);
		const rank =
			totalArea > 0
				? Math.min(CARD_RANK_SCALE - 1, ((cumulativeArea + area / 2) / totalArea) * CARD_RANK_SCALE)
				: Math.min(CARD_RANK_SCALE - 1, ((r + 0.5) / cards.length) * CARD_RANK_SCALE);
		cumulativeArea += area;
		areaEnds[r] = totalArea > 0 ? cumulativeArea / totalArea : (r + 1) / cards.length;
		for (const v of card.vertices) record.set([...anchor, rank], v * 4);
		for (const t of card.triangles) {
			indexOut.set(indices.subarray(t * 3, t * 3 + 3), at);
			at += 3;
		}
		ends[r] = at;
	});
	/** @type {{ share: number, indexCount: number }[]} */
	const levels = [];
	let last = indices.length;
	for (const share of CARD_SHARES) {
		const kept = Math.min(cards.length, Math.max(1, Math.ceil(share * cards.length - 1e-9)));
		// The share of the crown's card area that the level's leading cards cover, which its switch
		// follows: a level draws once the keep share falls to this share's shrink band.
		const areaShare = kept > 0 ? /** @type {number} */ (areaEnds[kept - 1]) : 0;
		// A level draws while the keep share stays at or below this, which the crown's width floor
		// must reach: the camera holds its floor, and a far map or mirror goes lower.
		if (((1 - CARD_BAND) * areaShare) / (CARD_MARGIN * CARD_MARGIN) < widthFloor) break;
		const indexCount = kept > 0 ? /** @type {number} */ (ends[kept - 1]) : fixedIndices;
		if (indexCount >= last) continue;
		levels.push({ share: areaShare, indexCount });
		last = indexCount;
	}
	return { record, indices: indexOut, levels, size, floor, widthFloor, cards: cards.length };
}
