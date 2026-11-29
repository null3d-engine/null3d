// Limits on what one untrusted file may make the engine allocate, shared by every reader of model
// and texture files: the glTF parser and its meshopt decoding, the KTX2 transcoder, and each later
// decoder (Draco, WebP and AVIF images, UASTC HDR textures). A reader checks every count against
// these limits before it allocates, so a small hostile file fails fast with a coded error instead
// of filling memory or holding a thread for minutes.
//
// The module imports nothing, so a worker's bundle and a loader that loads on first use can each
// hold their own copy.

/** The limits of one file. `.dev/decisions/D-59-file-limits.md` gives each value's reason. */
export interface FileLimits {
	/**
	 * The most bytes that one decoded array or texture may hold: an accessor, a triangle list made
	 * from a strip, or one texture's texels with every level and layer. It is WebGPU's portable
	 * limit on a buffer's size. A decoded block that arrays are read out of, such as a compressed
	 * buffer view, never becomes one buffer, so the file's total bounds it instead.
	 */
	readonly itemBytes: number;
	/** The bytes that any model file may decode to, however small it is. */
	readonly modelFloorBytes: number;
	/** Bytes that each byte of a model file and its buffers may add to `modelFloorBytes`. */
	readonly modelRatio: number;
	/** The most bytes that any model file may decode to, however large it is. */
	readonly modelCapBytes: number;
	/** The most layers that one texture file may hold: WebGPU's default limit on array layers. */
	readonly textureLayers: number;
	/**
	 * The longest side of an image that becomes a texture: the engine's largest texture, which
	 * WebGPU's compatibility mode sets. A device's `textures.maxSize` can be smaller.
	 */
	readonly textureSide: number;
	/** The longest side of an image that decodes for any other use: browsers' largest canvas. */
	readonly imageSide: number;
}

const MIB = 1024 * 1024;

/** The engine's limits for every file it reads. */
export const FILE_LIMITS: FileLimits = {
	itemBytes: 256 * MIB,
	modelFloorBytes: 64 * MIB,
	modelRatio: 32,
	modelCapBytes: 1024 * MIB,
	textureLayers: 256,
	textureSide: 4096,
	imageSide: 16384,
};

/** The range of a page's cap on what one file may decode to, in MiB. */
export const DECODED_MEMORY_MIB = { min: 64, max: 16384 } as const;

/**
 * The limits with another cap on what one file may decode to, which a page sets for a scene of
 * large textures. Undefined keeps the engine's own cap.
 */
export function fileLimitsWithCap(capMiB: number | undefined): FileLimits {
	return capMiB === undefined ? FILE_LIMITS : { ...FILE_LIMITS, modelCapBytes: capMiB * MIB };
}

/**
 * The decoded bytes that a model file of `sourceBytes` bytes, its buffers included, may make:
 * the floor, plus the ratio times the file's bytes, up to the cap.
 */
export function modelAllowance(sourceBytes: number, limits: FileLimits = FILE_LIMITS): number {
	return Math.min(limits.modelCapBytes, limits.modelFloorBytes + limits.modelRatio * sourceBytes);
}

/**
 * The decoded bytes that one file has left. Each reader takes its bytes before it allocates
 * them; `fail` throws the reader's own coded error, so the glTF parser refuses with E1416 and
 * the texture loaders with E1412.
 */
export class FileBudget {
	/** The bytes taken so far. */
	used = 0;
	/** The bytes the file may decode to in all. */
	readonly allowance: number;

	constructor(
		sourceBytes: number,
		private readonly fail: (reason: string) => never,
		readonly limits: FileLimits = FILE_LIMITS,
	) {
		this.allowance = modelAllowance(sourceBytes, limits);
	}

	/**
	 * Takes `bytes` for one array or texture that `what` names, or throws through `fail` when it
	 * is larger than one item may be, or more than the file has left.
	 */
	take(bytes: number, what: string): void {
		if (!(bytes <= this.limits.itemBytes))
			this.fail(
				`${what} decodes to ${describe(bytes)}, more than the ${describe(this.limits.itemBytes)} that one array or texture may hold`,
			);
		this.takeBlock(bytes, what);
	}

	/**
	 * Takes `bytes` for a block that the reader decodes and then reads arrays out of, such as a
	 * compressed buffer view that packs many index lists. No GPU buffer holds the block whole, so
	 * only the file's total bounds it. Each array read out of it still meets the per-item limit.
	 */
	takeBlock(bytes: number, what: string): void {
		if (!(this.used + bytes <= this.allowance))
			this.fail(
				`${what} would bring what the file decodes to ${describe(this.used + bytes)}, more than the ${describe(this.allowance)} that a file of its size may decode to`,
			);
		this.used += bytes;
	}
}

/** Bytes in words: whole MiB from 1 MiB up, else bytes. */
function describe(bytes: number): string {
	if (!Number.isFinite(bytes)) return 'more bytes than a number holds';
	return bytes >= MIB
		? `${(bytes / MIB).toLocaleString('en-US', { maximumFractionDigits: 1 })} MiB`
		: `${bytes.toLocaleString('en-US')} bytes`;
}

/**
 * The width and height that a PNG, JPEG, WebP or AVIF file's header gives, or undefined for
 * another format or a header that is cut short. A PNG gives them in its IHDR chunk, a JPEG in its
 * frame header (SOF), after any segments before it, a WebP in its first chunk, and an AVIF in the
 * image spatial extents (`ispe`) of its item properties. A decoder reads them before it decodes,
 * so a small file that claims a huge image fails before the browser allocates its pixels.
 */
