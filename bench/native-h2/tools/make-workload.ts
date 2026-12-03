// Builds the two draw lists that the replay benchmark measures: a setup list that creates every
// resource once, and the steady-state frame that the benchmark replays. The encoding follows
// crates/null3d-gpu/src/drawlist.rs and the operand order in WebGPUBackend.replay. Run with:
//   bun bench/native-h2/tools/make-workload.ts
// It writes replay/workload.generated.ts and replay/workload.json.

import * as G from '../../../packages/engine/src/generated/gpu';

/** Where a list's data blobs start, past the words. Commands are far shorter than this. */
const DATA_BASE = 65536;

/** Float operands pass through as their bit patterns, as the draw list stores them. */
function bits(value: number): number {
	const view = new Float32Array([value]);
	return new Uint32Array(view.buffer)[0] as number;
}

type Operand = number | { f: number };

/** A draw list under construction, with an arena for the data that its writes upload. */
class List {
	readonly words: number[] = [];

	push(op: number, ...operands: number[]): void {
		this.words.push(op | ((operands.length + 1) << 8), ...operands.map((v) => v >>> 0));
	}

	pushFloats(op: number, operands: Operand[]): void {
		this.words.push(op | ((operands.length + 1) << 8));
		for (const value of operands)
			this.words.push((typeof value === 'number' ? value : bits(value.f)) >>> 0);
	}

	/** The number of commands, each counted once. */
	commands(): number {
		let count = 0;
		for (let i = 0; i < this.words.length; ) {
			const length = (this.words[i] as number) >>> 8;
			if (length === 0) throw new Error(`a command at word ${i} has no length`);
			count++;
			i += length;
		}
		return count;
	}
}

/** The frame's bytes: words at the front, then the data that its writes read. */
class Arena {
	readonly buffer: ArrayBuffer;
	readonly bytes: Uint8Array;
	top = DATA_BASE;

	constructor(
		readonly list: List,
		bytes: number,
	) {
		this.buffer = new ArrayBuffer(bytes);
		this.bytes = new Uint8Array(this.buffer);
	}

	/** Copies data in and returns its byte address in engine memory. */
	put(data: ArrayBufferView): number {
		const at = Math.ceil(this.top / 256) * 256;
		const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
		this.bytes.set(view, at);
		this.top = at + data.byteLength;
		if (this.top > this.buffer.byteLength) throw new Error('the workload arena is full');
		return at;
	}

	/** Writes the list's words at the front. */
	finish(): ArrayBuffer {
		const words = Uint32Array.from(this.list.words);
		new Uint32Array(this.buffer, 0, words.length).set(words);
		return this.buffer.slice(0, Math.max(DATA_BASE, this.top));
	}
}

const U = {
	MAP_READ: G.BUFFER_USAGE_MAP_READ,
	COPY_SRC: G.BUFFER_USAGE_COPY_SRC,
	COPY_DST: G.BUFFER_USAGE_COPY_DST,
	INDEX: G.BUFFER_USAGE_INDEX,
	VERTEX: G.BUFFER_USAGE_VERTEX,
	UNIFORM: G.BUFFER_USAGE_UNIFORM,
	STORAGE: G.BUFFER_USAGE_STORAGE,
	INDIRECT: G.BUFFER_USAGE_INDIRECT,
};
const T = {
	COPY_SRC: G.TEXTURE_USAGE_COPY_SRC,
	COPY_DST: G.TEXTURE_USAGE_COPY_DST,
	TEXTURE: G.TEXTURE_USAGE_TEXTURE_BINDING,
	STORAGE: G.TEXTURE_USAGE_STORAGE_BINDING,
	ATTACH: G.TEXTURE_USAGE_RENDER_ATTACHMENT,
};

const SAMPLES = 4;
const MATRIX_BYTES = 64;
const INSTANCE_BYTES = 64;

