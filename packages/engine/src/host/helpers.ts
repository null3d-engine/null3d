// Helpers that the native host side builds in TypeScript: the text codec fallback, headers, blobs,
// responses, abort controllers, structured clone and base64. Web contexts use the browser's own
// versions of these through web.ts.

import type {
	HostAbortControllerLike,
	HostAbortSignalLike,
	HostBlobLike,
	HostBlobPart,
	HostHeadersInit,
	HostHeadersLike,
	HostImageBitmapLike,
	HostImageBitmapOptions,
	HostImageDataLike,
	HostResponseBody,
	HostResponseInit,
	HostResponseLike,
} from './types.ts';

/** Reads an ArrayBuffer or byte view as an ArrayBuffer, copying a partial view. */
export function toArrayBuffer(value: unknown): ArrayBuffer {
	if (value instanceof ArrayBuffer) return value;
	if (ArrayBuffer.isView(value)) {
		const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		if (
			value.buffer instanceof ArrayBuffer &&
			value.byteOffset === 0 &&
			value.byteLength === value.buffer.byteLength
		)
			return value.buffer;
		const copy = new Uint8Array(view.byteLength);
		copy.set(view);
		return copy.buffer;
	}
	throw new TypeError('UTF-8 decode expects an ArrayBuffer or a byte view.');
}

/** The text codec that blobs and responses use to turn between text and bytes. */
export interface TextCodec {
	encode(text: string): Uint8Array;
	decode(bytes: Uint8Array, fatal?: boolean): string;
}

function encodeUtf8(text: string): Uint8Array {
	const bytes: number[] = [];
	for (let i = 0; i < text.length; i++) {
		let code = text.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
			const next = text.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
				i++;
			}
		}
		if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
		if (code < 0x80) bytes.push(code);
		else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
		else if (code < 0x10000)
			bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
		else
			bytes.push(
				0xf0 | (code >> 18),
				0x80 | ((code >> 12) & 0x3f),
				0x80 | ((code >> 6) & 0x3f),
				0x80 | (code & 0x3f),
			);
	}
	return Uint8Array.from(bytes);
}

function decodeUtf8(bytes: Uint8Array, fatal = false): string {
	const chunks: string[] = [];
	const invalid = (): void => {
		if (fatal) throw new TypeError('The encoded data is not valid UTF-8.');
		chunks.push('\ufffd');
	};
	let i = 0;
	while (i < bytes.length) {
		const first = bytes[i] as number;
		if (first < 0x80) {
			chunks.push(String.fromCharCode(first));
			i += 1;
			continue;
		}
		let needed = 0;
		let code = 0;
		let lower = 0x80;
		let upper = 0xbf;
		if (first >= 0xc2 && first <= 0xdf) {
			needed = 1;
			code = first & 0x1f;
		} else if (first === 0xe0) {
			needed = 2;
			code = first & 0x0f;
			lower = 0xa0;
		} else if (first >= 0xe1 && first <= 0xec) {
			needed = 2;
			code = first & 0x0f;
		} else if (first === 0xed) {
			needed = 2;
			code = first & 0x0f;
			upper = 0x9f;
		} else if (first >= 0xee && first <= 0xef) {
			needed = 2;
			code = first & 0x0f;
		} else if (first === 0xf0) {
			needed = 3;
			code = first & 0x07;
			lower = 0x90;
		} else if (first >= 0xf1 && first <= 0xf3) {
			needed = 3;
			code = first & 0x07;
		} else if (first === 0xf4) {
			needed = 3;
			code = first & 0x07;
			upper = 0x8f;
		} else {
			invalid();
			i += 1;
			continue;
		}
		i += 1;
		let valid = true;
		for (let j = 0; j < needed; j++) {
			const byte = bytes[i];
			if (byte === undefined) {
				valid = false;
				break;
			}
			const minimum = j === 0 ? lower : 0x80;
			const maximum = j === 0 ? upper : 0xbf;
			if (byte < minimum || byte > maximum) {
				valid = false;
				break;
			}
			code = (code << 6) | (byte & 0x3f);
			i += 1;
		}
		if (!valid) {
			invalid();
			continue;
		}
		if (code <= 0xffff) chunks.push(String.fromCharCode(code));
		else {
			const offset = code - 0x10000;
			chunks.push(String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff)));
		}
	}
	return chunks.join('');
}

/** The TypeScript UTF-8 codec, for standalone helper use and as a fallback. */
export const utf8Codec: TextCodec = { encode: encodeUtf8, decode: decodeUtf8 };