export function imageSize(bytes: Uint8Array): [width: number, height: number] | undefined {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const word = (at: number) => (at + 4 <= bytes.length ? view.getUint32(at) : -1);
	const half = (at: number) => (at + 2 <= bytes.length ? view.getUint16(at) : -1);
	if (word(0) === RIFF && word(8) === WEBP) return webpSize(bytes, view);
	if (word(4) === FTYP) return avifSize(bytes, view);
	if (word(0) === PNG_SIGNATURE[0] && word(4) === PNG_SIGNATURE[1]) {
		if (word(12) !== IHDR) return undefined;
		const [width, height] = [word(16), word(20)];
		return width < 0 || height < 0 ? undefined : [width, height];
	}
	if (half(0) !== JPEG_START) return undefined;
	// Each segment after the start: a marker of 0xFF and its kind, then its length, which counts
	// the two length bytes and not the marker.
	for (let at = 2; at + 4 <= bytes.length; ) {
		if (bytes[at] !== 0xff) return undefined;
		const kind = bytes[at + 1] as number;
		if (kind === 0xff) {
			at++;
			continue;
		}
		if (JPEG_FRAMES.has(kind)) {
			const [height, width] = [half(at + 5), half(at + 7)];
			return width < 0 || height < 0 ? undefined : [width, height];
		}
		const length = half(at + 2);
		if (length < 2) return undefined;
		at += 2 + length;
	}
	return undefined;
}

/**
 * The size of a WebP file: from the frame header of lossy data (`VP8 `), the header of lossless
 * data (`VP8L`), or the canvas of the extended format (`VP8X`).
 */
function webpSize(bytes: Uint8Array, view: DataView): [number, number] | undefined {
	const kind = bytes.length >= 30 ? view.getUint32(12) : -1;
	if (kind === VP8 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
		return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
	if (kind === VP8L && bytes[20] === 0x2f) {
		const bits = view.getUint32(21, true);
		return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
	}
	if (kind === VP8X) {
		const side = (at: number) =>
			((bytes[at] as number) |
				((bytes[at + 1] as number) << 8) |
				((bytes[at + 2] as number) << 16)) +
			1;
		return [side(24), side(27)];
	}
	return undefined;
}

/**
 * The size of an AVIF file: the largest width and the largest height of the image spatial
 * extents in its item properties (`meta`, `iprp`, `ipco`, then `ispe`). A file has one for each
 * image it holds, such as an alpha plane or the tiles of a grid, and the largest is the image that
 * shows. Undefined for a file of another brand, or one whose boxes give no size.
 */
function avifSize(bytes: Uint8Array, view: DataView): [number, number] | undefined {
	const end = bytes.length;
	const word = (at: number) => (at + 4 <= end ? view.getUint32(at) : -1);
	// The file type box lists its major brand, a version, then its compatible brands.
	const ftypEnd = Math.min(end, word(0));
	let avif = false;
	for (let at = 8; at + 4 <= ftypEnd; at += at === 8 ? 8 : 4)
		if (word(at) === AVIF || word(at) === AVIS) avif = true;
	if (!avif) return undefined;
	let width = 0;
	let height = 0;
	/** Walks the boxes from `from` to `to`, and goes into each that `path` names in turn. */
	const walk = (from: number, to: number, path: readonly number[]): void => {
		for (let at = from; at + 8 <= to; ) {
			let size = word(at);
			const type = word(at + 4);
			let header = 8;
			if (size === 1) {
				// A 64-bit size, which no image header needs past 4 GiB.
				if (word(at + 8) !== 0) return;
				size = word(at + 12);
				header = 16;
			} else if (size === 0) size = to - at;
			if (size < header || at + size > to) size = to - at;
			if (type === ISPE && path.length === 0 && size >= header + 12) {
				width = Math.max(width, word(at + header + 4));
				height = Math.max(height, word(at + header + 8));
			} else if (type === path[0]) {
				// The meta box is a full box, with four bytes of version and flags first.
				const skip = type === META ? 4 : 0;
				walk(at + header + skip, at + size, path.slice(1));
			}
			if (size <= 0) return;
			at += size;
		}
	};
	walk(ftypEnd > 0 ? ftypEnd : end, end, [META, IPRP, IPCO]);
	return width > 0 && height > 0 ? [width, height] : undefined;
}

// The four-character codes of the WebP and AVIF headers, as big-endian words.
const RIFF = 0x52494646;
const WEBP = 0x57454250;
const VP8 = 0x56503820;
const VP8L = 0x5650384c;
const VP8X = 0x56503858;
const FTYP = 0x66747970;
const AVIF = 0x61766966;
const AVIS = 0x61766973;
const META = 0x6d657461;
const IPRP = 0x69707270;
const IPCO = 0x6970636f;
const ISPE = 0x69737065;

/** The eight bytes that start every PNG file, as two big-endian words. */
const PNG_SIGNATURE = [0x89504e47, 0x0d0a1a0a] as const;
/** The type of a PNG's first chunk, which holds its size. */
const IHDR = 0x49484452;
/** The marker that starts every JPEG file. */
const JPEG_START = 0xffd8;
/** The JPEG markers of a frame header (SOF0 to SOF15, less DHT, JPG and DAC), which give the size. */
const JPEG_FRAMES: ReadonlySet<number> = new Set([
	0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/**
 * Why an image whose header gives `size` is refused before it decodes, or undefined: a side
 * longer than `maxSide`.
 */
export function imageTooLarge(
	size: readonly [number, number] | undefined,
	maxSide: number,
): string | undefined {
	if (!size) return undefined;
	const [width, height] = size;
	if (width > maxSide || height > maxSide)
		return `its header gives ${width} x ${height} pixels, larger than the ${maxSide} a side that it may have`;
	return undefined;
}