/** The buffers of the frame: id, size, usage. Their use matches the engine's own tables. */
const BUFFERS: readonly [number, number, number][] = [
	[1, 96 * 1024, U.VERTEX | U.COPY_DST],
	[2, 48 * 1024, U.INDEX | U.COPY_DST],
	[3, 16 * 1024, U.UNIFORM | U.COPY_DST],
	[4, 256 * 1024, U.STORAGE | U.COPY_DST],
	[5, 256 * 1024, U.STORAGE | U.COPY_DST],
	[6, 8 * 1024, U.STORAGE | U.COPY_DST],
	[7, 8 * 1024, U.STORAGE | U.COPY_DST],
	[8, 256 * 1024, U.STORAGE | U.COPY_DST],
	[9, 4 * 1024, U.INDIRECT | U.STORAGE | U.COPY_DST | U.COPY_SRC],
	[10, 4 * 1024, U.UNIFORM | U.COPY_DST],
	[11, 8 * 1024, U.STORAGE | U.COPY_DST],
	[12, 4 * 1024, U.STORAGE | U.COPY_DST],
	[13, 4 * 1024, U.UNIFORM | U.COPY_DST],
	[14, 8 * 1024, U.STORAGE],
	[15, 64 * 1024, U.STORAGE],
	[17, 4 * 1024, U.STORAGE],
	[18, 4 * 1024, U.UNIFORM | U.COPY_DST],
	[20, 4 * 1024, U.UNIFORM | U.COPY_DST],
	[23, 64 * 1024, U.MAP_READ | U.COPY_DST],
	[24, 64 * 1024, U.COPY_SRC | U.COPY_DST],
];

/** The frame's textures: id, width, height, layers, format, usage, samples, mips, view. */
const TEXTURES: readonly [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
][] = [
	[1, 1280, 720, 1, G.FORMAT_RGBA8_UNORM, T.ATTACH | T.TEXTURE, SAMPLES, 1, G.VIEW_2D],
	[2, 1280, 720, 1, G.FORMAT_DEPTH32_FLOAT, T.ATTACH, SAMPLES, 1, G.VIEW_2D],
	[4, 2048, 2048, 1, G.FORMAT_DEPTH32_FLOAT, T.TEXTURE | T.ATTACH, 1, 1, G.VIEW_2D_ARRAY],
	[5, 16, 16, 1, G.FORMAT_RGBA32_FLOAT, T.TEXTURE | T.COPY_DST, 1, 1, G.VIEW_2D],
	[6, 1, 1, 6, G.FORMAT_RGBA8_UNORM, T.TEXTURE, 1, 1, G.VIEW_CUBE],
	[7, 1, 1, 1, G.FORMAT_RGBA32_FLOAT, T.TEXTURE | T.COPY_DST, 1, 1, G.VIEW_2D],
	[8, 1, 1, 1, G.FORMAT_RGBA8_UNORM, T.TEXTURE, 1, 1, G.VIEW_2D_ARRAY],
	[9, 1, 1, 1, G.FORMAT_R32_UINT, T.TEXTURE, 1, 1, G.VIEW_2D],
	[11, 1, 1, 1, G.FORMAT_RGBA16_FLOAT, T.TEXTURE, 1, 1, G.VIEW_3D],
	[12, 1280, 720, 1, G.FORMAT_RGBA8_UNORM, T.ATTACH | T.TEXTURE, 1, 1, G.VIEW_2D],
	[19, 1, 1, 1, G.FORMAT_RGBA16_FLOAT, T.TEXTURE, 1, 1, G.VIEW_2D_ARRAY],
	[21, 1, 1, 2, G.FORMAT_RGBA16_FLOAT, T.TEXTURE, 1, 1, G.VIEW_2D_ARRAY],
	[22, 64, 1, 1, G.FORMAT_RGBA32_FLOAT, T.TEXTURE | T.COPY_DST, 1, 1, G.VIEW_2D],
	[23, 256, 256, 1, G.FORMAT_RGBA8_UNORM, T.ATTACH | T.COPY_SRC, 1, 1, G.VIEW_2D],
];