/** The browser Headers operations, in TypeScript for the native host. */
export class HostHeaders implements HostHeadersLike {
	private readonly list = new Map<string, string>();

	constructor(init?: HostHeadersInit) {
		if (init === undefined) return;
		if (typeof init === 'string')
			throw new TypeError("Failed to construct 'Headers': the initializer must not be a string.");
		if (Array.isArray(init)) {
			for (const pair of init) this.append(String(pair[0]), String(pair[1]));
			return;
		}
		if (typeof (init as HostHeadersLike).entries === 'function') {
			for (const [name, value] of (init as HostHeadersLike).entries()) this.append(name, value);
			return;
		}
		for (const [name, value] of Object.entries(init as Record<string, string>))
			this.append(name, String(value));
	}

	private normalize(name: string): string {
		return String(name).trim().toLowerCase();
	}

	private normalizeValue(value: string): string {
		return String(value).trim();
	}

	append(name: string, value: string): void {
		const key = this.normalize(name);
		const next = this.normalizeValue(value);
		const old = this.list.get(key);
		this.list.set(key, old === undefined ? next : `${old}, ${next}`);
	}

	delete(name: string): void {
		this.list.delete(this.normalize(name));
	}

	get(name: string): string | null {
		return this.list.get(this.normalize(name)) ?? null;
	}

	has(name: string): boolean {
		return this.list.has(this.normalize(name));
	}

	set(name: string, value: string): void {
		this.list.set(this.normalize(name), this.normalizeValue(value));
	}

	sorted(): [string, string][] {
		return [...this.list.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	}

	*entries(): IterableIterator<[string, string]> {
		for (const pair of this.sorted()) yield [pair[0], pair[1]];
	}

	*keys(): IterableIterator<string> {
		for (const pair of this.sorted()) yield pair[0];
	}

	*values(): IterableIterator<string> {
		for (const pair of this.sorted()) yield pair[1];
	}

	forEach(callback: (value: string, name: string, headers: HostHeadersLike) => void): void {
		for (const [name, value] of this.sorted()) callback(value, name, this);
	}

	[Symbol.iterator](): IterableIterator<[string, string]> {
		return this.entries();
	}
}

interface BlobChunkBytes {
	readonly bytes: Uint8Array;
}

interface BlobChunkBlob {
	readonly blob: HostBlobLike;
	readonly length: number;
}

type BlobChunk = BlobChunkBytes | BlobChunkBlob;

function isArrayBufferLike(value: unknown): value is ArrayBuffer {
	if (value instanceof ArrayBuffer) return true;
	const kind = (value as { constructor?: { name?: string } } | null)?.constructor;
	return kind?.name === 'SharedArrayBuffer';
}

function chunkLength(chunk: BlobChunk): number {
	return 'bytes' in chunk ? chunk.bytes.byteLength : chunk.length;
}

function isBlobLike(value: unknown): value is HostBlobLike {
	if (value === null || typeof value !== 'object') return false;
	const blob = value as Partial<HostBlobLike>;
	return (
		typeof blob.size === 'number' &&
		typeof blob.type === 'string' &&
		typeof blob.arrayBuffer === 'function' &&
		typeof blob.slice === 'function'
	);
}

/**
 * A Blob in TypeScript for the native host. It copies the bytes that it is made from, as a browser
 * does, so a change to them, or a transfer of their buffer, does not reach the blob.
 */
export class HostBlob implements HostBlobLike {
	readonly type: string;
	readonly size: number;
	private readonly chunks: readonly BlobChunk[];
	private readonly codec: TextCodec;

	constructor(
		parts: readonly HostBlobPart[] = [],
		options: { type?: string } = {},
		codec: TextCodec = utf8Codec,
	) {
		this.codec = codec;
		this.type = (options.type ?? '').toLowerCase();
		this.chunks = HostBlob.chunksOf(parts, codec, false);
		this.size = this.chunks.reduce((total, chunk) => total + chunkLength(chunk), 0);
	}

	/**
	 * A blob that keeps the bytes of `parts` without a copy, for bytes that nothing else holds, such
	 * as a download's. A caller that keeps them neither changes them nor transfers their buffer
	 * while the blob is in use.
	 */
	static owning(
		parts: readonly HostBlobPart[],
		options: { type?: string } = {},
		codec: TextCodec = utf8Codec,
	): HostBlob {
		return HostBlob.fromChunks(
			HostBlob.chunksOf(parts, codec, true),
			(options.type ?? '').toLowerCase(),
			codec,
		);
	}

