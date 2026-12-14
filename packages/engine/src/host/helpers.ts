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
	const invalid = (): number => {
		if (fatal) throw new TypeError('The encoded data is not valid UTF-8.');
		return 0xfffd;
	};
	let i = 0;
	while (i < bytes.length) {
		const first = bytes[i++] as number;
		if (first < 0x80) {
			chunks.push(String.fromCharCode(first));
			continue;
		}
		let needed = 0;
		let code = 0;
		let minimum = 0;
		if (first >= 0xc2 && first <= 0xdf) {
			needed = 1;
			code = first & 0x1f;
			minimum = 0x80;
		} else if (first >= 0xe0 && first <= 0xef) {
			needed = 2;
			code = first & 0x0f;
			minimum = 0x800;
		} else if (first >= 0xf0 && first <= 0xf4) {
			needed = 3;
			code = first & 0x07;
			minimum = 0x10000;
		} else {
			chunks.push(String.fromCharCode(invalid()));
			continue;
		}
		let valid = true;
		for (let j = 0; j < needed; j++) {
			const byte = bytes[i];
			if (byte === undefined || (byte & 0xc0) !== 0x80) {
				valid = false;
				break;
			}
			code = (code << 6) | (byte & 0x3f);
			i++;
		}
		if (!valid || code < minimum || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
			chunks.push(String.fromCharCode(invalid()));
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
		if (typeof init === 'string') {
			for (const line of init.split(/\r?\n|\r/)) {
				if (line === '') continue;
				const colon = line.indexOf(':');
				if (colon <= 0) throw new TypeError(`Invalid header line: ${line}`);
				this.append(line.slice(0, colon), line.slice(colon + 1));
			}
			return;
		}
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

/** A Blob in TypeScript for the native host, built from string, byte or blob parts. */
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
		const chunks: BlobChunk[] = [];
		let size = 0;
		for (const part of parts) {
			if (typeof part === 'string') {
				const bytes = codec.encode(part);
				chunks.push({ bytes });
				size += bytes.byteLength;
				continue;
			}
			if (part instanceof HostBlob) {
				for (const chunk of part.chunks) {
					chunks.push(chunk);
					size += chunkLength(chunk);
				}
				continue;
			}
			if (ArrayBuffer.isView(part)) {
				const bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
				chunks.push({ bytes });
				size += bytes.byteLength;
				continue;
			}
			if (isArrayBufferLike(part)) {
				const bytes = new Uint8Array(part);
				chunks.push({ bytes });
				size += bytes.byteLength;
				continue;
			}
			if (isBlobLike(part)) {
				const length = Math.max(0, part.size);
				chunks.push({ blob: part, length });
				size += length;
				continue;
			}
			throw new TypeError('Blob parts must be strings, bytes or blobs.');
		}
		this.chunks = chunks;
		this.size = size;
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

/** A Response in TypeScript for the native host. Its body is buffered; streams are A3. */
export class HostResponse implements HostResponseLike {
	readonly ok: boolean;
	readonly status: number;
	readonly statusText: string;
	readonly url: string;
	readonly headers: HostHeaders;
	readonly body = null;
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
		this.ok = this.status >= 200 && this.status < 300;
		this.blobBody =
			body === undefined || body === null ? undefined : new HostBlob([body], {}, codec);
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
			{ status: this.status, statusText: this.statusText, headers: this.headers },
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
	readonly data: Uint8ClampedArray;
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
		this.data = dataOrWidth;
	}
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
	const clean = text.replace(/[\t\n\f\r ]+/g, '');
	if (clean.length % 4 === 1)
		throw new Error("Failed to execute 'atob': the string is not correctly encoded.");
	let padded = clean;
	if (clean.length % 4 !== 0) padded += '='.repeat(4 - (clean.length % 4));
	let out = '';
	for (let i = 0; i < padded.length; i += 4) {
		const code = (char: string, at: number): number => {
			if (char === '=') {
				if (at !== padded.length - 1 && at !== padded.length - 2)
					throw new Error("Failed to execute 'atob': the string is not correctly encoded.");
				return 0;
			}
			const value =
				padded.charCodeAt(at) < 128 ? (BASE64_LOOKUP[padded.charCodeAt(at)] as number) : -1;
			if (value < 0)
				throw new Error("Failed to execute 'atob': the string is not correctly encoded.");
			return value;
		};
		const a = code(padded.charAt(i), i);
		const b = code(padded.charAt(i + 1), i + 1);
		const c = code(padded.charAt(i + 2), i + 2);
		const d = code(padded.charAt(i + 3), i + 3);
		const finalA = padded.charAt(i + 2) === '=';
		const finalB = padded.charAt(i + 3) === '=';
		out += String.fromCharCode((a << 2) | (b >> 4));
		if (!finalA) out += String.fromCharCode(((b & 15) << 4) | (c >> 2));
		if (!finalB) out += String.fromCharCode(((c & 3) << 6) | d);
	}
	return out;
}

function cloneError(value: Error): Error {
	const Constructor = value.constructor as new (message?: string) => Error;
	const out = new Constructor(value.message);
	if (out.name !== value.name) out.name = value.name;
	if ('cause' in value) out.cause = cloneGeneric((value as Error & { cause?: unknown }).cause);
	return out;
}

function cloneBuffer(
	value: ArrayBufferLike,
	transfer: Set<ArrayBuffer> | undefined,
): ArrayBufferLike {
	if (value instanceof ArrayBuffer) {
		if (transfer?.has(value)) {
			transfer.delete(value);
			const movable = value as ArrayBuffer & { transfer?: () => ArrayBuffer };
			if (typeof movable.transfer === 'function') return movable.transfer();
			return value;
		}
		return value.slice(0);
	}
	const SharedConstructor = (
		globalThis as { SharedArrayBuffer?: new (length: number) => ArrayBufferLike }
	).SharedArrayBuffer;
	if (SharedConstructor !== undefined) {
		const length = value.byteLength;
		const out = new SharedConstructor(length);
		new Uint8Array(out).set(new Uint8Array(value));
		return out;
	}
	return value;
}

function cloneView(
	value: ArrayBufferView,
	seen: Map<object, unknown>,
	transfer: Set<ArrayBuffer> | undefined,
): ArrayBufferView {
	let buffer = seen.get(value.buffer) as ArrayBufferLike | undefined;
	if (buffer === undefined) {
		buffer = cloneBuffer(value.buffer as ArrayBufferLike, transfer);
		seen.set(value.buffer, buffer);
	}
	if (value instanceof DataView) return new DataView(buffer, value.byteOffset, value.byteLength);
	const Constructor = value.constructor as new (
		buffer: ArrayBufferLike,
		byteOffset: number,
		length: number,
	) => ArrayBufferView;
	const bytesPerElement = (value as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
	return new Constructor(buffer, value.byteOffset, value.byteLength / bytesPerElement);
}

function cloneGeneric(
	value: unknown,
	seen: Map<object, unknown> = new Map(),
	transfer?: Set<ArrayBuffer>,
): unknown {
	if (value === null || typeof value !== 'object') {
		if (typeof value === 'function' || typeof value === 'symbol') {
			const error = new Error('The value could not be cloned.');
			error.name = 'DataCloneError';
			throw error;
		}
		return value;
	}
	if (seen.has(value)) return seen.get(value);
	if (value instanceof ArrayBuffer) {
		const copy = cloneBuffer(value, transfer);
		seen.set(value, copy);
		return copy;
	}
	if (ArrayBuffer.isView(value)) {
		const copy = cloneView(value, seen, transfer);
		seen.set(value, copy);
		return copy;
	}
	if (value instanceof Date) return new Date(value.getTime());
	if (value instanceof RegExp) return new RegExp(value.source, value.flags);
	if (value instanceof Error) return cloneError(value);
	if (value instanceof Map) {
		const out = new Map();
		seen.set(value, out);
		for (const [key, entry] of value)
			out.set(cloneGeneric(key, seen, transfer), cloneGeneric(entry, seen, transfer));
		return out;
	}
	if (value instanceof Set) {
		const out = new Set();
		seen.set(value, out);
		for (const entry of value) out.add(cloneGeneric(entry, seen, transfer));
		return out;
	}
	if (value instanceof Promise || value instanceof WeakMap || value instanceof WeakSet) {
		const error = new Error('The value could not be cloned.');
		error.name = 'DataCloneError';
		throw error;
	}
	if (Array.isArray(value)) {
		const out: unknown[] = new Array(value.length);
		seen.set(value, out);
		const outRecord = out as unknown as Record<string, unknown>;
		const valueRecord = value as unknown as Record<string, unknown>;
		for (const key of Object.keys(value)) {
			outRecord[key] = cloneGeneric(valueRecord[key], seen, transfer);
		}
		return out;
	}
	if (value instanceof HostBlob) {
		const out = new HostBlob([value], { type: value.type });
		seen.set(value, out);
		return out;
	}
	const proto = Object.getPrototypeOf(value);
	const out = Object.create(proto === null ? null : Object.prototype) as Record<string, unknown>;
	seen.set(value, out);
	for (const key of Object.keys(value)) {
		out[key] = cloneGeneric((value as Record<string, unknown>)[key], seen, transfer);
	}
	return out;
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
	return cloneGeneric(value, new Map(), set) as T;
}