/** The bind group layouts and the resources that each entry names. */
const FRAME_GROUP: readonly [number, number, number][] = [
	// binding, resource kind, resource id
	[0, G.RESOURCE_BUFFER, 3],
	[1, G.RESOURCE_BUFFER, 4],
	[2, G.RESOURCE_TEXTURE, 5],
	[3, G.RESOURCE_TEXTURE, 19],
	[4, G.RESOURCE_TEXTURE, 4],
	[5, G.RESOURCE_SAMPLER, 1],
	[6, G.RESOURCE_BUFFER, 13],
	[7, G.RESOURCE_BUFFER, 14],
	[8, G.RESOURCE_BUFFER, 15],
	[9, G.RESOURCE_TEXTURE, 4],
	[10, G.RESOURCE_TEXTURE, 11],
	[11, G.RESOURCE_TEXTURE, 21],
	[12, G.RESOURCE_TEXTURE, 6],
	[13, G.RESOURCE_SAMPLER, 2],
	[14, G.RESOURCE_SAMPLER, 3],
	[15, G.RESOURCE_TEXTURE, 8],
	[16, G.RESOURCE_TEXTURE, 5],
	[17, G.RESOURCE_BUFFER, 18],
	[18, G.RESOURCE_BUFFER, 20],
];
const CULL_GROUP: readonly [number, number, number][] = [
	[0, G.RESOURCE_BUFFER, 5],
	[1, G.RESOURCE_BUFFER, 6],
	[2, G.RESOURCE_BUFFER, 7],
	[3, G.RESOURCE_BUFFER, 8],
	[4, G.RESOURCE_BUFFER, 9],
	[5, G.RESOURCE_BUFFER, 11],
	[6, G.RESOURCE_BUFFER, 12],
	[7, G.RESOURCE_BUFFER, 17],
	[8, G.RESOURCE_BUFFER, 10],
	[9, G.RESOURCE_TEXTURE, 7],
	[10, G.RESOURCE_TEXTURE, 9],
	[11, G.RESOURCE_TEXTURE, 22],
];

/** Loads the setup list: the pipelines at the front, then every resource and the render bundles. */
function setupList(): List {
	const list = new List();
	// The pipelines at the front build in the background before the frame replays, as the engine
	// does, so their builds are not part of the measured frame.
	list.push(
		G.OP_CREATE_RENDER_PIPELINE,
		1,
		G.TEMPLATE_INSTANCED_LIT,
		0,
		G.FORMAT_RGBA8_UNORM,
		G.FORMAT_DEPTH32_FLOAT,
		SAMPLES,
		0,
		G.VERTEX_ALL,
		0,
		0,
	);
	list.push(
		G.OP_CREATE_RENDER_PIPELINE,
		2,
		G.TEMPLATE_INSTANCED_LIT,
		0,
		G.FORMAT_RGBA8_UNORM,
		G.FORMAT_DEPTH32_FLOAT,
		SAMPLES,
		G.STATE_NO_COLOR_WRITE,
		G.VERTEX_ALL,
		0,
		0,
	);
	list.push(
		G.OP_CREATE_RENDER_PIPELINE,
		3,
		G.TEMPLATE_FINAL,
		0,
		G.FORMAT_RGBA8_UNORM,
		G.FORMAT_NONE,
		1,
		0,
		0,
		0,
		0,
	);
	list.push(G.OP_CREATE_COMPUTE_PIPELINE, 4, G.TEMPLATE_CULL, 0);

	for (const [id, size, usage] of BUFFERS) list.push(G.OP_CREATE_BUFFER, id, size, usage);
	for (const [id, w, h, layers, format, usage, samples, mips, view] of TEXTURES)
		list.push(G.OP_CREATE_TEXTURE, id, w, h, layers, format, usage, samples, mips, view);

	const clamp = G.ADDRESS_CLAMP_TO_EDGE;
	const linear = G.FILTER_LINEAR;
	const nearest = G.FILTER_NEAREST;
	list.pushFloats(G.OP_CREATE_SAMPLER, [
		1,
		clamp,
		clamp,
		clamp,
		linear,
		linear,
		linear,
		{ f: 0 },
		{ f: 32 },
		G.COMPARE_GREATER_EQUAL,
		1,
	]);
	list.pushFloats(G.OP_CREATE_SAMPLER, [
		2,
		clamp,
		clamp,
		clamp,
		linear,
		linear,
		linear,
		{ f: 0 },
		{ f: 32 },
		G.COMPARE_NONE,
		1,
	]);
	list.pushFloats(G.OP_CREATE_SAMPLER, [
		3,
		clamp,
		clamp,
		clamp,
		nearest,
		nearest,
		nearest,
		{ f: 0 },
		{ f: 32 },
		G.COMPARE_NONE,
		1,
	]);

	const group = (id: number, layout: number, entries: readonly [number, number, number][]) => {
		const operands = [id, layout, entries.length];
		for (const [binding, kind, resource] of entries) operands.push(binding, kind, resource, 0, 0);
		list.push(G.OP_CREATE_BIND_GROUP, ...operands);
	};
	group(1, G.LAYOUT_FRAME, FRAME_GROUP);
	group(2, G.LAYOUT_CULL, CULL_GROUP);
	// A per-material group, made again every frame, that shares the frame layout.
	group(10, G.LAYOUT_FRAME, FRAME_GROUP);

	// Two recorded bundles, as a scene with instanced draws keeps them.
	for (const [bundle, draws] of [
		[1, 12],
		[2, 3],
	] as const) {
		list.push(G.OP_BEGIN_BUNDLE, bundle, G.FORMAT_RGBA8_UNORM, G.FORMAT_DEPTH32_FLOAT, SAMPLES);
		list.push(G.OP_SET_PIPELINE, 1);
		list.push(G.OP_SET_BIND_GROUP, 0, 10, 0);
		list.push(G.OP_SET_VERTEX_BUFFER, 0, 1, 0, 0);
		list.push(G.OP_SET_INDEX_BUFFER, 2, G.INDEX_FORMAT_UINT16, 0, 0);
		for (let k = 0; k < draws; k++) list.push(G.OP_DRAW_INDEXED, 36, 1, k * 36, 0, 0);
		list.push(G.OP_END_BUNDLE);
	}
	return list;
}