	/** The chunks of `parts`, with a copy of the bytes given, or with those bytes when `owned`. */
	private static chunksOf(
		parts: readonly HostBlobPart[],
		codec: TextCodec,
		owned: boolean,
	): BlobChunk[] {
		const chunks: BlobChunk[] = [];
		for (const part of parts) {
			if (typeof part === 'string') chunks.push({ bytes: codec.encode(part) });
			else if (part instanceof HostBlob) for (const chunk of part.chunks) chunks.push(chunk);
			else if (ArrayBuffer.isView(part) || isArrayBufferLike(part)) {
				const bytes = ArrayBuffer.isView(part)
					? new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
					: new Uint8Array(part);
				chunks.push({ bytes: owned ? bytes : bytes.slice() });
			} else if (isBlobLike(part)) chunks.push({ blob: part, length: Math.max(0, part.size) });
			else throw new TypeError('Blob parts must be strings, bytes or blobs.');
		}
		return chunks;
	}

	private static fromChunks(
		chunks: readonly BlobChunk[],
		type: string,
		codec: TextCodec,
	): HostBlob {
		const blob = Object.create(HostBlob.prototype) as HostBlob & {
			chunks: readonly BlobChunk[];
			codec: TextCodec;
		};
		Object.defineProperty(blob, 'type', { value: type, enumerable: true });
		Object.defineProperty(blob, 'size', {
			value: chunks.reduce((total, chunk) => total + chunkLength(chunk), 0),
			enumerable: true,
		});
		Object.defineProperty(blob, 'chunks', { value: chunks });
		Object.defineProperty(blob, 'codec', { value: codec });
		return blob;
	}

	/** The blob's bytes at once, or undefined when a part is another kind of blob that reads later. */
	bytesNow(): Uint8Array | undefined {
		const bytes = new Uint8Array(this.size);
		let offset = 0;
		for (const chunk of this.chunks) {
			if (!('bytes' in chunk)) return undefined;
			bytes.set(chunk.bytes, offset);
			offset += chunk.bytes.byteLength;
		}
		return bytes;
	}

	async arrayBuffer(): Promise<ArrayBuffer> {
		const bytes = new Uint8Array(this.size);
		let offset = 0;
		for (const chunk of this.chunks) {
			if ('bytes' in chunk) {
				bytes.set(chunk.bytes, offset);
				offset += chunk.bytes.byteLength;
				continue;
			}
			const buffer = await chunk.blob.arrayBuffer();
			const source = new Uint8Array(buffer);
			const length = Math.min(chunk.length, source.byteLength);
			bytes.set(source.subarray(0, length), offset);
			offset += length;
		}
		return bytes.buffer;
	}

	async text(): Promise<string> {
		return this.codec.decode(new Uint8Array(await this.arrayBuffer()), false);
	}

	/** A reader over the blob's bytes, as a response body exposes. */
	getReader(): {
		read(): Promise<{ done: boolean; value?: Uint8Array }>;
		cancel(): Promise<void>;
		releaseLock(): void;
	} {
		let done = false;
		return {
			read: async () => {
				if (done) return { done: true };
				done = true;
				return { done: false, value: new Uint8Array(await this.arrayBuffer()) };
			},
			cancel: async () => {},
			releaseLock: () => {},
		};
	}

	/** Writes the blob's bytes to a stream's sink, as a response body's pipeTo does. */
	async pipeTo(
		destination: {
			write?(chunk: Uint8Array): unknown;
			close?(): unknown;
			abort?(reason?: unknown): unknown;
			getWriter?(): {
				write?(chunk: Uint8Array): unknown;
				close?(): unknown;
				abort?(reason?: unknown): unknown;
			};
		},
		options?: {
			readonly signal?: {
				readonly aborted?: boolean;
				readonly reason?: unknown;
				throwIfAborted?(): void;
			};
		},
	): Promise<void> {
		const signal = options?.signal;
		if (signal?.aborted === true) throw signal.reason ?? new Error('This operation was aborted');
		signal?.throwIfAborted?.();
		const bytes = new Uint8Array(await this.arrayBuffer());
		const writer =
			typeof destination.getWriter === 'function' ? destination.getWriter() : destination;
		try {
			if (bytes.byteLength > 0) await writer.write?.(bytes);
			await writer.close?.();
		} catch (error) {
			await writer.abort?.(error);
			throw error;
		}
	}

