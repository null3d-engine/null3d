// The reads of textures' first levels that draw lists ask for (`ReadImage`) on the WebGL2 path,
// which load with the first read. The backend binds the layer to read: an 8-bit RGBA layer as
// stored, or any other format drawn into a spare first. `readPixels` then puts the texels in a pixel
// pack buffer behind a fence, and once the GPU has run it their rows go to the sketch's thread
// through the image table in bands, a few megabytes a frame, so a read never stalls the GPU. Reads
// happen while a mesh plans its levels, never in every frame, so each read makes its own buffer
// and frees it.

import type { ImageTable } from '../../shared/images';
import type { ReadHelpers } from '../texel-reads';

/** GL's sized internal formats whose sampling decodes sRGB, which a read keeps as stored. */
const SRGB_FORMATS: ReadonlySet<number> = new Set([
	0x8c43, // SRGB8_ALPHA8
	0x93d0, // COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR
	0x8e8d, // COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT
	0x9275, // COMPRESSED_SRGB8_ETC2
	0x9279, // COMPRESSED_SRGB8_ALPHA8_ETC2_EAC
]);

/** Why a read that cannot run fails, by a short name: its texture has gone, or the copy shader. */
const READ_FAILURES = {
	gone: 'the texture was destroyed before its texels were read',
	shader: 'the texel copy shader is absent',
} as const;

/** A read whose texels wait in a pixel pack buffer for the GPU, or go out in bands. */
interface PendingRead {
	id: number;
	buffer: WebGLBuffer;
	width: number;
	height: number;
	/** The fence after the read, until it signals. */
	fence: WebGLSync | null;
	/** The texels so far, once the fence has signalled. */
	data?: Uint8Array;
	/** The next row to copy out of the buffer. */
	row: number;
}

/** The reads of a WebGL2 backend's frames, from their `readPixels` to their texels' hand-over. */
export class ImageReads {
	private readonly pending: PendingRead[] = [];
	/** Where one band of a read's rows comes out of its buffer. */
	private bandBytes = new Uint8Array(0);

	constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly images: ImageTable,
		private readonly helpers: ReadHelpers,
	) {}

	/** True when a layer of GL's sized format `internal` reads as stored, without a draw. */
	copiesOut(internal: number): boolean {
		return internal === this.gl.RGBA8 || internal === this.gl.SRGB8_ALPHA8;
	}

	/**
	 * True when GL's sized format `internal` decodes sRGB. A read binds such a layer as sRGB 8-bit
	 * RGBA, so a draw's sampling decodes the texels and its target encodes them again, and the read
	 * keeps the stored values.
	 */
	srgb(internal: number): boolean {
		return SRGB_FORMATS.has(internal);
	}

	/**
	 * Reads `width` by `height` texels of the read framebuffer's `attachment` into a new pixel pack
	 * buffer, behind a fence that `flush` waits for.
	 */
	record(attachment: number, width: number, height: number, id: number): void {
		const gl = this.gl;
		const buffer = gl.createBuffer();
		if (!buffer) throw new Error('WebGL2 could not create a buffer');
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
		gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ);
		gl.readBuffer(attachment);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
		const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
		this.pending.push({ id, buffer, width, height, fence, row: 0 });
	}

	/** Answers a read that cannot run with why, by its short name in `READ_FAILURES`. */
	fail(id: number, why: keyof typeof READ_FAILURES): void {
		this.images.sendTexels(id, READ_FAILURES[why]);
	}

	/**
	 * Copies one band of rows out of each read whose fence has signalled, so a read never stalls
	 * the GPU and a large one spreads its copy over frames, and hands over each finished read.
	 */
	flush(): void {
		const reads = this.pending;
		if (reads.length === 0) return;
		const gl = this.gl;
		let kept = 0;
		for (const read of reads) {
			if (read.fence) {
				const status = gl.clientWaitSync(read.fence, 0, 0);
				if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) {
					reads[kept++] = read;
					continue;
				}
				gl.deleteSync(read.fence);
				read.fence = null;
				read.data = this.helpers.texelStore(read.width * read.height * 4);
			}
			const data = read.data as Uint8Array;
			const rowBytes = read.width * 4;
			const end = this.helpers.bandEnd(read.row, read.height, rowBytes);
			const bytes = (end - read.row) * rowBytes;
			// WebGL may refuse a view on shared memory, so the band comes out through a copy.
			if (this.bandBytes.length < bytes) this.bandBytes = new Uint8Array(bytes);
			gl.bindBuffer(gl.COPY_READ_BUFFER, read.buffer);
			gl.getBufferSubData(gl.COPY_READ_BUFFER, read.row * rowBytes, this.bandBytes, 0, bytes);
			gl.bindBuffer(gl.COPY_READ_BUFFER, null);
			data.set(this.bandBytes.subarray(0, bytes), read.row * rowBytes);
			read.row = end;
			if (end < read.height) {
				reads[kept++] = read;
				continue;
			}
			gl.deleteBuffer(read.buffer);
			this.images.sendTexels(read.id, { width: read.width, height: read.height, data });
		}
		reads.length = kept;
		// The band's copy is as large as a band, so it goes with the last read.
		if (kept === 0) this.bandBytes = new Uint8Array(0);
	}

	/** Frees the reads under way, whose texels never come: the backend stops. */
	destroy(): void {
		const gl = this.gl;
		for (const read of this.pending) {
			gl.deleteBuffer(read.buffer);
			if (read.fence) gl.deleteSync(read.fence);
		}
		this.pending.length = 0;
	}
}
