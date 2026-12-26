// Replays draw lists that write into data textures again on WebGL2, and reads back what each command
// after a write found there. In one list, a texture takes a value, a copy reads it, and the texture
// takes another value, which a second copy reads. A second texture takes a write that is larger than
// the engine's buffer for such writes, and so does an array of two layers. A third takes writes that
// together are larger than the buffer, each with a copy after it. A fourth takes a new color before
// each of three draws that sample it. The page gives each copy's value beside the one it must hold.
import { loadGlslShaders, WebGL2Backend } from '@null3d/engine/internal';
import * as G from '../../packages/engine/src/generated/gpu';
import { TEST_TEXTURES_SHADER } from '../../packages/engine/src/generated/shaders-test-textures-glsl';
import { ReadSink } from '../../packages/engine/src/gpu/readback';
import { ROUND_BYTES } from '../../packages/engine/src/gpu/webgl2/texture-rewrites';
import { MemoryViews } from '../../packages/engine/src/shared/memory-views';
import { TestMemory } from './lib/drawlist';
import { run } from './lib/result';

/** A texel's bytes: four whole numbers of 32 bits. */
const TEXEL = 16;
const WIDTH = 1024;
/** The rows of the write that is larger than the buffer, and of each of the later writes. */
const LARGE_ROWS = Math.ceil((1.5 * ROUND_BYTES) / (WIDTH * TEXEL));
const PART_ROWS = Math.ceil((0.4 * ROUND_BYTES) / (WIDTH * TEXEL));
const PARTS = 6;
/** The rows of each of the two layers of a write that is larger than the buffer. */
const LAYER_ROWS = Math.ceil((0.6 * ROUND_BYTES) / (WIDTH * TEXEL));
/** The spacing of the copies in the buffer that the page reads. */
const SPACING = 256;
const SMALL = 1;
const LARGE = 2;
const PARTED = 3;
const COLORED = 4;
const STACKED = 8;
/** The texture that the draws go into, and the rest that the test shader binds. */
const TARGET = 5;
const LAYERS = 6;
const DEPTHS = 7;
const PARAMS = 2;
/** The bind group layouts, templates and values of the test shader, as `replay-textures.ts` has them. */
const LAYOUT_PARAMS = 100;
const LAYOUT_TEXTURES = 101;
const LAYOUT_DEPTHS = 102;
const TEMPLATE_SAMPLE = G.TEMPLATE_CUSTOM_FIRST;
const PARAMS_BYTES = 64;
const SHOW_FLAT = 3;
/** The colors that the drawn texture takes in turn, and each as the target's four bytes hold it. */
const COLORS = [
	{ color: [1, 0, 0, 1], bytes: 0xff0000ff },
	{ color: [0, 1, 0, 1], bytes: 0xff00ff00 },
	{ color: [0, 0, 1, 1], bytes: 0xffff0000 },
];
const READ = 1;
const SLOT = 1;
/** The frames after which a read that did not land has failed. */
const MOST_FRAMES = 600;

