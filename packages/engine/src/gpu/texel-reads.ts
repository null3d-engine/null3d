// What the reads of textures' first levels (`ReadImage`) share on both GPU paths: the wait for
// their code, which loads with the first read, where their texels go, and how much of them the
// thread that draws copies out in one frame.

import { messageOf } from '../errors/message';
import type { ImageTable } from '../shared/images';

/** The words of a `ReadImage` command: its texture, layer, width, height and read id. */
const READ_WORDS = 5;

/**
 * The most bytes of a read's texels that the thread that draws copies out in one frame, so a read
 * of a large texture spreads its copy over a few frames and no frame stalls on it.
 */
export const TEXEL_BAND_BYTES = 2 * 1024 * 1024;

/**
 * The memory that a read's texels go to: shared memory where the page is cross-origin isolated, so
 * the sketch's thread hands the same texels to every job worker that plans with them and nothing
 * copies them; otherwise a buffer of its own, which moves to the sketch's thread.
 */
export function texelStore(bytes: number): Uint8Array {
	return new Uint8Array(
		globalThis.crossOriginIsolated === true ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes),
	);
}

/** The rows from `row` that one frame's copy takes: at least one, at most a band's bytes. */
export function bandEnd(row: number, height: number, rowBytes: number): number {
	return Math.min(height, row + Math.max(1, Math.floor(TEXEL_BAND_BYTES / rowBytes)));
}

/**
 * What a GPU path's read code takes from the files that a worker downloads at its start, which
 * hand it over. The read code imports none of them at run time: the bundler moves the start's
 * modules that such a file imports into files of their own, which the start then downloads too.
 */
export interface ReadHelpers {
	readonly bandEnd: typeof bandEnd;
	readonly texelStore: typeof texelStore;
	readonly messageOf: typeof messageOf;
}

const READ_HELPERS: ReadHelpers = { bandEnd, texelStore, messageOf };

/**
 * A GPU path's reads of textures' first levels, whose code `load` loads with the first read, so a
 * page that reads no texels downloads none of it. A read that comes before the code waits, and the
 * first frame after the code loads runs it.
 */
export class LoadedReads<Reads> {
	/** The path's reads, once their code has loaded. */
	reads: Reads | undefined;
	/** The words of each read that waits for the code. */
	private readonly waiting: number[] = [];
	private loading = false;

	constructor(
		private readonly load: (helpers: ReadHelpers) => Promise<Reads>,
		private readonly images: ImageTable,
	) {}

	/**
	 * The path's reads, or undefined once the read at `a` of `words` waits for their code, which
	 * the first such read starts to load. A failed load answers every read that waits with why.
	 */
	orWait(words: ArrayLike<number>, a: number): Reads | undefined {
		if (this.reads) return this.reads;
		for (let k = 0; k < READ_WORDS; k++) this.waiting.push(words[a + k] as number);
		if (this.loading) return undefined;
		this.loading = true;
		this.load(READ_HELPERS).then(
			(reads) => {
				this.reads = reads;
			},
			(error: unknown) => {
				this.loading = false;
				const waiting = this.waiting.splice(0);
				for (let k = 0; k < waiting.length; k += READ_WORDS)
					this.images.sendTexels(
						waiting[k + READ_WORDS - 1] as number,
						`the texel read code did not download: ${messageOf(error)}`,
					);
			},
		);
		return undefined;
	}

	/** Runs each read that waited for the code with `read`, once the code has loaded. */
	runWaiting(read: (words: ArrayLike<number>, a: number) => void): void {
		if (!this.reads || this.waiting.length === 0) return;
		const waiting = this.waiting.splice(0);
		for (let k = 0; k < waiting.length; k += READ_WORDS) read(waiting, k);
	}
}