/** The steady-state frame: uploads, bind groups, compute, render passes, draws, copies, submit. */
function frameList(): { list: List; bytes: Uint8Array } {
	const list = new List();
	const arena = new Arena(list, 768 * 1024);
	const uniform = new Uint8Array(G.SIZE_FRAME_UNIFORM_BYTES);
	const materials = new Uint8Array(G.SIZE_MATERIAL_BYTES * 4);
	const matrices = new Uint8Array(96 * MATRIX_BYTES);
	const instances = new Uint8Array(128 * INSTANCE_BYTES);
	const buckets = new Uint8Array(2 * G.SIZE_BUCKET_WORDS * 4);
	const cull = new Uint8Array(G.SIZE_CULL_PARAMS_BYTES);
	const ranges = new Uint8Array(64 * 16);
	const indirect = new Uint8Array(10 * G.SIZE_INDIRECT_WORDS * 4);
	const midUpload = new Uint8Array(128 * 1024);
	const textureRows = new Uint8Array(16 * 16 * 16);
	for (let k = 0; k < indirect.length; k += 4) indirect[k] = 36;

	const addresses = {
		uniform: arena.put(uniform),
		materials: arena.put(materials),
		matrices: arena.put(matrices),
		instances: arena.put(instances),
		buckets: arena.put(buckets),
		cull: arena.put(cull),
		ranges: arena.put(ranges),
		indirect: arena.put(indirect),
		mid: arena.put(midUpload),
		texture: arena.put(textureRows),
	};

	// Uploads: the frame's uniforms, the material and instance tables, and one mid-size slice that
	// takes the staging ring. Sizes at or above the staging threshold choose a route by timing.
	list.push(G.OP_WRITE_BUFFER, 3, 0, addresses.uniform, uniform.byteLength);
	list.push(G.OP_WRITE_BUFFER, 4, 0, addresses.materials, materials.byteLength);
	list.push(G.OP_WRITE_BUFFER, 5, 0, addresses.matrices, matrices.byteLength);
	list.push(G.OP_WRITE_BUFFER, 6, 0, addresses.buckets, buckets.byteLength);
	list.push(G.OP_WRITE_BUFFER, 8, 0, addresses.instances, instances.byteLength);
	list.push(G.OP_WRITE_BUFFER, 8, 0, addresses.mid, midUpload.byteLength);
	list.push(G.OP_WRITE_BUFFER, 9, 0, addresses.indirect, indirect.byteLength);
	list.push(G.OP_WRITE_BUFFER, 10, 0, addresses.cull, cull.byteLength);
	list.push(G.OP_WRITE_BUFFER, 11, 0, addresses.cull, cull.byteLength);
	list.push(G.OP_WRITE_BUFFER, 12, 0, addresses.cull, 4);
	list.push(G.OP_WRITE_BUFFER, 13, 0, addresses.cull, cull.byteLength);
	list.push(G.OP_WRITE_BUFFER, 18, 0, addresses.cull, 16);
	list.push(G.OP_WRITE_BUFFER, 20, 0, addresses.cull, cull.byteLength);
	// The material table's texels: 16 x 16 RGBA32_FLOAT, a row of 256 bytes.
	list.push(
		G.OP_WRITE_TEXTURE,
		5,
		0,
		0,
		0,
		0,
		16,
		16,
		1,
		addresses.texture,
		textureRows.byteLength,
	);
	// The source distances of each object, which the culling group binds.
	list.push(G.OP_WRITE_TEXTURE, 22, 0, 0, 0, 0, 64, 1, 1, addresses.ranges, ranges.byteLength);

	const group = (id: number, layout: number, entries: readonly [number, number, number][]) => {
		const operands = [id, layout, entries.length];
		for (const [binding, kind, resource] of entries) operands.push(binding, kind, resource, 0, 0);
		list.push(G.OP_CREATE_BIND_GROUP, ...operands);
	};
	// Groups that a frame makes again because the texture epoch changed.
	for (let id = 10; id < 16; id++) group(id, G.LAYOUT_FRAME, FRAME_GROUP);

	// Culling: one dispatch for the main view and three for its cascades, then the cluster pass.
	list.push(G.OP_BEGIN_COMPUTE_PASS, 0, 0);
	list.push(G.OP_SET_COMPUTE_PIPELINE, 4);
	list.push(G.OP_SET_BIND_GROUP, 0, 2, 0);
	list.push(G.OP_DISPATCH, 4, 1, 1);
	list.push(G.OP_DISPATCH, 2, 1, 1);
	list.push(G.OP_DISPATCH, 1, 1, 1);
	list.push(G.OP_END_COMPUTE_PASS);
	list.push(G.OP_BEGIN_COMPUTE_PASS, 0, 0);
	list.push(G.OP_SET_COMPUTE_PIPELINE, 4);
	list.push(G.OP_SET_BIND_GROUP, 0, 2, 0);
	list.push(G.OP_DISPATCH, 3, 1, 1);
	list.push(G.OP_END_COMPUTE_PASS);

	const beginPass = (
		color: number,
		resolve: number,
		depth: number,
		clear: [number, number, number, number],
		depthValue: number,
		flags: number,
	) =>
		list.pushFloats(G.OP_BEGIN_RENDER_PASS, [
			color,
			resolve,
			depth,
			{ f: clear[0] },
			{ f: clear[1] },
			{ f: clear[2] },
			{ f: clear[3] },
			{ f: depthValue },
			flags,
		]);

	const draws = (count: number, stride: number, groupId: number) => {
		for (let k = 0; k < count; k++) {
			list.push(G.OP_SET_VERTEX_BUFFER, 1, 8, (k % 8) * INSTANCE_BYTES, 0);
			if (k % stride === 0) list.push(G.OP_SET_BIND_GROUP, 0, groupId + (k % 6), 0);
			list.push(G.OP_DRAW_INDEXED, 36, 1, (k % 24) * 36, 0, 0);
		}
	};

	const NO = G.NO_TARGET;
	const CLEAR = G.PASS_CLEAR_COLOR;
	const CLEAR_DEPTH = G.PASS_CLEAR_DEPTH;
	const STORE = G.PASS_STORE_COLOR;
	const STORE_DEPTH = G.PASS_STORE_DEPTH;

	// The depth prepass draws the opaque scene depth only.
	beginPass(NO, NO, 2, [0, 0, 0, 0], 0, CLEAR_DEPTH | STORE_DEPTH);
	list.push(G.OP_SET_PIPELINE, 2);
	list.push(G.OP_SET_BIND_GROUP, 0, 10, 0);
	list.push(G.OP_SET_VERTEX_BUFFER, 0, 1, 0, 0);
	list.push(G.OP_SET_INDEX_BUFFER, 2, G.INDEX_FORMAT_UINT16, 0, 0);
	list.push(G.OP_SET_VIEWPORT, 0, 0, 1280, 720, 0, bits(1));
	list.push(G.OP_SET_SCISSOR, 0, 0, 1280, 720);
	draws(150, 3, 10);
	list.push(G.OP_END_RENDER_PASS);

	// The shadow pass, depth only, with fewer draws.
	beginPass(NO, NO, 4, [0, 0, 0, 0], 0, CLEAR_DEPTH | STORE_DEPTH);
	list.push(G.OP_SET_PIPELINE, 2);
	list.push(G.OP_SET_BIND_GROUP, 0, 10, 0);
	list.push(G.OP_SET_VERTEX_BUFFER, 0, 1, 0, 0);
	list.push(G.OP_SET_INDEX_BUFFER, 2, G.INDEX_FORMAT_UINT16, 0, 0);
	draws(60, 4, 10);
	list.push(G.OP_END_RENDER_PASS);

	// The opaque pass clears and resolves, draws the scene, runs the recorded bundles, then draws
	// its indirect buckets.
	beginPass(1, 12, 2, [0.04, 0.05, 0.07, 1], 0, CLEAR | CLEAR_DEPTH | STORE | STORE_DEPTH);
	list.push(G.OP_SET_PIPELINE, 1);
	list.push(G.OP_SET_BIND_GROUP, 0, 10, 0);
	list.push(G.OP_SET_VERTEX_BUFFER, 0, 1, 0, 0);
	list.push(G.OP_SET_INDEX_BUFFER, 2, G.INDEX_FORMAT_UINT16, 0, 0);
	list.push(G.OP_SET_VIEWPORT, 0, 0, 1280, 720, 0, bits(1));
	list.push(G.OP_SET_SCISSOR, 0, 0, 1280, 720);
	draws(300, 4, 10);
	for (let k = 0; k < 8; k++) {
		list.push(G.OP_SET_VERTEX_BUFFER, 1, 8, k * INSTANCE_BYTES, 0);
		list.push(G.OP_DRAW_INDEXED_INDIRECT, 9, k * 20);
	}
	list.push(G.OP_EXECUTE_BUNDLES, 2, 1, 2);
	list.push(G.OP_END_RENDER_PASS);

	// The transparent pass loads the color and depth that the opaque pass left.
	beginPass(1, 12, 2, [0, 0, 0, 0], 0, STORE | STORE_DEPTH);
	list.push(G.OP_SET_PIPELINE, 1);
	list.push(G.OP_SET_BIND_GROUP, 0, 10, 0);
	list.push(G.OP_SET_VERTEX_BUFFER, 0, 1, 0, 0);
	list.push(G.OP_SET_INDEX_BUFFER, 2, G.INDEX_FORMAT_UINT16, 0, 0);
	draws(80, 5, 10);
	list.push(G.OP_END_RENDER_PASS);

	// The final full-screen pass draws into the single-sample target.
	beginPass(12, NO, NO, [0, 0, 0, 1], 0, CLEAR | STORE);
	list.push(G.OP_SET_PIPELINE, 3);
	list.push(G.OP_DRAW, 3, 1, 0, 0);
	list.push(G.OP_END_RENDER_PASS);

	// Copies and reads: the GPU picking target, a bucket count copy, and the cull counts.
	list.push(G.OP_COPY_BUFFER_TO_BUFFER, 9, 0, 24, 0, 40);
	list.push(G.OP_COPY_BUFFER_TO_BUFFER, 6, 0, 24, 256, 128);
	list.push(G.OP_COPY_TEXTURE_TO_BUFFER, 23, 0, 0, 0, 0, 23, 0, 256, 8, 64, 4);
	list.push(G.OP_CLEAR_BUFFER, 12, 0, 4096);
	list.push(G.OP_READ_BUFFER, 23, 0, 40, addresses.uniform, 0);
	list.push(G.OP_READ_BUFFER, 23, 512, 40, addresses.uniform, 1);
	list.push(G.OP_SUBMIT);

	return { list, bytes: new Uint8Array(arena.finish()) };
}