	slice(start = 0, end = this.size, type = ''): HostBlob {
		const size = this.size;
		let from = Math.trunc(Number(start)) || 0;
		if (from < 0) from = Math.max(size + from, 0);
		else from = Math.min(from, size);
		let to = end === undefined ? size : Math.trunc(Number(end)) || 0;
		if (to < 0) to = Math.max(size + to, 0);
		else to = Math.min(to, size);
		if (to < from) to = from;
		const chunks: BlobChunk[] = [];
		let position = 0;
		for (const chunk of this.chunks) {
			const length = chunkLength(chunk);
			const chunkStart = position;
			const chunkEnd = position + length;
			position = chunkEnd;
			if (chunkEnd <= from || chunkStart >= to) continue;
			const localFrom = Math.max(from, chunkStart) - chunkStart;
			const localTo = Math.min(to, chunkEnd) - chunkStart;
			if ('bytes' in chunk) {
				chunks.push({ bytes: chunk.bytes.subarray(localFrom, localTo) });
			} else if (localFrom === 0 && localTo === length) {
				chunks.push(chunk);
			} else {
				chunks.push({
					blob: chunk.blob.slice(localFrom, localTo, chunk.blob.type),
					length: localTo - localFrom,
				});
			}
		}
		return HostBlob.fromChunks(chunks, type.toLowerCase(), this.codec);
	}
}

/**
 * A Response in TypeScript for the native host. Its body is a buffered blob with a reader, so it
 * copies the bytes that it is made from, and shares the bytes of a blob.
 */
export class HostResponse implements HostResponseLike {
	readonly ok: boolean;
	readonly status: number;
	readonly statusText: string;
	readonly url: string;
	readonly redirected: boolean;
	readonly headers: HostHeaders;
	readonly body: unknown;
	private readonly blobBody: HostBlob | undefined;
	private readonly codec: TextCodec;

	constructor(
		body?: HostResponseBody,
		init: HostResponseInit = {},
		codec: TextCodec = utf8Codec,
		url = '',
	) {
		this.codec = codec;
		this.headers = new HostHeaders(init.headers);
		this.status = init.status ?? 200;
		if (!Number.isInteger(this.status) || this.status < 200 || this.status > 599)
			throw new RangeError(`Invalid response status: ${this.status}`);
		this.statusText = init.statusText ?? '';
		this.url = url;
		this.redirected = init.redirected === true;
		this.ok = this.status >= 200 && this.status < 300;
		const type = this.headers.get('content-type') ?? (body instanceof HostBlob ? body.type : '');
		this.blobBody =
			body === undefined || body === null ? undefined : new HostBlob([body], { type }, codec);
		this.body = this.blobBody ?? null;
	}

	async arrayBuffer(): Promise<ArrayBuffer> {
		return (this.blobBody ?? new HostBlob([], {}, this.codec)).arrayBuffer();
	}

	async blob(): Promise<HostBlobLike> {
		return this.blobBody ?? new HostBlob([], {}, this.codec);
	}

	async text(): Promise<string> {
		return this.codec.decode(new Uint8Array(await this.arrayBuffer()), false);
	}

	async json(): Promise<unknown> {
		return JSON.parse(await this.text());
	}

	clone(): HostResponse {
		return new HostResponse(
			this.blobBody,
			{
				status: this.status,
				statusText: this.statusText,
				headers: this.headers,
				redirected: this.redirected,
			},
			this.codec,
			this.url,
		);
	}
}

function abortError(): Error {
	const error = new Error('This operation was aborted');
	error.name = 'AbortError';
	return error;
}

/** An abort signal in TypeScript for the native host. */
export class HostAbortSignal implements HostAbortSignalLike {
	aborted = false;
	reason: unknown = undefined;
	private readonly listeners = new Map<() => void, { once: boolean }>();

	addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void {
		if (type !== 'abort') return;
		if (typeof listener !== 'function')
			throw new TypeError('An abort listener must be a function.');
		if (!this.listeners.has(listener))
			this.listeners.set(listener, { once: options?.once === true });
	}

	removeEventListener(type: 'abort', listener: () => void): void {
		if (type !== 'abort') return;
		this.listeners.delete(listener);
	}

	throwIfAborted(): void {
		if (this.aborted) throw this.reason;
	}

	/** Marks the signal aborted and calls its listeners once each. */
	abort(reason?: unknown): void {
		if (this.aborted) return;
		this.aborted = true;
		this.reason = reason === undefined ? abortError() : reason;
		for (const [listener, options] of [...this.listeners]) {
			if (options.once) this.listeners.delete(listener);
			try {
				listener();
			} catch {
				// A listener that throws does not stop the others, as with a browser event.
			}
		}
	}
}

/** An abort controller in TypeScript for the native host. */
export class HostAbortController implements HostAbortControllerLike {
	readonly signal = new HostAbortSignal();