/** Makes the texture that takes a new color before each draw, and all that the draws bind. */
function createDrawn(memory: TestMemory): void {
	const BIND = G.TEXTURE_USAGE_TEXTURE_BINDING;
	const DRAW = G.TEXTURE_USAGE_RENDER_ATTACHMENT;
	const texture = (id: number, width: number, format: number, usage: number, view: number) =>
		memory.push(G.OP_CREATE_TEXTURE, ...[id, width, 1, 1, format, usage, 1, 1, view]);
	const written = BIND | G.TEXTURE_USAGE_COPY_DST;
	texture(COLORED, 1, G.FORMAT_RGBA32_FLOAT, written, G.VIEW_2D);
	texture(TARGET, COLORS.length, G.FORMAT_RGBA8_UNORM, DRAW | G.TEXTURE_USAGE_COPY_SRC, G.VIEW_2D);
	texture(LAYERS, 1, G.FORMAT_RGBA8_UNORM, written, G.VIEW_2D_ARRAY);
	texture(DEPTHS, 1, G.FORMAT_DEPTH32_FLOAT, BIND | DRAW, G.VIEW_2D_ARRAY);
	// The first write goes into the texture directly, so the ones that the draws read are rewrites.
	const black = memory.put(new Float32Array(4));
	memory.push(G.OP_WRITE_TEXTURE, ...[COLORED, 0, 0, 0, 0, 1, 1, 1, black, TEXEL]);
	const params = new ArrayBuffer(PARAMS_BYTES);
	new Uint32Array(params)[0] = SHOW_FLAT;
	new Float32Array(params).set([0.5, 0, 0, 1, 1], 3);
	memory.push(
		G.OP_CREATE_BUFFER,
		...[PARAMS, PARAMS_BYTES, G.BUFFER_USAGE_UNIFORM | G.BUFFER_USAGE_COPY_DST],
	);
	const values = memory.put(new Uint8Array(params));
	memory.push(G.OP_WRITE_BUFFER, PARAMS, 0, values, PARAMS_BYTES);
	for (const [id, compare] of [
		[1, G.COMPARE_NONE],
		[2, G.COMPARE_LESS],
	] as const)
		memory.pushFloats(G.OP_CREATE_SAMPLER, [
			id,
			...[G.ADDRESS_CLAMP_TO_EDGE, G.ADDRESS_CLAMP_TO_EDGE, G.ADDRESS_CLAMP_TO_EDGE],
			...[G.FILTER_NEAREST, G.FILTER_NEAREST, G.FILTER_NEAREST],
			...[{ f: 0 }, { f: 32 }, compare, 1],
		]);
	memory.push(
		G.OP_CREATE_BIND_GROUP,
		...[1, LAYOUT_PARAMS, 1, 0, G.RESOURCE_BUFFER, PARAMS, 0, PARAMS_BYTES],
	);
	memory.push(
		G.OP_CREATE_BIND_GROUP,
		...[2, LAYOUT_TEXTURES, 3],
		...[0, G.RESOURCE_TEXTURE, LAYERS, 0, 0],
		...[1, G.RESOURCE_TEXTURE, COLORED, 0, 0],
		...[2, G.RESOURCE_SAMPLER, 1, 0, 0],
	);
	memory.push(
		G.OP_CREATE_BIND_GROUP,
		...[3, LAYOUT_DEPTHS, 2],
		...[0, G.RESOURCE_TEXTURE, DEPTHS, 0, 0],
		...[1, G.RESOURCE_SAMPLER, 2, 0, 0],
	);
	memory.push(
		G.OP_CREATE_RENDER_PIPELINE,
		...[1, TEMPLATE_SAMPLE, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, G.STATE_CULL_NONE, 0, 0, 0],
	);
}

/** Draws the texture's color into texel `k` of the target, in a pass of its own. */
function drawInto(memory: TestMemory, k: number): void {
	const flags = G.PASS_STORE_COLOR | (k === 0 ? G.PASS_CLEAR_COLOR : 0);
	memory.push(G.OP_BEGIN_RENDER_PASS, ...[TARGET, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, flags]);
	memory.push(G.OP_SET_PIPELINE, 1);
	memory.push(G.OP_SET_BIND_GROUP, 0, 1, 1, 0);
	memory.push(G.OP_SET_BIND_GROUP, 1, 2, 0);
	memory.push(G.OP_SET_BIND_GROUP, 2, 3, 0);
	memory.pushFloats(G.OP_SET_VIEWPORT, [k, 0, 1, 1, { f: 0 }, { f: 1 }]);
	memory.push(G.OP_DRAW, 6, 1, 0, 0);
	memory.push(G.OP_END_RENDER_PASS);
}

