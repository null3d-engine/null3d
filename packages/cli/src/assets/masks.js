// null3d assets masks: bakes the shared surface masks for a model's materials into RGBA8 linear
// textures. The channels are ambient occlusion in red, signed curvature in green (0.5 flat, above
// convex edges, below cavities), porosity in blue and lowness along the model's up axis in alpha
// (0 at the top of a mesh and 1 at its bottom). A manifest beside the images names each material's
// file and bounds. The engine's standard material reads the image in its occlusion map slot and
// evaluates the moss, dirt, rust and wear rules in the shader.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { readArguments, UsageError } from '../args.js';
import { writePng } from '../png.js';
import { counted, shownPath } from '../text.js';
import { areaCorners, vertexUvs, worldPositions } from './mesh-reader.js';
import { glTFIO, readModelToInspect } from './pipeline.js';

const DEFAULT_SIZE = 512;
const DEFAULT_POROSITY = 0.6;
const DEFAULT_CURVATURE = 0.8;

const OPTIONS = /** @type {const} */ ({
	size: { type: 'string', default: '512' },
	uv: { type: 'string', default: '0' },
	porosity: { type: 'string', default: '0.6' },
	curvature: { type: 'string', default: '0.8' },
	'edge-width': { type: 'string', default: '0.012' },
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli assets masks <model.glb> <output folder> [options]

Bakes the shared surface masks for each material of a glTF model into RGBA8 linear PNG images
and a JSON manifest beside them. The mask channels are ambient occlusion in red, signed curvature
in green (0.5 flat, above convex edges, below cavities), porosity in blue and lowness along the
model's up axis in alpha (0 at the top of a mesh and 1 at its bottom).

Options:
  --size <texels>       The mask's side, a power of two from 16 to 2048 (${DEFAULT_SIZE})
  --uv <0|1>            The texture coordinates that the model's materials use (0)
  --porosity <0..1>     The porosity the bake stores (${DEFAULT_POROSITY})
  --curvature <number>  How strongly a bent edge changes the stored curvature (${DEFAULT_CURVATURE})
  --edge-width <share>  The share of the map's side over which a sharp edge's wear fades (0.012)`;

/**
 * @typedef {object} MasksArgs
 * @property {string} model
 * @property {string} output
 * @property {number} size
 * @property {0 | 1} uv
 * @property {number} porosity
 * @property {number} curvature
 * @property {number} edgeWidth
 * @property {boolean} help
 */

/**
 * Parses the command's arguments, or throws a usage error.
 *
 * @param {readonly string[]} args
 * @returns {MasksArgs}
 */
export function parseMasksArgs(args) {
	const { values, positionals } = readArguments(args, OPTIONS, true);
	if (values.help)
		return {
			model: '',
			output: '',
			size: 512,
			uv: 0,
			porosity: 0.6,
			curvature: 0.8,
			edgeWidth: 0.012,
			help: true,
		};
	if (positionals.length !== 2)
		throw new UsageError(
			`it takes a model and an output folder, not ${counted(positionals.length, 'argument')}`,
		);
	const model = resolve(/** @type {string} */ (positionals[0]));
	const extension = extname(model).toLowerCase();
	if (extension !== '.glb' && extension !== '.gltf')
		throw new UsageError(`its model must be a .glb or .gltf file, not ${shownPath(model)}`);
	const size = Number(values.size);
	if (!Number.isInteger(size) || size < 16 || size > 2048 || (size & (size - 1)) !== 0)
		throw new UsageError(`--size takes a power of two from 16 to 2048, not "${values.size}"`);
	if (values.uv !== '0' && values.uv !== '1')
		throw new UsageError(`--uv takes 0 or 1, not "${values.uv}"`);
	const porosity = Number(values.porosity);
	if (!Number.isFinite(porosity) || porosity < 0 || porosity > 1)
		throw new UsageError(`--porosity takes a number from 0 to 1, not "${values.porosity}"`);
	const curvature = Number(values.curvature);
	if (!Number.isFinite(curvature) || curvature <= 0)
		throw new UsageError(`--curvature takes a number above 0, not "${values.curvature}"`);
	const edgeWidth = Number(values['edge-width']);
	if (!Number.isFinite(edgeWidth) || edgeWidth <= 0 || edgeWidth > 0.25)
		throw new UsageError(
			`--edge-width takes a number above 0 and up to 0.25, not "${values['edge-width']}"`,
		);
	return {
		model,
		output: resolve(/** @type {string} */ (positionals[1])),
		size,
		uv: /** @type {0 | 1} */ (Number(values.uv)),
		porosity,
		curvature,
		edgeWidth,
		help: false,
	};
}

/**
 * The key of a welded position, to the nearest tenth of a millimetre.
 *
 * @param {ArrayLike<number>} positions
 * @param {number} at
 * @returns {string}
 */
function weldKey(positions, at) {
	return `${Math.round((positions[at] ?? 0) * 10000)},${Math.round((positions[at + 1] ?? 0) * 10000)},${Math.round((positions[at + 2] ?? 0) * 10000)}`;
}

/**
 * Signed curvature at each vertex of a primitive, mapped from 0.5 flat to 0 convex and 1 cavity,
 * scaled by `gain`. Vertices at one place are welded, so hard edges read as bends and flat faces
 * read flat.
 *
 * @param {import('@gltf-transform/core').Primitive} primitive
 * @param {number[]} matrix
 * @param {number} gain
 * @returns {Float32Array}
 */
export function vertexCurvature(primitive, matrix, gain) {
	const positions = worldPositions(primitive, matrix);
	const corners = areaCorners(primitive);
	const count = (positions?.length ?? 0) / 3;
	const values = new Float32Array(count).fill(0.5);
	if (!positions || count === 0) return values;
	const ids = new Uint32Array(count);
	/** @type {Map<string, number>} */
	const byKey = new Map();
	/** @type {{id: number, position: [number, number, number], normal: [number, number, number], faces: [number, number, number][], neighbours: Set<number>}[]} */
	const welds = [];
	for (let v = 0; v < count; v++) {
		const key = weldKey(positions, v * 3);
		let id = byKey.get(key);
		if (id === undefined) {
			id = welds.length;
			byKey.set(key, id);
			welds.push({
				id,
				position: [positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0],
				normal: /** @type {[number, number, number]} */ ([0, 0, 0]),
				faces: [],
				neighbours: new Set(),
			});
		}
		ids[v] = id;
	}
	for (let t = 0; t + 2 < corners.length; t += 3) {
		const [a, b, c] = [corners[t] ?? 0, corners[t + 1] ?? 0, corners[t + 2] ?? 0];
		const [va, vb, vc] = [ids[a] ?? 0, ids[b] ?? 0, ids[c] ?? 0];
		if (va === vb || vb === vc || va === vc) continue;
		const [wa, wb, wc] = [welds[va], welds[vb], welds[vc]];
		if (!wa || !wb || !wc) continue;
		wa.neighbours.add(wb.id);
		wb.neighbours.add(wa.id);
		wb.neighbours.add(wc.id);
		wc.neighbours.add(wb.id);
		wc.neighbours.add(wa.id);
		wa.neighbours.add(wc.id);
		const ax = wb.position[0] - wa.position[0];
		const ay = wb.position[1] - wa.position[1];
		const az = wb.position[2] - wa.position[2];
		const bx = wc.position[0] - wa.position[0];
		const by = wc.position[1] - wa.position[1];
		const bz = wc.position[2] - wa.position[2];
		const nx = ay * bz - az * by;
		const ny = az * bx - ax * bz;
		const nz = ax * by - ay * bx;
		const length = Math.hypot(nx, ny, nz) || 1;
		for (const w of [wa, wb, wc]) {
			w.normal[0] = (w.normal[0] ?? 0) + nx;
			w.normal[1] = (w.normal[1] ?? 0) + ny;
			w.normal[2] = (w.normal[2] ?? 0) + nz;
			w.faces.push(
				/** @type {[number, number, number]} */ ([nx / length, ny / length, nz / length]),
			);
		}
	}
	const curvatureOf = new Float32Array(welds.length).fill(0.5);
	for (let id = 0; id < welds.length; id++) {
		const w = welds[id];
		if (!w) continue;
		const length = Math.hypot(w.normal[0], w.normal[1], w.normal[2]);
		if (length <= 0 || w.neighbours.size === 0) continue;
		const n = /** @type {[number, number, number]} */ ([
			w.normal[0] / length,
			w.normal[1] / length,
			w.normal[2] / length,
		]);
		// A sharp vertex belongs to hard edges, whose wear the edge pass bakes; its smooth
		// curvature stays flat so it does not spill over a whole flat face.
		if (w.faces.some((face) => face[0] * n[0] + face[1] * n[1] + face[2] * n[2] < 0.75)) continue;
		/** @type {[number, number, number]} */
		const mid = [0, 0, 0];
		let span = 0;
		for (const other of w.neighbours) {
			const q = welds[other];
			if (!q) continue;
			for (let k = 0; k < 3; k++) mid[k] = (mid[k] ?? 0) + (q.position[k] ?? 0);
			span += Math.hypot(
				(q.position[0] ?? 0) - (w.position[0] ?? 0),
				(q.position[1] ?? 0) - (w.position[1] ?? 0),
				(q.position[2] ?? 0) - (w.position[2] ?? 0),
			);
		}
		const size = w.neighbours.size;
		const off =
			((mid[0] / size - w.position[0]) * n[0] +
				(mid[1] / size - w.position[1]) * n[1] +
				(mid[2] / size - w.position[2]) * n[2]) /
			(span / size);
		curvatureOf[id] = Math.min(1, Math.max(0, 0.5 - gain * off));
	}
	for (let v = 0; v < count; v++) values[v] = curvatureOf[ids[v] ?? 0] ?? 0.5;
	return values;
}

/**
 * The byte that stores a value from 0 to 1.
 *
 * @param {number} value
 * @returns {number}
 */
const byte = (value) => Math.round(Math.min(1, Math.max(0, value)) * 255);

/**
 * The barycentric weights of a point in a triangle, or undefined outside it.
 *
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @param {number} cx
 * @param {number} cy
 * @param {number} px
 * @param {number} py
 * @returns {[number, number, number] | undefined}
 */
function inside(ax, ay, bx, by, cx, cy, px, py) {
	const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
	if (Math.abs(d) < 1e-12) return undefined;
	const wa = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d;
	const wb = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
	const wc = 1 - wa - wb;
	const slack = 1e-6;
	if (wa < -slack || wb < -slack || wc < -slack) return undefined;
	return [wa, wb, wc];
}

/**
 * Fills the texels that no triangle covered with the value of their nearest covered texel, so a
 * mip level never averages a gap's zeros into an island. A map with no covered texel takes neutral
 * values: open occlusion, flat curvature, the chosen porosity and middle lowness.
 *
 * @param {Uint8Array} data
 * @param {Uint8Array} covered
 * @param {number} size
 * @param {number} porosity
 */
function fillMasks(data, covered, size, porosity) {
	const count = size * size;
	const have = new Uint8Array(covered);
	/** @type {Int32Array} */
	const queue = new Int32Array(count);
	let tail = 0;
	for (let at = 0; at < count; at++) if (have[at]) queue[tail++] = at;
	if (tail === 0) {
		for (let at = 0; at < count; at++) {
			const pixel = at * 4;
			data[pixel] = 255;
			data[pixel + 1] = 128;
			data[pixel + 2] = byte(porosity);
			data[pixel + 3] = 128;
		}
		return;
	}
	for (let head = 0; head < tail; head++) {
		const at = queue[head] ?? 0;
		const x = at % size;
		const y = (at - x) / size;
		for (const near of [
			x > 0 ? at - 1 : -1,
			x + 1 < size ? at + 1 : -1,
			y > 0 ? at - size : -1,
			y + 1 < size ? at + size : -1,
		]) {
			if (near < 0 || have[near]) continue;
			for (let c = 0; c < 4; c++) data[near * 4 + c] = data[at * 4 + c] ?? 0;
			have[near] = 1;
			queue[tail++] = near;
		}
	}
}

/**
 * The mask images of a model's materials, as RGBA8 linear pixels and their material bounds.
 *
 * @param {import('@gltf-transform/core').Document} doc
 * @param {{ size: number; uv?: 0 | 1; porosity?: number; curvature?: number; edgeWidth?: number }} options
 * @returns {{ index: number; name: string; width: number; height: number; data: Uint8Array; bounds: [number, number]; texels: number }[]}
 */
export function bakeMasks(doc, options) {
	const size = options.size;
	const uvSlot = options.uv ?? 0;
	const porosity = options.porosity ?? DEFAULT_POROSITY;
	const curvatureStrength = options.curvature ?? DEFAULT_CURVATURE;
	const edgeWidth = options.edgeWidth ?? 0.012;
	const materials = doc.getRoot().listMaterials();
	/** @type {{ index: number; material: import('@gltf-transform/core').Material | null; primitive: import('@gltf-transform/core').Primitive; matrix: number[]; uv: Float32Array; positions: Float32Array }[]} */
	const drawn = [];
	const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
	/** @param {import('@gltf-transform/core').Node} node @param {number[]} parent */
	const visit = (node, parent) => {
		const matrix = multiply(parent, node.getMatrix());
		const mesh = node.getMesh();
		if (mesh)
			for (const primitive of mesh.listPrimitives()) {
				const material = primitive.getMaterial();
				const uv = vertexUvs(primitive, uvSlot);
				const positions = worldPositions(primitive, matrix);
				if (!uv || !positions) continue;
				drawn.push({
					index: material ? materials.indexOf(material) : -1,
					material,
					primitive,
					matrix,
					uv,
					positions,
				});
			}
		for (const child of node.listChildren()) visit(child, matrix);
	};
	for (const scene of doc.getRoot().listScenes())
		for (const node of scene.listChildren()) visit(node, identity);
	if (drawn.length === 0) return [];
	let minY = Infinity;
	let maxY = -Infinity;
	for (const { positions } of drawn)
		for (let at = 1; at < positions.length; at += 3) {
			minY = Math.min(minY, positions[at] ?? 0);
			maxY = Math.max(maxY, positions[at] ?? 0);
		}
	// One geometric edge table for the whole model, so a sharp edge between two materials or
	// primitives still wears on both sides.
	/** @type {Map<string, {prim: number, tri: number, normal: [number, number, number], third: [number, number, number]}[]>} */
	const edges = new Map();
	/** @type {{key: string[], corners: Uint32Array | number[]}[]} */
	const keysOf = [];
	for (let pi = 0; pi < drawn.length; pi++) {
		const item = drawn[pi];
		if (!item) continue;
		const { primitive, positions } = item;
		const corners = areaCorners(primitive);
		const keys = [];
		for (let v = 0; v < positions.length / 3; v++) keys.push(weldKey(positions, v * 3));
		keysOf.push({ key: keys, corners });
		/** @param {number} v @returns {[number, number, number]} */
		const p = (v) => [positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0];
		for (let t = 0; t + 2 < corners.length; t += 3) {
			const [a, b, c] = [corners[t] ?? 0, corners[t + 1] ?? 0, corners[t + 2] ?? 0];
			const [pa, pb, pc] = [p(a), p(b), p(c)];
			const ax = pb[0] - pa[0];
			const ay = pb[1] - pa[1];
			const az = pb[2] - pa[2];
			const bx = pc[0] - pa[0];
			const by = pc[1] - pa[1];
			const bz = pc[2] - pa[2];
			const nx = ay * bz - az * by;
			const ny = az * bx - ax * bz;
			const nz = ax * by - ay * bx;
			const length = Math.hypot(nx, ny, nz);
			if (length < 1e-12) continue;
			const normal = /** @type {[number, number, number]} */ ([
				nx / length,
				ny / length,
				nz / length,
			]);
			const tri = t / 3;
			/** @type {[number, number, [number, number, number]][]} */
			const sides = [
				[a, b, pc],
				[b, c, pa],
				[c, a, pb],
			];
			for (const [u, v, other] of sides) {
				const ku = keys[u] ?? '';
				const kv = keys[v] ?? '';
				const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
				let list = edges.get(key);
				if (!list) {
					list = [];
					edges.set(key, list);
				}
				list.push({ prim: pi, tri, normal, third: other });
			}
		}
	}
	/** @type {Map<number, { material: import('@gltf-transform/core').Material | null; primitives: { pi: number; primitive: import('@gltf-transform/core').Primitive; matrix: number[]; uv: Float32Array; positions: Float32Array }[] }>} */
	const buckets = new Map();
	for (let pi = 0; pi < drawn.length; pi++) {
		const item = drawn[pi];
		if (!item) continue;
		let bucket = buckets.get(item.index);
		if (!bucket) {
			bucket = { material: item.material, primitives: [] };
			buckets.set(item.index, bucket);
		}
		bucket.primitives.push({ pi, ...item });
	}
	/** @type {{ index: number; name: string; width: number; height: number; data: Uint8Array; bounds: [number, number]; texels: number }[]} */
	const results = [];
	const range = maxY - minY;
	const radius = Math.max(1, size * edgeWidth);
	for (const [index, bucket] of [...buckets].sort((a, b) => a[0] - b[0])) {
		const data = new Uint8Array(size * size * 4);
		const covered = new Uint8Array(size * size);
		const curvature = new Float32Array(size * size).fill(0.5);
		const height = new Float32Array(size * size);
		for (const { pi, primitive, matrix, uv, positions } of bucket.primitives) {
			const entry = keysOf[pi];
			if (!entry) continue;
			const { key: keys, corners } = entry;
			const vertexCurve = vertexCurvature(primitive, matrix, curvatureStrength);
			/** @param {number} v @returns {[number, number, number]} */
			const posOf = (v) => [
				positions[v * 3] ?? 0,
				positions[v * 3 + 1] ?? 0,
				positions[v * 3 + 2] ?? 0,
			];
			for (let t = 0; t + 2 < corners.length; t += 3) {
				const [a, b, c] = [corners[t] ?? 0, corners[t + 1] ?? 0, corners[t + 2] ?? 0];
				const [ax, ay, bx, by, cx, cy] = [
					uv[a * 2] ?? 0,
					uv[a * 2 + 1] ?? 0,
					uv[b * 2] ?? 0,
					uv[b * 2 + 1] ?? 0,
					uv[c * 2] ?? 0,
					uv[c * 2 + 1] ?? 0,
				];
				const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx) * size - 1));
				const maxX = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx) * size + 1));
				const minV = Math.max(0, Math.floor(Math.min(ay, by, cy) * size - 1));
				const maxV = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy) * size + 1));
				for (let y = minV; y <= maxV; y++)
					for (let x = minX; x <= maxX; x++) {
						const weights = inside(ax, ay, bx, by, cx, cy, (x + 0.5) / size, (y + 0.5) / size);
						if (!weights) continue;
						const [wa, wb, wc] = weights;
						const at = y * size + x;
						curvature[at] =
							wa * (vertexCurve[a] ?? 0.5) +
							wb * (vertexCurve[b] ?? 0.5) +
							wc * (vertexCurve[c] ?? 0.5);
						height[at] =
							wa * (positions[a * 3 + 1] ?? 0) +
							wb * (positions[b * 3 + 1] ?? 0) +
							wc * (positions[c * 3 + 1] ?? 0);
						covered[at] = 1;
					}
				// Sharp edges: wear along convex edges and dirt in concave ones, fading inward.
				/** @type {[number, number][]} */
				const sharpSides = [
					[a, b],
					[b, c],
					[c, a],
				];
				for (const [u, v] of sharpSides) {
					const ku = keys[u] ?? '';
					const kv = keys[v] ?? '';
					const key = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`;
					const list = edges.get(key);
					if (!list) continue;
					const currentNormal = triangleNormal(posOf(a), posOf(b), posOf(c));
					if (!currentNormal) continue;
					let sharpest;
					let bestAngle = 0.436;
					for (const face of list) {
						if (face.prim === pi && face.tri === t / 3) continue;
						const cosine = Math.min(
							1,
							Math.max(
								-1,
								currentNormal[0] * face.normal[0] +
									currentNormal[1] * face.normal[1] +
									currentNormal[2] * face.normal[2],
							),
						);
						const angle = Math.acos(cosine);
						if (angle > bestAngle) {
							bestAngle = angle;
							sharpest = face;
						}
					}
					if (!sharpest) continue;
					const pu = posOf(u);
					const pv = posOf(v);
					/** @type {[number, number, number]} */
					const mid = [(pu[0] + pv[0]) / 2, (pu[1] + pv[1]) / 2, (pu[2] + pv[2]) / 2];
					const third = sharpest.third;
					const convex =
						currentNormal[0] * (third[0] - mid[0]) +
							currentNormal[1] * (third[1] - mid[1]) +
							currentNormal[2] * (third[2] - mid[2]) <
						0;
					const strength = Math.min(1, bestAngle / (Math.PI / 2));
					const [ux, uy, vx, vy] = [
						uv[u * 2] ?? 0,
						uv[u * 2 + 1] ?? 0,
						uv[v * 2] ?? 0,
						uv[v * 2 + 1] ?? 0,
					];
					const ex = (vx - ux) * size;
					const ey = (vy - uy) * size;
					const len2 = ex * ex + ey * ey;
					if (len2 < 1e-12) continue;
					const minX = Math.max(0, Math.floor(Math.min(ux, vx) * size - radius - 1));
					const maxX = Math.min(size - 1, Math.ceil(Math.max(ux, vx) * size + radius + 1));
					const minV = Math.max(0, Math.floor(Math.min(uy, vy) * size - radius - 1));
					const maxV = Math.min(size - 1, Math.ceil(Math.max(uy, vy) * size + radius + 1));
					for (let y = minV; y <= maxV; y++)
						for (let x = minX; x <= maxX; x++) {
							const at = y * size + x;
							if (!covered[at]) continue;
							const px = x + 0.5 - ux * size;
							const py = y + 0.5 - uy * size;
							const along = Math.min(1, Math.max(0, (px * ex + py * ey) / len2));
							const dist = Math.hypot(px - along * ex, py - along * ey);
							if (dist > radius) continue;
							const fade = (1 - dist / radius) ** 2 * strength * 0.5;
							const current = curvature[at] ?? 0.5;
							if (convex) curvature[at] = Math.min(1, Math.max(current, 0.5 + fade));
							else curvature[at] = Math.max(0, Math.min(current, 0.5 - fade));
						}
				}
			}
		}
		for (let at = 0; at < size * size; at++) {
			if (!covered[at]) continue;
			const cur = curvature[at] ?? 0.5;
			const lowness = range > 1e-6 ? (maxY - (height[at] ?? 0)) / range : 0.5;
			const cavity = Math.max(0, 0.5 - cur) * 2;
			const occlusion = Math.max(0, 1 - 0.6 * cavity);
			const pixel = at * 4;
			data[pixel] = byte(occlusion);
			data[pixel + 1] = byte(cur);
			data[pixel + 2] = byte(porosity);
			data[pixel + 3] = byte(lowness);
		}
		fillMasks(data, covered, size, porosity);
		const name = bucket.material?.getName() || `material_${index < 0 ? 0 : index}`;
		results.push({
			index,
			name,
			width: size,
			height: size,
			data,
			bounds: /** @type {[number, number]} */ ([minY, maxY]),
			texels: covered.reduce((sum, value) => sum + value, 0),
		});
	}
	return results;
}