	abort(reason?: unknown): void {
		this.signal.abort(reason);
	}
}

/** ImageData in TypeScript for the native host. */
export class HostImageData implements HostImageDataLike {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8ClampedArray<ArrayBuffer>;
	readonly colorSpace = 'srgb';

	constructor(dataOrWidth: Uint8ClampedArray | number, widthOrHeight: number, height?: number) {
		if (typeof dataOrWidth === 'number') {
			const width = dataOrWidth;
			const tall = widthOrHeight;
			if (!Number.isInteger(width) || width < 0 || !Number.isInteger(tall) || tall < 0)
				throw new RangeError('ImageData width and height must be non-negative integers.');
			this.width = width;
			this.height = tall;
			this.data = new Uint8ClampedArray(width * tall * 4);
			return;
		}
		const width = widthOrHeight;
		const tall = height ?? (width > 0 ? dataOrWidth.length / (width * 4) : 0);
		if (
			!Number.isInteger(width) ||
			width <= 0 ||
			!Number.isInteger(tall) ||
			tall <= 0 ||
			dataOrWidth.length !== width * tall * 4
		)
			throw new RangeError('ImageData size does not match its data.');
		this.width = width;
		this.height = tall;
		this.data = dataOrWidth as Uint8ClampedArray<ArrayBuffer>;
	}
}

/** An object that a message moves but never copies, such as a message port. */
export abstract class HostMoveOnly {
	/** Tells this class from others for the type checker alone. */
	declare protected readonly moveOnly: true;
}

/** A decoded image in TypeScript for the native host, over the pixels that decodeImage returns. */
export class HostImageBitmap implements HostImageBitmapLike {
	readonly width: number;
	readonly height: number;
	readonly data: Uint8ClampedArray;
	readonly format: string;
	private closed = false;

	constructor(width: number, height: number, data: Uint8ClampedArray, format = 'rgba8') {
		this.width = width;
		this.height = height;
		this.data = data;
		this.format = format;
	}

	close(): void {
		this.closed = true;
	}

	get isClosed(): boolean {
		return this.closed;
	}

