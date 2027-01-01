// Pixel readback through the engine's own GPU code. Tests compare these bytes with reference
// images, so they never depend on browser screenshots or on encoding through a page canvas.

import { messageOf } from '../errors/message';
import { READ_FAILED } from '../shared/control';
import type { MemoryViews } from '../shared/memory-views';
import { readMapped } from './webgpu/mapped';

const BYTES_PER_PIXEL = 4;
/** WebGPU copies texture rows into buffers at offsets aligned to this many bytes. */
const COPY_ROW_ALIGNMENT = 256;

/**
 * How long a failed readback waits for the device's loss to show, to name it as the cause. A
 * browser can fail the map before it reports the loss.
 */
const LOSS_WAIT_MS = 100;

/** A copy of a texture into a buffer that the GPU has been asked for, waiting to be mapped. */
interface PendingReadback {
	buffer: GPUBuffer;
	width: number;
	height: number;
	alignedRow: number;
	format: GPUTextureFormat;
}

/** A readback's pixels as RGBA8 rows, and the brightest channel of a canvas that goes past white. */
export interface Readback {
	pixels: Uint8Array;
	/** The brightest color channel, where 1 is white, of a canvas in 16-bit floats. */
	brightest?: number;
}

/**
 * Reads an `rgba8unorm` or `bgra8unorm` texture as tightly packed RGBA8 rows, top row first. The
 * texture needs `COPY_SRC` usage. The result arrives through a promise, because mapping a GPU
 * buffer is asynchronous in the browser. A failure names its cause where WebGPU gives one: an
 * allocation that ran out of memory, or the loss of the device with its reason.
 */
export async function readbackWebGPU(device: GPUDevice, texture: GPUTexture): Promise<Uint8Array> {
	return (await readInScope(device, () => texture)).pixels;
}

/**
 * Makes an offscreen texture of a canvas's size and format, which `draw` draws into, and reads it
 * back as `readbackWebGPU` does. An `rgba16float` canvas, which holds light brighter than white,
 * gives that light as white. The texture is destroyed once its pixels are read. An allocation
 * of the drawing that runs out of memory also names the cause of a failure.
 */
export async function captureWebGPU(
	device: GPUDevice,
	width: number,
	height: number,
	format: GPUTextureFormat,
	draw: (texture: GPUTexture) => void,
): Promise<Readback> {
	let texture: GPUTexture | undefined;
	try {
		return await readInScope(device, () => {
			texture = device.createTexture({
				size: [width, height],
				format,
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			});
			draw(texture);
			return texture;
		});
	} finally {
		texture?.destroy();
	}
}

/**
 * Reads back the texture that `record` returns, with its work and the copy inside an
 * out-of-memory error scope. Both run before the first wait, so no other work joins the scope.
 */
async function readInScope(device: GPUDevice, record: () => GPUTexture): Promise<Readback> {
	device.pushErrorScope('out-of-memory');
	let pending: PendingReadback;
	let outOfMemory: Promise<GPUError | null>;
	try {
		pending = copyToBuffer(device, record());
	} finally {
		// A lost device can reject the scope's answer; the map's failure reports the loss instead.
		outOfMemory = device.popErrorScope().catch(() => null);
	}
	try {
		return await finishReadback(pending);
	} catch (error) {
		throw new Error(await readbackFailure(device, outOfMemory, error));
	}
}

