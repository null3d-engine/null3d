// Replays draw lists that write into data textures again on WebGL2, and reads back what each command
// after a write found there. In one list, a texture takes a value, a copy reads it, and the texture
// takes another value, which a second copy reads. A second texture takes a write that is larger than
// the engine's buffer for such writes. A third takes writes that together are larger than the
// buffer, each with a copy after it. The page gives each copy's value beside the one it must hold.
import { loadGlslShaders, WebGL2Backend } from '@null3d/engine/internal';
import * as G from '../../packages/engine/src/generated/gpu';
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
/** The spacing of the copies in the buffer that the page reads. */
const SPACING = 256;
const SMALL = 1;
const LARGE = 2;
const PARTED = 3;
const READ = 1;
const SLOT = 1;
/** The frames after which a read that did not land has failed. */
const MOST_FRAMES = 600;

run('texture-rewrites', async () => {
	const canvas = new OffscreenCanvas(4, 4);
	const gl = canvas.getContext('webgl2');
	if (!gl) throw new Error('no WebGL2 context');
	const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
	const answers = new WebAssembly.Memory({ initial: 1 });
	const slots = new Int32Array(8);
	backend.readSink = new ReadSink(new MemoryViews(answers), slots);

	const most = WIDTH * TEXEL * (LARGE_ROWS + PARTS * PART_ROWS);
	const memory = new TestMemory(most + (1 << 20), 1024);
	const usage =
		G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_COPY_SRC | G.TEXTURE_USAGE_COPY_DST;
	const create = (id: number, rows: number) =>
		memory.push(
			G.OP_CREATE_TEXTURE,
			...[id, WIDTH, rows, 1, G.FORMAT_RGBA32_UINT, usage, 1, 1, G.VIEW_2D],
		);
	/** Rows of texels whose first number is `value` plus the row. */
	const rowsOf = (value: number, rows: number) => {
		const texels = new Uint32Array(WIDTH * rows * 4);
		for (let row = 0; row < rows; row++)
			for (let x = 0; x < WIDTH; x++) texels[(row * WIDTH + x) * 4] = value + row;
		return memory.put(texels);
	};
	const write = (id: number, y: number, rows: number, source: number) =>
		memory.push(
			G.OP_WRITE_TEXTURE,
			...[id, 0, 0, y, 0, WIDTH, rows, 1, source, WIDTH * rows * TEXEL],
		);
	const expected: number[] = [];
	/** Copies a texel of the last column, which must hold `value`. */
	const copy = (id: number, y: number, value: number) => {
		memory.push(
			G.OP_COPY_TEXTURE_TO_BUFFER,
			...[id, 0, WIDTH - 1, y, 0, READ, expected.length * SPACING, SPACING, 1, 1, 1],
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
	memory.push(
		G.OP_CREATE_BUFFER,
		...[READ, 16 * SPACING, G.BUFFER_USAGE_MAP_READ | G.BUFFER_USAGE_COPY_DST],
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
	for (let part = 1; part <= PARTS; part++) {
		write(PARTED, 0, PART_ROWS, rowsOf(part * 10_000, PART_ROWS));
		copy(PARTED, PART_ROWS - 1, part * 10_000 + PART_ROWS - 1);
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