	/** What a message carries of the picture. */
	messageFields(): object {
		if (this.closed) throw dataCloneError();
		return this;
	}
}

function transformBitmap(
	source: HostImageBitmapLike,
	options?: HostImageBitmapOptions,
): HostImageBitmap {
	const sourceData = source.data;
	if (sourceData === undefined) throw new TypeError('The image has no decoded pixels.');
	let width = source.width;
	let height = source.height;
	if (width <= 0 || height <= 0) throw new RangeError('The image has no pixels.');
	if (sourceData.length !== width * height * 4)
		throw new RangeError('The image pixel data does not match its size.');
	let data = new Uint8ClampedArray(sourceData);
	const premultiply = options?.premultiplyAlpha;
	if (premultiply !== undefined && !['default', 'none', 'premultiply'].includes(premultiply))
		throw new TypeError(`Unsupported premultiplyAlpha value: ${String(premultiply)}`);
	const orientation = options?.imageOrientation;
	if (orientation !== undefined && orientation !== 'from-image' && orientation !== 'flipY')
		throw new Error(
			`null3D: createImageBitmap imageOrientation '${String(orientation)}' is not supported by the native host.`,
		);
	const resizeQuality = options?.resizeQuality;
	if (
		resizeQuality !== undefined &&
		resizeQuality !== 'low' &&
		resizeQuality !== 'medium' &&
		resizeQuality !== 'high'
	)
		throw new Error(
			`null3D: createImageBitmap resizeQuality '${String(resizeQuality)}' is not supported by the native host.`,
		);
	if (premultiply === 'premultiply') {
		for (let i = 0; i < data.length; i += 4) {
			const alpha = (data[i + 3] as number) / 255;
			data[i] = Math.round((data[i] as number) * alpha);
			data[i + 1] = Math.round((data[i + 1] as number) * alpha);
			data[i + 2] = Math.round((data[i + 2] as number) * alpha);
		}
	}
	if (options?.imageOrientation === 'flipY') {
		const row = width * 4;
		const copy = new Uint8ClampedArray(data.length);
		for (let y = 0; y < height; y++) {
			const target = (height - 1 - y) * row;
			copy.set(data.subarray(y * row, y * row + row), target);
		}
		data = copy;
	}
	const askedWidth = options?.resizeWidth;
	const askedHeight = options?.resizeHeight;
	if (askedWidth !== undefined || askedHeight !== undefined) {
		if (
			(askedWidth !== undefined && (!Number.isFinite(askedWidth) || askedWidth <= 0)) ||
			(askedHeight !== undefined && (!Number.isFinite(askedHeight) || askedHeight <= 0))
		)
			throw new RangeError('The requested image size must be positive and finite.');
		let targetWidth = width;
		let targetHeight = height;
		if (askedWidth !== undefined && askedHeight !== undefined) {
			targetWidth = Math.max(1, Math.round(askedWidth));
			targetHeight = Math.max(1, Math.round(askedHeight));
		} else if (askedWidth !== undefined) {
			targetWidth = Math.max(1, Math.round(askedWidth));
			targetHeight = Math.max(1, Math.round((height * targetWidth) / width));
		} else if (askedHeight !== undefined) {
			targetHeight = Math.max(1, Math.round(askedHeight));
			targetWidth = Math.max(1, Math.round((width * targetHeight) / height));
		}
		if (targetWidth !== width || targetHeight !== height) {
			const quality = options?.resizeQuality ?? 'low';
			const nearest = quality === 'low';
			const out = new Uint8ClampedArray(targetWidth * targetHeight * 4);
			for (let y = 0; y < targetHeight; y++) {
				const sy = ((y + 0.5) * height) / targetHeight - 0.5;
				const y0 = Math.min(height - 1, Math.max(0, Math.floor(sy)));
				const y1 = Math.min(height - 1, Math.max(0, Math.ceil(sy)));
				const fy = nearest ? 0 : Math.min(1, Math.max(0, sy - y0));
				for (let x = 0; x < targetWidth; x++) {
					const sx = ((x + 0.5) * width) / targetWidth - 0.5;
					const x0 = Math.min(width - 1, Math.max(0, Math.floor(sx)));
					const x1 = Math.min(width - 1, Math.max(0, Math.ceil(sx)));
					const fx = nearest ? 0 : Math.min(1, Math.max(0, sx - x0));
					const outAt = (y * targetWidth + x) * 4;
					const at00 = (y0 * width + x0) * 4;
					const at10 = (y0 * width + x1) * 4;
					const at01 = (y1 * width + x0) * 4;
					const at11 = (y1 * width + x1) * 4;
					for (let channel = 0; channel < 4; channel++) {
						const top =
							(data[at00 + channel] as number) * (1 - fx) + (data[at10 + channel] as number) * fx;
						const bottom =
							(data[at01 + channel] as number) * (1 - fx) + (data[at11 + channel] as number) * fx;
						out[outAt + channel] = Math.round(top * (1 - fy) + bottom * fy);
					}
				}
			}
			data = out;
			width = targetWidth;
			height = targetHeight;
		}
	}
	return new HostImageBitmap(width, height, data, source.format ?? 'rgba8');
}

/** Creates a decoded image from an already decoded native bitmap, with any options it asks for. */
export function transformDecodedImage(
	source: HostImageBitmapLike,
	options?: HostImageBitmapOptions,
): HostImageBitmap {
	return transformBitmap(source, options);
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
	const table = new Int16Array(128).fill(-1);
	for (let i = 0; i < BASE64.length; i++) table[BASE64.charCodeAt(i)] = i;
	return table;
})();

/** The btoa operation, in TypeScript for the native host. */
export function encodeBase64(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i += 3) {
		const a = text.charCodeAt(i);
		const b = i + 1 < text.length ? text.charCodeAt(i + 1) : undefined;
		const c = i + 2 < text.length ? text.charCodeAt(i + 2) : undefined;
		if (a > 255 || (b !== undefined && b > 255) || (c !== undefined && c > 255))
			throw new Error(
				"Failed to execute 'btoa': the string contains characters outside of the Latin1 range.",
			);
		out += BASE64.charAt(a >> 2);
		out += BASE64.charAt(((a & 3) << 4) | ((b ?? 0) >> 4));
		out += b === undefined ? '=' : BASE64.charAt(((b & 15) << 2) | ((c ?? 0) >> 6));
		out += c === undefined ? '=' : BASE64.charAt(c & 63);
	}
	return out;
}