/** Asks the GPU to copy a texture into a new buffer, which it maps once the copy is done. */
function copyToBuffer(device: GPUDevice, texture: GPUTexture): PendingReadback {
	const { width, height, format } = texture;
	if (format !== 'rgba8unorm' && format !== 'bgra8unorm' && format !== 'rgba16float')
		throw new Error(`readbackWebGPU supports rgba8unorm and bgra8unorm, not ${format}`);
	const pixelBytes = format === 'rgba16float' ? 2 * BYTES_PER_PIXEL : BYTES_PER_PIXEL;
	const alignedRow = Math.ceil((width * pixelBytes) / COPY_ROW_ALIGNMENT) * COPY_ROW_ALIGNMENT;
	const buffer = device.createBuffer({
		size: alignedRow * height,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const encoder = device.createCommandEncoder();
	encoder.copyTextureToBuffer(
		{ texture },
		{ buffer, bytesPerRow: alignedRow, rowsPerImage: height },
		{ width, height },
	);
	device.queue.submit([encoder.finish()]);
	return { buffer, width, height, alignedRow, format };
}

/** Maps the buffer of a readback, and returns its pixels as tightly packed RGBA8 rows. */
async function finishReadback(pending: PendingReadback): Promise<Readback> {
	const { buffer, width, height, alignedRow, format } = pending;
	const rowBytes = width * BYTES_PER_PIXEL;
	let out: Uint8Array;
	try {
		out = new Uint8Array(rowBytes * height);
		const mapped = new Uint8Array(await readMapped(buffer, alignedRow * height));
		if (format === 'rgba16float') {
			// Few pages have such a canvas, so its conversion loads with the first capture of one.
			const { fromHalfRows } = await import('./webgpu/extended-readback');
			return fromHalfRows(mapped, alignedRow, width, height);
		}
		for (let y = 0; y < height; y++)
			out.set(mapped.subarray(y * alignedRow, y * alignedRow + rowBytes), y * rowBytes);
	} finally {
		buffer.destroy();
	}
	if (format === 'bgra8unorm') {
		for (let i = 0; i < out.length; i += BYTES_PER_PIXEL) {
			const blue = out[i] ?? 0;
			out[i] = out[i + 2] ?? 0;
			out[i + 2] = blue;
		}
	}
	return { pixels: out };
}

/**
 * The cause of a readback whose map failed: the out-of-memory error of its allocations, or the
 * loss of the device, or else the map's own error. The map's error alone says no more than that
 * it failed in some browsers.
 */
async function readbackFailure(
	device: GPUDevice,
	outOfMemory: Promise<GPUError | null>,
	error: unknown,
): Promise<string> {
	const memory = await outOfMemory;
	if (memory) return `the GPU ran out of memory for the readback: ${memory.message}`;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const lost = await Promise.race([
		device.lost,
		new Promise<undefined>((resolve) => {
			timer = setTimeout(() => resolve(undefined), LOSS_WAIT_MS);
		}),
	]);
	clearTimeout(timer);
	if (lost)
		return `the GPU device was lost during the readback (${lost.reason}: ${lost.message || 'no message'})`;
	return `the readback failed: ${messageOf(error)}`;
}

/**
 * The names of the errors that a WebGL2 context holds, or undefined without any, which it forgets.
 * The context skips a refused call and draws on, so a picture can lack its draw. Each read waits for
 * the GPU process, so only a capture asks. A lost context reports itself in other ways.
 */
export function refusedCalls(gl: WebGL2RenderingContext): string | undefined {
	const names: Record<number, string> = {
		[gl.INVALID_ENUM]: 'INVALID_ENUM',
		[gl.INVALID_VALUE]: 'INVALID_VALUE',
		[gl.INVALID_OPERATION]: 'INVALID_OPERATION',
		[gl.INVALID_FRAMEBUFFER_OPERATION]: 'INVALID_FRAMEBUFFER_OPERATION',
		[gl.OUT_OF_MEMORY]: 'OUT_OF_MEMORY',
	};
	const found: string[] = [];
	for (let error = gl.getError(); names[error] !== undefined; error = gl.getError())
		found.push(names[error] as string);
	return found.length > 0 ? found.join(', ') : undefined;
}

/** Reads the bound framebuffer of a WebGL2 context as tightly packed RGBA8 rows, top row first. */
export function readbackWebGL2(
	gl: WebGL2RenderingContext,
	width: number,
	height: number,
): Uint8Array {
	const rowBytes = width * BYTES_PER_PIXEL;
	const bottomUp = new Uint8Array(rowBytes * height);
	gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bottomUp);
	const out = new Uint8Array(bottomUp.length);
	for (let y = 0; y < height; y++) {
		out.set(bottomUp.subarray(y * rowBytes, (y + 1) * rowBytes), (height - 1 - y) * rowBytes);
	}
	return out;
}

/**
 * Where the bytes of a draw list's `ReadBuffer` commands land: engine memory, through the frame
 * replay's own views, and the control slot that each read raises once its bytes are in place, so
 * the sketch thread knows that it may read them. Both backends deliver through it.
 */
export class ReadSink {
	constructor(
		private readonly views: MemoryViews,
		private readonly slots: Int32Array,
	) {}

	/** The whole engine memory as bytes, for a backend that reads a buffer straight into it. */
	get bytes(): Uint8Array {
		return this.views.heap(Uint8Array);
	}

	/** Copies a read's bytes into engine memory at `destination`, then marks the read done. */
	deliver(bytes: Uint8Array, destination: number, slot: number): void {
		this.bytes.set(bytes, destination);
		this.done(slot);
	}

	/** Marks a read done, once its bytes are in engine memory: its control slot rises by one. */
	done(slot: number): void {
		Atomics.add(this.slots, slot, 1);
	}

	/** Marks a read as failed for good, so what waits for its slot stops waiting. */
	failed(slot: number): void {
		Atomics.store(this.slots, slot, READ_FAILED);
	}
}