/**
 * The unit normal of a triangle, or undefined when it has no area.
 *
 * @param {[number, number, number]} a
 * @param {[number, number, number]} b
 * @param {[number, number, number]} c
 * @returns {[number, number, number] | undefined}
 */
function triangleNormal(a, b, c) {
	const ax = b[0] - a[0];
	const ay = b[1] - a[1];
	const az = b[2] - a[2];
	const bx = c[0] - a[0];
	const by = c[1] - a[1];
	const bz = c[2] - a[2];
	const nx = ay * bz - az * by;
	const ny = az * bx - ax * bz;
	const nz = ax * by - ay * bx;
	const length = Math.hypot(nx, ny, nz);
	return length < 1e-12 ? undefined : [nx / length, ny / length, nz / length];
}

/**
 * The product of two column-major 4 by 4 matrices.
 *
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number[]}
 */
function multiply(a, b) {
	const out = new Array(16).fill(0);
	for (let c = 0; c < 4; c++)
		for (let r = 0; r < 4; r++) {
			let sum = 0;
			for (let k = 0; k < 4; k++) sum += (a[k * 4 + r] ?? 0) * (b[c * 4 + k] ?? 0);
			out[c * 4 + r] = sum;
		}
	return out;
}

/**
 * Runs the command, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const parsed = parseMasksArgs(args);
	if (parsed.help) {
		console.log(HELP);
		return 0;
	}
	const io = await glTFIO();
	const doc = await readModelToInspect(io, parsed.model);
	const start = performance.now();
	const baked = bakeMasks(doc, parsed);
	if (baked.length === 0) {
		console.error(`${shownPath(parsed.model)}: no material has triangles with texture coordinates`);
		return 1;
	}
	mkdirSync(parsed.output, { recursive: true });
	const stem = basename(parsed.model, extname(parsed.model));
	/** @type {{ version: number; size: number; channels: { red: string; green: string; blue: string; alpha: string }; options: { uv: number; porosity: number; curvature: number; edgeWidth: number }; materials: { index: number; name: string; file: string; bounds: [number, number]; sha256: string }[] }} */
	const manifest = {
		version: 1,
		size: parsed.size,
		channels: { red: 'occlusion', green: 'curvature', blue: 'porosity', alpha: 'lowness' },
		options: {
			uv: parsed.uv,
			porosity: parsed.porosity,
			curvature: parsed.curvature,
			edgeWidth: parsed.edgeWidth,
		},
		materials: [],
	};
	for (const material of baked) {
		const file = `${stem}_material_${material.index < 0 ? 'default' : material.index}_masks.png`;
		writePng(join(parsed.output, file), {
			width: material.width,
			height: material.height,
			data: material.data,
		});
		manifest.materials.push({
			index: material.index,
			name: material.name,
			file,
			bounds: material.bounds,
			sha256: createHash('sha256').update(material.data).digest('hex'),
		});
		console.log(
			`${shownPath(parsed.model)} material ${material.index} (${material.name}): ${material.width} x ${material.height}, ${material.texels} texels covered, ${file}`,
		);
	}
	const manifestPath = join(parsed.output, `${stem}_masks.json`);
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	console.log(
		`wrote ${baked.length} mask image(s) and ${shownPath(manifestPath)} in ${((performance.now() - start) / 1000).toFixed(1)} s`,
	);
	return 0;
}