/** The atob operation, in TypeScript for the native host. */
export function decodeBase64(text: string): string {
	const data = String(text).replace(/[\t\n\f\r ]+/g, '');
	let clean = data;
	if (clean.length % 4 === 0) {
		if (clean.endsWith('==')) clean = clean.slice(0, -2);
		else if (clean.endsWith('=')) clean = clean.slice(0, -1);
	}
	const fail = (): never => {
		const error = new Error("Failed to execute 'atob': the string is not correctly encoded.");
		error.name = 'InvalidCharacterError';
		throw error;
	};
	if (clean.length % 4 === 1) fail();
	const valueAt = (index: number): number => {
		const char = clean[index];
		if (char === undefined || char === '=') fail();
		const code = (char as string).charCodeAt(0);
		const value = code < 128 ? (BASE64_LOOKUP[code] as number) : -1;
		if (value < 0) fail();
		return value;
	};
	let out = '';
	for (let i = 0; i < clean.length; i += 4) {
		const a = valueAt(i);
		const b = valueAt(i + 1);
		const c = i + 2 < clean.length ? valueAt(i + 2) : undefined;
		const d = i + 3 < clean.length ? valueAt(i + 3) : undefined;
		out += String.fromCharCode((a << 2) | (b >> 4));
		if (c !== undefined) out += String.fromCharCode(((b & 15) << 4) | (c >> 2));
		if (c !== undefined && d !== undefined) out += String.fromCharCode(((c & 3) << 6) | d);
	}
	return out;
}

/** The kinds of error that a copy keeps. Each other error arrives as an Error with its own name. */
const ERROR_KINDS = [TypeError, RangeError, ReferenceError, SyntaxError, EvalError, URIError];

/** A new error of the same kind with the name, the message and the stack of the given one. */
export function copyError(value: Error): Error {
	const Kind = ERROR_KINDS.find((kind) => kind.name === value.name) ?? Error;
	const out = new Kind(value.message);
	if (out.name !== value.name) out.name = value.name;
	if (typeof value.stack === 'string') out.stack = value.stack;
	return out;
}

function cloneError(
	value: Error,
	seen: Map<object, unknown>,
	transfer: Set<ArrayBuffer> | undefined,
	detach: Set<ArrayBuffer>,
): Error {
	const out = copyError(value);
	seen.set(value, out);
	if ('cause' in value)
		(out as Error & { cause?: unknown }).cause = cloneGeneric(
			(value as Error & { cause?: unknown }).cause,
			seen,
			transfer,
			detach,
		);
	return out;
}

/** The WebAssembly objects that hold engine state, which no copy carries between contexts. */
const WEBASSEMBLY_TYPES = ['Module', 'Instance', 'Memory', 'Table', 'Global', 'Tag'].flatMap(
	(name) => {
		const type = (globalThis as { WebAssembly?: Record<string, unknown> }).WebAssembly?.[name];
		return typeof type === 'function' ? [type as abstract new (...args: never[]) => object] : [];
	},
);

/**
 * True for shared memory and WebAssembly objects. The native host's contexts share no memory, so a
 * copy refuses them, as a browser does on a page without cross-origin isolation. Shared memory is
 * known by its tag, because a host may hide the SharedArrayBuffer constructor.
 */
function unshareable(value: object): boolean {
	if (Object.prototype.toString.call(value) === '[object SharedArrayBuffer]') return true;
	for (const type of WEBASSEMBLY_TYPES) if (value instanceof type) return true;
	return false;
}

/** True for an object that no message can copy. */
export function neverCopied(value: object): boolean {
	return (
		value instanceof Promise ||
		value instanceof WeakMap ||
		value instanceof WeakSet ||
		value instanceof HostMoveOnly ||
		value instanceof Symbol ||
		unshareable(value)
	);
}

/** True for a number, text, boolean or big integer in an object of its own. */
export function isBoxed(value: object): boolean {
	return (
		value instanceof Number ||
		value instanceof String ||
		value instanceof Boolean ||
		value instanceof BigInt
	);
}

function cloneBuffer(
	value: ArrayBuffer,
	transfer: Set<ArrayBuffer> | undefined,
	detach: Set<ArrayBuffer>,
): ArrayBuffer {
	if (transfer?.has(value)) {
		transfer.delete(value);
		detach.add(value);
	}
	return value.slice(0);
}

/** The error of a value that a copy cannot carry. */
function dataCloneError(): Error {
	const error = new Error('The value could not be cloned.');
	error.name = 'DataCloneError';
	return error;
}