run('texture-rewrites', async () => {
	const canvas = new OffscreenCanvas(4, 4);
	const gl = canvas.getContext('webgl2');
	if (!gl) throw new Error('no WebGL2 context');
	const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
	backend.defineTemplate(TEMPLATE_SAMPLE, { shader: TEST_TEXTURES_SHADER, pipeline: 'sample' });
	const answers = new WebAssembly.Memory({ initial: 1 });
	const slots = new Int32Array(8);
	backend.readSink = new ReadSink(new MemoryViews(answers), slots);

	const most = WIDTH * TEXEL * (LARGE_ROWS + PARTS * PART_ROWS + 2 * LAYER_ROWS);
	const memory = new TestMemory(most + (1 << 20), 1024);
	const usage =
		G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_COPY_SRC | G.TEXTURE_USAGE_COPY_DST;
	const create = (id: number, rows: number, layers = 1) =>
		memory.push(
			G.OP_CREATE_TEXTURE,
			...[id, WIDTH, rows, layers, G.FORMAT_RGBA32_UINT, usage, 1, 1],
			layers > 1 ? G.VIEW_2D_ARRAY : G.VIEW_2D,
		);
	/** Rows of texels whose first number is `value` plus the row. */
	const rowsOf = (value: number, rows: number) => {
		const texels = new Uint32Array(WIDTH * rows * 4);
		for (let row = 0; row < rows; row++)
			for (let x = 0; x < WIDTH; x++) texels[(row * WIDTH + x) * 4] = value + row;
		return memory.put(texels);
	};
	const write = (id: number, y: number, rows: number, source: number, layers = 1) =>
		memory.push(
			G.OP_WRITE_TEXTURE,
			...[id, 0, 0, y, 0, WIDTH, rows, layers, source, WIDTH * rows * layers * TEXEL],
		);
	const expected: number[] = [];
	/** Copies a texel of the last column, which must hold `value`. */
	const copy = (id: number, y: number, value: number, layer = 0) => {
		memory.push(
			G.OP_COPY_TEXTURE_TO_BUFFER,
			...[id, 0, WIDTH - 1, y, layer, READ, expected.length * SPACING, SPACING, 1, 1, 1],
		);
		expected.push(value);
	};
	const replay = () => {
		backend.replay(memory.words, memory.floats, 0, memory.listLength, memory.buffer);
		memory.reset();
	};

	// Each texture's first write goes into it directly, so a list of its own makes it.
	const zeros = rowsOf(0, 1);
	for (const [id, rows] of [
		[SMALL, 4],
		[LARGE, LARGE_ROWS],
		[PARTED, PART_ROWS],
	] as const) {
		create(id, rows);
		write(id, 0, 1, zeros);
	}
	create(STACKED, LAYER_ROWS, 2);
	write(STACKED, 0, 1, zeros);
	createDrawn(memory);
	memory.push(
		G.OP_CREATE_BUFFER,
		...[READ, 20 * SPACING, G.BUFFER_USAGE_MAP_READ | G.BUFFER_USAGE_COPY_DST],
	);
	replay();

	write(SMALL, 0, 4, rowsOf(100, 4));
	copy(SMALL, 3, 103);
	write(SMALL, 2, 2, rowsOf(200, 2));
	copy(SMALL, 3, 201);
	copy(SMALL, 1, 101);
	write(LARGE, 0, LARGE_ROWS, rowsOf(1000, LARGE_ROWS));
	copy(LARGE, 0, 1000);
	copy(LARGE, LARGE_ROWS - 1, 1000 + LARGE_ROWS - 1);
	write(STACKED, 0, LAYER_ROWS, rowsOf(2000, 2 * LAYER_ROWS), 2);
	for (const layer of [0, 1])
		copy(STACKED, LAYER_ROWS - 1, 2000 + (layer + 1) * LAYER_ROWS - 1, layer);
	for (let part = 1; part <= PARTS; part++) {
		write(PARTED, 0, PART_ROWS, rowsOf(part * 10_000, PART_ROWS));
		copy(PARTED, PART_ROWS - 1, part * 10_000 + PART_ROWS - 1);
	}
	for (const [k, { color }] of COLORS.entries()) {
		const texel = memory.put(new Float32Array(color));
		memory.push(G.OP_WRITE_TEXTURE, ...[COLORED, 0, 0, 0, 0, 1, 1, 1, texel, TEXEL]);
		drawInto(memory, k);
	}
	for (const [k, { bytes }] of COLORS.entries()) {
		memory.push(
			G.OP_COPY_TEXTURE_TO_BUFFER,
			...[TARGET, 0, k, 0, 0, READ, expected.length * SPACING, SPACING, 1, 1, 1],
		);
		expected.push(bytes);
	}
	memory.push(G.OP_READ_BUFFER, READ, 0, expected.length * SPACING, 0, SLOT);
	replay();
	for (let frame = 0; slots[SLOT] === 0; frame++) {
		if (frame === MOST_FRAMES) throw new Error('the copies never came back');
		await new Promise(requestAnimationFrame);
		replay();
	}
	const read = new Uint32Array(answers.buffer);
	const found = expected.map((_, k) => read[(k * SPACING) / 4]);
	const error = gl.getError();
	backend.destroy();
	return { expected, found, glError: error };
});