/** Base64 of the bytes, which the self-contained harness decodes without a platform helper. */
function base64(bytes: Uint8Array): string {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const out: string[] = [];
	for (let i = 0; i < bytes.length; i += 3) {
		const a = bytes[i] as number;
		const b = i + 1 < bytes.length ? (bytes[i + 1] as number) : 0;
		const c = i + 2 < bytes.length ? (bytes[i + 2] as number) : 0;
		const n = (a << 16) | (b << 8) | c;
		out.push(
			alphabet[(n >>> 18) & 63] as string,
			alphabet[(n >>> 12) & 63] as string,
			i + 1 < bytes.length ? (alphabet[(n >>> 6) & 63] as string) : '=',
			i + 2 < bytes.length ? (alphabet[n & 63] as string) : '=',
		);
	}
	return out.join('');
}

/** Counts the commands of a list by opcode. */
function countOps(list: List): Record<string, number> {
	const names = new Map<number, string>();
	for (const [name, value] of Object.entries(G))
		if (name.startsWith('OP_') && typeof value === 'number') names.set(value, name.slice(3));
	const counts: Record<string, number> = {};
	for (let i = 0; i < list.words.length; ) {
		const header = list.words[i] as number;
		const op = header & 0xff;
		const length = header >>> 8;
		if (length === 0) throw new Error(`a command at word ${i} has no length`);
		const name = names.get(op) ?? `OP_${op}`;
		counts[name] = (counts[name] ?? 0) + 1;
		i += length;
	}
	return counts;
}