function cloneView(
	value: ArrayBufferView,
	seen: Map<object, unknown>,
	transfer: Set<ArrayBuffer> | undefined,
	detach: Set<ArrayBuffer>,
): ArrayBufferView {
	const byteOffset = value.byteOffset;
	const byteLength = value.byteLength;
	const isDataView = value instanceof DataView;
	const Constructor = value.constructor as new (
		buffer: ArrayBufferLike,
		byteOffset: number,
		length: number,
	) => ArrayBufferView;
	const bytesPerElement = (value as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
	if (unshareable(value.buffer)) throw dataCloneError();
	let buffer = seen.get(value.buffer) as ArrayBuffer | undefined;
	if (buffer === undefined) {
		buffer = cloneBuffer(value.buffer as ArrayBuffer, transfer, detach);
		seen.set(value.buffer, buffer);
	}
	if (isDataView) return new DataView(buffer, byteOffset, byteLength);
	return new Constructor(buffer, byteOffset, byteLength / bytesPerElement);
}

/** Sets an own field, also one named `__proto__`, which an assignment would take for the prototype. */
export function setField(target: object, key: string, value: unknown): void {
	if (key === '__proto__')
		Object.defineProperty(target, key, {
			value,
			writable: true,
			enumerable: true,
			configurable: true,
		});
	else (target as Record<string, unknown>)[key] = value;
}

function cloneGeneric(
	value: unknown,
	seen: Map<object, unknown> = new Map(),
	transfer?: Set<ArrayBuffer>,
	detach: Set<ArrayBuffer> = new Set(),
): unknown {
	if (value === null || typeof value !== 'object') {
		if (typeof value === 'function' || typeof value === 'symbol') throw dataCloneError();
		return value;
	}
	if (seen.has(value)) return seen.get(value);
	if (value instanceof ArrayBuffer) {
		const copy = cloneBuffer(value, transfer, detach);
		seen.set(value, copy);
		return copy;
	}
	if (ArrayBuffer.isView(value)) {
		const copy = cloneView(value, seen, transfer, detach);
		seen.set(value, copy);
		return copy;
	}
	if (value instanceof Date) {
		const out = new Date(value.getTime());
		seen.set(value, out);
		return out;
	}
	if (value instanceof RegExp) {
		const out = new RegExp(value.source, value.flags);
		out.lastIndex = value.lastIndex;
		seen.set(value, out);
		return out;
	}
	if (value instanceof Error) return cloneError(value, seen, transfer, detach);
	if (value instanceof Map) {
		const out = new Map();
		seen.set(value, out);
		for (const [key, entry] of value)
			out.set(
				cloneGeneric(key, seen, transfer, detach),
				cloneGeneric(entry, seen, transfer, detach),
			);
		return out;
	}
	if (value instanceof Set) {
		const out = new Set();
		seen.set(value, out);
		for (const entry of value) out.add(cloneGeneric(entry, seen, transfer, detach));
		return out;
	}
	if (neverCopied(value)) throw dataCloneError();
	if (isBoxed(value)) {
		const out = Object(value.valueOf());
		seen.set(value, out);
		return out;
	}
	if (Array.isArray(value)) {
		const out: unknown[] = new Array(value.length);
		seen.set(value, out);
		const valueRecord = value as unknown as Record<string, unknown>;
		for (const key of Object.keys(value))
			setField(out, key, cloneGeneric(valueRecord[key], seen, transfer, detach));
		return out;
	}
	if (value instanceof HostBlob) {
		const out = new HostBlob([value], { type: value.type });
		seen.set(value, out);
		return out;
	}
	if (value instanceof HostImageBitmap) value.messageFields();
	const proto = Object.getPrototypeOf(value);
	const keepsClass = value instanceof HostImageBitmap;
	const outProto = keepsClass || proto === null ? proto : Object.prototype;
	const out = Object.create(outProto) as Record<string, unknown>;
	seen.set(value, out);
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(value))
		setField(out, key, cloneGeneric(record[key], seen, transfer, detach));
	return out;
}

function detachBuffer(buffer: ArrayBuffer): void {
	const movable = buffer as ArrayBuffer & {
		transfer?: () => ArrayBuffer;
		transferToFixedLength?: () => ArrayBuffer;
	};
	if (typeof movable.transfer === 'function') movable.transfer();
	else if (typeof movable.transferToFixedLength === 'function') movable.transferToFixedLength();
}

/** The structuredClone operation, in TypeScript for the native host. */
export function cloneValue<T>(value: T, options?: { transfer?: ArrayBuffer[] }): T {
	const transfer = options?.transfer;
	const set = transfer === undefined ? undefined : new Set<ArrayBuffer>();
	if (transfer !== undefined && set !== undefined) {
		for (const buffer of transfer) {
			if (!(buffer instanceof ArrayBuffer))
				throw new TypeError('A transfer list holds only ArrayBuffer values.');
			if (set.has(buffer)) throw new Error('An ArrayBuffer may be transferred more than once.');
			set.add(buffer);
		}
	}
	const detach = new Set<ArrayBuffer>();
	const cloned = cloneGeneric(value, new Map(), set, detach) as T;
	if (set !== undefined) for (const buffer of set) detach.add(buffer);
	for (const buffer of detach) detachBuffer(buffer);
	return cloned;
}
