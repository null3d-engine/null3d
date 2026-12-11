// The reads of textures' first levels that the sketch's thread asks the thread that draws for, and
// their answers. Only the group-card code reads texels, and it makes the reads on its first plan,
// so a sketch that reads none downloads none of this.

import type { ReadTexelsResult } from '../shared/images';
import type { CoreMemory } from './memory';
import type { Texture } from './textures';

/** The most frames that a read of a texture's texels waits for them before it fails. */
export const TEXEL_READ_FRAMES = 1200;

/** A read of a texture's first level that waits for its texels. */
interface TexelRead {
	texture: Texture;
	/** The frames that the read has waited since it was asked for. */
	waited: number;
	promise: Promise<ReadTexelsResult>;
	resolve: (texels: ReadTexelsResult) => void;
	reject: (error: Error) => void;
}

/** The reads of a scene's textures' texels that wait for the thread that draws, by read id. */
export class TextureReads {
	private readonly waiting = new Map<number, TexelRead>();
	/** The id of the last read that the core was asked for. */
	private lastId = 0;

	constructor(private readonly core: CoreMemory) {}

	/**
	 * The texels of the first level of `texture` on the GPU, as 8-bit RGBA with rows from the top: a
	 * texture of one layer and any format, once its texels are on the GPU. A progressive texture's
	 * read waits for its full chain; a texture whose largest levels the memory budget dropped reads
	 * at the size that the GPU holds. Where the page is cross-origin isolated, the texels are in
	 * shared memory, and reads of one texture that wait at once share one read. Rejects when the
	 * texture goes first, and when the read waits more than `TEXEL_READ_FRAMES` frames.
	 */
	read(texture: Texture): Promise<ReadTexelsResult> {
		if (!texture.live) return Promise.reject(new Error('the texture is destroyed'));
		if (globalThis.crossOriginIsolated === true)
			for (const read of this.waiting.values()) if (read.texture === texture) return read.promise;
		let settle!: Pick<TexelRead, 'resolve' | 'reject'>;
		const promise = new Promise<ReadTexelsResult>((resolve, reject) => {
			settle = { resolve, reject };
		});
		this.ask({ texture, waited: 0, promise, ...settle });
		return promise;
	}

	/** Takes the texels of a read, or why it failed, from the thread that draws. */
	take(id: number, result: ReadTexelsResult | string): void {
		const read = this.waiting.get(id);
		if (!read) return;
		this.waiting.delete(id);
		if (typeof result === 'string') read.reject(new Error(result));
		else read.resolve(result);
	}

	/**
	 * Asks again for the texels of every read that waits, under new ids: a new GPU device holds none
	 * of the old one's reads, and answers to the old ids are dropped.
	 */
	reset(): void {
		const reads = [...this.waiting.values()];
		this.waiting.clear();
		for (const read of reads) {
			read.waited = 0;
			this.ask(read);
		}
	}

	/** Rejects the reads of `texture`, which was destroyed before its texels came. */
	drop(texture: Texture): void {
		for (const [id, read] of this.waiting)
			if (read.texture === texture) {
				this.waiting.delete(id);
				read.reject(new Error('the texture was destroyed before its texels were read'));
			}
	}

	/** Counts a frame, and rejects the reads that waited more than the limit of frames. */
	poll(): void {
		for (const [id, read] of this.waiting)
			if (++read.waited > TEXEL_READ_FRAMES) {
				this.waiting.delete(id);
				read.reject(
					new Error(
						`its texels were not on the GPU within ${TEXEL_READ_FRAMES} frames of the read`,
					),
				);
			}
	}

	/** Asks the core for a read's texels under a new id. */
	private ask(read: TexelRead): void {
		const id = ++this.lastId;
		if (this.core.glue.readTexels(read.texture.handle, id) !== 0) {
			read.reject(this.core.failure('textures.readTexels', 'a texture'));
			return;
		}
		this.waiting.set(id, read);
	}
}
