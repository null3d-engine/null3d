// Leaf cards that thin with distance, after Cook, Halstead, Planck and Ryu's stochastic
// simplification of aggregate detail (SIGGRAPH 2007). Each card of a crown takes a fixed rank, in an
// order whose every prefix spreads evenly over the crown. Past a distance, a copy draws only the
// cards whose rank lies under a share that falls with distance: the others shrink to their middles,
// and the kept ones grow about theirs, so the crown keeps its cover with the same cards in the same
// places. The mesh holds its cards sorted by rank, so each lower level is a prefix of its triangles
// that switches in where the material has shrunk every card past the prefix to nothing.
import { type MeshLevel, readMeshArrays, type SketchContext } from '@null3d/engine';
import type { Part } from './blender-models';
import type { ThinSettings } from './sway';

/** How a crown thins. */
export interface ThinOptions {
	/** The pixels that a card spans, on a 1,080-pixel-high frame at a 45 degree view, past which the crown thins. */
	readonly pixels?: number;
	/** The least share of the cards that draws. */
	readonly floor?: number;
	/** The share of the kept cards over whose ranks a card shrinks away. */
	readonly band?: number;
	/** The shares of the cards that the lower levels keep, from the most down. */
	readonly prefixes?: readonly number[];
	/** How far a grown card moves in so its outer edge stays put, from 0 for none to 1 in full. */
	readonly pull?: number;
}

/** The angle of one pixel on a 1,080-pixel-high frame at a 45 degree view, in radians. */
const PIXEL = (2 * Math.tan(Math.PI / 8)) / 1080;

/** How far past the distance at which its last card has shrunk away a prefix level switches in. */
const LEVEL_MARGIN = 1.03;

/** A crown of cards sorted by rank, with its lower levels and the material's thinning. */
export interface ThinnedLeaves {
	readonly part: Part;
	readonly thin: ThinSettings;
	/** The cards, and the distance in the mesh's own units at which each level switches in. */
	readonly cards: number;
	readonly levels: readonly { readonly share: number; readonly distance: number }[];
	/** The median card's side, in the mesh's own units. */
	readonly cardSize: number;
}

/**
 * Sorts a part's leaf cards by rank and gives it prefix levels, from the mesh that the file loaded.
 * A card is a connected piece of the mesh. Its middle is the mean of its vertices, and its rank
 * comes from farthest-point order over the middles, scaled into meters by the part's node, so
 * every prefix of the order spreads evenly over the crown.
 */
