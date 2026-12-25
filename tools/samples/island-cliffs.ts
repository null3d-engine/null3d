// Builds the broken rock that skins the island's steep cuts, for the sample-assets repository. The
// scene's own code says where the rock lies and how its beds break, and this script writes it as one
// binary glTF file: a node for each square tile of ground, with coarser forms for the distance. Every
// form uses the points of the finest one, so the file stores each point once. The asset tool then
// compresses it.
//
//   bun --conditions=null3d-source tools/samples/island-cliffs.ts <output folder>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packGenerated, writeGlb } from './blender/build';

// The simplifier is the asset tool's own, which its package holds.
const { MeshoptSimplifier } = createRequire(
	new URL('../../packages/cli/package.json', import.meta.url),
)('meshoptimizer') as typeof import('../../packages/cli/node_modules/meshoptimizer');

/** One tile of the rock's skin, as the scene shapes it. */
interface Patch {
	readonly positions: Float32Array;
	readonly normals: Float32Array;
	readonly colors: Float32Array;
	readonly indices: Uint32Array;
}

// The scene is code for a page, whose types this script does without, so it loads by its path.
const scene = (file: string) =>
	import(new URL(`../../examples/showcase/island/${file}.ts`, import.meta.url).href);
const { cliffPatches } = (await scene('cliff-shape')) as {
	cliffPatches(walled: unknown): Patch[];
};
const { onRetainingWall } = (await scene('town')) as { onRetainingWall(): unknown };

const NAME = 'cliffs';
/** How far each form may stand off the rock's full shape, in meters, the finest first. */
const ERRORS = [0.12, 0.45] as const;
const FLOAT = 5126;
const UNSIGNED = 5125;

/** Collects typed arrays into one binary chunk, each with its view and accessor. */
function store() {
	const chunks: Uint8Array[] = [];
	const [bufferViews, accessors] = [[] as object[], [] as object[]];
	let length = 0;
	const add = (data: Float32Array | Uint32Array, type: 'SCALAR' | 'VEC3', bounds?: object) => {
		const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
		chunks.push(bytes);
		length += bytes.length;
		const componentType = data instanceof Uint32Array ? UNSIGNED : FLOAT;
		const count = data.length / (type === 'VEC3' ? 3 : 1);
		accessors.push({ bufferView: bufferViews.length - 1, componentType, count, type, ...bounds });
		return accessors.length - 1;
	};
	const bin = () => {
		const all = new Uint8Array(length);
		let at = 0;
		for (const chunk of chunks) {
			all.set(chunk, at);
			at += chunk.length;
		}
		return all;
	};
	return { add, bin, bufferViews, accessors };
}

/** The least and the greatest corner of a list of points. */
function boundsOf(positions: Float32Array): { min: number[]; max: number[] } {
	const [min, max] = [
		[Infinity, Infinity, Infinity],
		[-Infinity, -Infinity, -Infinity],
	];
	for (const [k, value] of positions.entries()) {
		min[k % 3] = Math.min(min[k % 3] as number, value);
		max[k % 3] = Math.max(max[k % 3] as number, value);
	}
	return { min, max };
}

const out = process.argv[2];
if (!out) throw new Error('Give the output folder: bun tools/samples/island-cliffs.ts <folder>');
const { add, bin, bufferViews, accessors } = store();
const [nodes, meshes] = [[] as object[], [] as object[]];
const roots: number[] = [];
await MeshoptSimplifier.ready;
for (const [place, patch] of cliffPatches(onRetainingWall()).entries()) {
	// The edges stay, so no gap opens between two squares that draw different forms. Each form starts
	// from the finest one, and so uses none but its points.
	const thinned = (from: Uint32Array, error: number) =>
		MeshoptSimplifier.simplify(from, patch.positions, 3, 0, error, [
			'LockBorder',
			'ErrorAbsolute',
		])[0];
	const full = thinned(patch.indices, ERRORS[0]);
	const forms = [full, ...ERRORS.slice(1).map((error) => thinned(full, error))];
	const [order, count] = MeshoptSimplifier.compactMesh(full.slice());
	const kept = (values: Float32Array): Float32Array => {
		const out = new Float32Array(count * 3);
		for (const [from, to] of order.entries())
			if (to < count) out.set(values.subarray(from * 3, from * 3 + 3), to * 3);
		return out;
	};
	const positions = kept(patch.positions);
	const attributes = {
		POSITION: add(positions, 'VEC3', boundsOf(positions)),
		NORMAL: add(kept(patch.normals), 'VEC3'),
		COLOR_0: add(kept(patch.colors), 'VEC3'),
	};
	const first = nodes.length;
	roots.push(first);
	for (const [k, form] of forms.entries()) {
		const indices = form.map((point) => order[point] as number);
		meshes.push({ primitives: [{ attributes, indices: add(indices, 'SCALAR') }] });
		nodes.push({
			name: k === 0 ? `cliff-${place}` : `cliff-${place}-${k}`,
			mesh: meshes.length - 1,
			...(k === 0 && {
				extensions: { MSFT_lod: { ids: forms.slice(1).map((_, j) => first + 1 + j) } },
				extras: { NULL3D_lod_error: ERRORS.slice(1) },
			}),
		});
	}
}
const chunk = bin();
const scratch = mkdtempSync(join(tmpdir(), 'island-cliffs-'));
try {
	const raw = join(scratch, `${NAME}.glb`);
	const json = {
		asset: { version: '2.0' },
		extensionsUsed: ['MSFT_lod'],
		scene: 0,
		scenes: [{ nodes: roots }],
		nodes,
		meshes,
		bufferViews,
		accessors,
		buffers: [{ byteLength: chunk.length }],
	};
	writeFileSync(raw, writeGlb(json as Parameters<typeof writeGlb>[0], chunk));
	mkdirSync(resolve(out), { recursive: true });
	await packGenerated(raw, NAME, resolve(out));
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