const setup = setupList();
const frame = frameList();

if (setup.words.length * 4 >= DATA_BASE || frame.list.words.length * 4 >= DATA_BASE)
	throw new Error('a draw list is longer than its reserved word area');

/** The setup list's bytes: its words, padded to the arena's data base. */
function setupBytesOf(list: List): Uint8Array {
	const buffer = new ArrayBuffer(DATA_BASE);
	new Uint32Array(buffer, 0, list.words.length).set(Uint32Array.from(list.words));
	return new Uint8Array(buffer);
}

const setupBytes = setupBytesOf(setup);
const frameBytes = frame.bytes;
const setupOps = countOps(setup);
const frameOps = countOps(frame.list);
const frameCommands = Object.values(frameOps).reduce((a, b) => a + b, 0);
const setupCommands = Object.values(setupOps).reduce((a, b) => a + b, 0);

const generated = `// Generated by bench/native-h2/tools/make-workload.ts. Do not edit.
// Two draw lists in the engine's format: the setup that creates every resource once, and the
// steady-state frame that the replay benchmark replays.

export const SETUP_BASE64 =
	'${base64(setupBytes)}';

export const FRAME_BASE64 =
	'${base64(frameBytes)}';

export const WORKLOAD = ${JSON.stringify(
	{
		setupCommands,
		frameCommands,
		frameOps,
		setupOps,
		setupWords: setup.words.length,
		frameWords: frame.list.words.length,
		frameBytes: frameBytes.byteLength,
		setupBytes: setupBytes.byteLength,
	},
	null,
	1,
)} as const;
`;

await Bun.write(new URL('../replay/src/workload.generated.ts', import.meta.url), generated);
await Bun.write(
	new URL('../replay/workload.json', import.meta.url),
	`${JSON.stringify(
		{
			setupCommands,
			frameCommands,
			frameOps,
			setupOps,
			frameBytes: frameBytes.byteLength,
			setupBytes: setupBytes.byteLength,
			provenance:
				'Synthesized from the operand order in WebGPUBackend.replay and the validated replay page tests/pages/replay.ts. Encoded by bench/native-h2/tools/make-workload.ts.',
		},
		null,
		1,
	)}\n`,
);

console.log(
	`setup: ${setupCommands} commands, ${setupBytes.byteLength} bytes\nframe: ${frameCommands} commands, ${frameBytes.byteLength} bytes`,
);
console.log(frameOps);