export function thinLeaves(
	{ geometry }: SketchContext,
	part: Part,
	{
		pixels = 12,
		floor = 1 / 16,
		band = 0.3,
		prefixes = [0.7, 0.5, 0.35, 0.25, 0.18, 0.125, 0.09],
		pull = 0.5,
	}: ThinOptions = {},
): ThinnedLeaves {
	const read = readMeshArrays(part.mesh);
	const { positions, indices } = read;
	const vertices = positions.length / 3;
	// The cards: the connected pieces of the triangles.
	const parent = new Int32Array(vertices).map((_, k) => k);
	const root = (k: number): number => {
		let at = k;
		while (parent[at] !== at) {
			parent[at] = parent[parent[at] as number] as number;
			at = parent[at] as number;
		}
		return at;
	};
	for (let t = 0; t < indices.length; t += 3) {
		const a = root(indices[t] as number);
		for (let c = 1; c < 3; c++) {
			const b = root(indices[t + c] as number);
			if (a !== b) parent[b] = a;
		}
	}
	const cardOf = new Int32Array(vertices).fill(-1);
	const roots = new Map<number, number>();
	for (let v = 0; v < vertices; v++) {
		const r = root(v);
		let card = roots.get(r);
		if (card === undefined) {
			card = roots.size;
			roots.set(r, card);
		}
		cardOf[v] = card;
	}
	const cards = roots.size;
	const middles = new Float64Array(cards * 3);
	const counts = new Uint32Array(cards);
	for (let v = 0; v < vertices; v++) {
		const card = cardOf[v] as number;
		counts[card] = (counts[card] as number) + 1;
		for (let c = 0; c < 3; c++)
			middles[card * 3 + c] = (middles[card * 3 + c] as number) + (positions[v * 3 + c] as number);
	}
	for (let card = 0; card < cards; card++)
		for (let c = 0; c < 3; c++)
			middles[card * 3 + c] = (middles[card * 3 + c] as number) / (counts[card] as number);
	// Each card's reach from its middle, for its side.
	const reach = new Float64Array(cards);
	for (let v = 0; v < vertices; v++) {
		const card = cardOf[v] as number;
		const d = Math.hypot(
			(positions[v * 3] as number) - (middles[card * 3] as number),
			(positions[v * 3 + 1] as number) - (middles[card * 3 + 1] as number),
			(positions[v * 3 + 2] as number) - (middles[card * 3 + 2] as number),
		);
		if (d > (reach[card] as number)) reach[card] = d;
	}
	const sides = Array.from(reach, (r) => r * Math.SQRT2).sort((a, b) => a - b);
	const cardSize = sides[Math.floor(sides.length / 2)] as number;
	// The rank order: farthest-point order over the middles, in meters.
	const [sx, sy, sz] = part.scale;
	const px = new Float64Array(cards);
	const py = new Float64Array(cards);
	const pz = new Float64Array(cards);
	for (let card = 0; card < cards; card++) {
		px[card] = (middles[card * 3] as number) * sx;
		py[card] = (middles[card * 3 + 1] as number) * sy;
		pz[card] = (middles[card * 3 + 2] as number) * sz;
	}
	const order = new Int32Array(cards);
	const near = new Float64Array(cards).fill(Number.POSITIVE_INFINITY);
	const taken = new Uint8Array(cards);
	let next = 0;
	for (let k = 0; k < cards; k++) {
		order[k] = next;
		taken[next] = 1;
		const [x, y, z] = [px[next] as number, py[next] as number, pz[next] as number];
		let far = -1;
		let farthest = -1;
		for (let card = 0; card < cards; card++) {
			if (taken[card]) continue;
			const d =
				((px[card] as number) - x) ** 2 +
				((py[card] as number) - y) ** 2 +
				((pz[card] as number) - z) ** 2;
			if (d < (near[card] as number)) near[card] = d;
			if ((near[card] as number) > far) {
				far = near[card] as number;
				farthest = card;
			}
		}
		next = farthest;
	}
	// Each card's vertices and triangles, in rank order.
	const cardVertices: number[][] = Array.from({ length: cards }, () => []);
	for (let v = 0; v < vertices; v++) cardVertices[cardOf[v] as number]?.push(v);
	const cardTriangles: number[][] = Array.from({ length: cards }, () => []);
	for (let t = 0; t < indices.length; t += 3)
		cardTriangles[cardOf[indices[t] as number] as number]?.push(t);
	const newIndex = new Uint32Array(vertices);
	const from = new Uint32Array(vertices);
	const rankOf = new Float32Array(vertices);
	let placed = 0;
	for (let k = 0; k < cards; k++) {
		const card = order[k] as number;
		for (const v of cardVertices[card] as number[]) {
			newIndex[v] = placed;
			from[placed] = v;
			rankOf[placed] = (k + 0.5) / cards;
			placed++;
		}
	}
	const pick = (values: Float32Array | undefined, size: number): Float32Array | undefined => {
		if (!values) return undefined;
		const out = new Float32Array(vertices * size);
		for (let v = 0; v < vertices; v++)
			out.set(
				values.subarray((from[v] as number) * size, (from[v] as number) * size + size),
				v * size,
			);
		return out;
	};
	const targets = new Float32Array(vertices * 4);
	for (let v = 0; v < vertices; v++) {
		const card = cardOf[from[v] as number] as number;
		targets[v * 4] = middles[card * 3] as number;
		targets[v * 4 + 1] = middles[card * 3 + 1] as number;
		targets[v * 4 + 2] = middles[card * 3 + 2] as number;
		targets[v * 4 + 3] = rankOf[v] as number;
	}
	// The triangles in rank order, and the count of them before each rank, so each lower level is a
	// prefix of the same list.
	const sorted = new Uint32Array(indices.length);
	const trianglesBefore = new Uint32Array(cards + 1);
	let corner = 0;
	for (let k = 0; k < cards; k++) {
		trianglesBefore[k] = corner / 3;
		for (const t of cardTriangles[order[k] as number] as number[])
			for (let c = 0; c < 3; c++) sorted[corner++] = newIndex[indices[t + c] as number] as number;
	}
	trianglesBefore[cards] = corner / 3;
	const normals = pick(read.normals, 3);
	const uvs = pick(read.uvs, 2);
	const uvs1 = pick(read.uvs1, 2);
	const colors = pick(read.colors, 4);
	const mesh = geometry.fromArrays({
		positions: pick(positions, 3) as Float32Array,
		...(normals && { normals }),
		...(uvs && { uvs }),
		...(uvs1 && { uvs1 }),
		...(colors && { colors }),
		targets,
		indices: sorted,
		levels: false,
	});
	const start = cardSize / (pixels * PIXEL);
	const levels: { share: number; distance: number }[] = [];
	const meshLevels: MeshLevel[] = [];
	for (const share of prefixes) {
		const safe = share * (1 - band);
		if (safe < floor) break;
		const kept = Math.ceil(share * cards);
		const level = geometry.fromLevel(
			mesh,
			sorted.subarray(0, (trianglesBefore[kept] as number) * 3),
		);
		if (!level)
			throw new Error(`${part.name}: the engine would not share the cards' vertices with a level`);
		const distance = (start / Math.sqrt(safe)) * LEVEL_MARGIN;
		levels.push({ share, distance });
		meshLevels.push({ mesh: level, distance, fade: false });
	}
	if (meshLevels.length > 0) mesh.setLevels(meshLevels, { fade: false });
	return {
		part: { ...part, mesh, levelMaps: [] },
		thin: {
			start,
			floor,
			band,
			center: [...mesh.center] as [number, number, number],
			radius: mesh.radius,
			cardReach: cardSize / Math.SQRT2,
			pull,
		},
		cards,
		levels,
		cardSize,
	};
}
