// The streams host service, native side. Decompression and compression of whole byte arrays run on
// the native host's zlib; the stream factories return undefined and report streams unavailable.

import { nativeHostHooks } from '../native-hooks.ts';
import type { HostStreams, NativeHostHooks } from '../types.ts';

/** Makes the native streams service, which has no stream objects. */
export function createNativeStreamsService(): HostStreams {
	return {
		available(): boolean {
			return false;
		},
		decompression(): undefined {
			return undefined;
		},
		compression(): undefined {
			return undefined;
		},
		createWritableSink(): undefined {
			return undefined;
		},
	};
}

/** The formats that the native host's zlib reads and writes. */
const ZLIB_FORMATS: ReadonlySet<string> = new Set(['gzip', 'deflate', 'deflate-raw']);

/** The plain bytes that a limit function reads first, as on the web. */
const HEAD_BYTES = 16;

/** True when the native host offers decompression, or a named format when given. */
export function decompressionAvailable(format?: string): boolean {
	return (
		typeof nativeHostHooks()?.zlibInflate === 'function' &&
		(format === undefined || ZLIB_FORMATS.has(format))
	);
}

/** True when the native host offers compression. */
export function compressionAvailable(): boolean {
	return typeof nativeHostHooks()?.zlibDeflate === 'function';
}

/** The zlib hook `name` for `format`, or a clear error when the host or the format lacks it. */
function zlibHook<K extends 'zlibInflate' | 'zlibDeflate'>(
	name: K,
	format: string,
): NonNullable<NativeHostHooks[K]> {
	const hook = nativeHostHooks()?.[name];
	if (typeof hook !== 'function')
		throw new Error(`null3D: the native host does not provide the ${name} hook.`);
	if (!ZLIB_FORMATS.has(format))
		throw new Error(`null3D: the native host does not support ${format}.`);
	return hook as NonNullable<NativeHostHooks[K]>;
}

/**
 * Decompresses `bytes` with `format`, up to `limit` when given. A limit function reads the first
 * plain bytes, as on the web: the host decompresses those first, then the stream up to the limit.
 */
export async function decompress(
	format: string,
	bytes: Uint8Array,
	limit?: DecompressLimit,
): Promise<DecompressResult> {
	const inflate = zlibHook('zlibInflate', format);
	let most = typeof limit?.limit === 'number' ? limit.limit : Number.POSITIVE_INFINITY;
	if (typeof limit?.limit === 'function') {
		const headBytes = limit.headBytes ?? HEAD_BYTES;
		const head = new Uint8Array(inflate(format, bytes, headBytes));
		if (head.length >= headBytes) most = limit.limit(head);
	}
	// One byte past the limit tells whether the stream holds more.
	const plain = new Uint8Array(
		inflate(format, bytes, Number.isFinite(most) ? most + 1 : Number.MAX_SAFE_INTEGER),
	);
	return plain.length > most
		? { bytes: plain.subarray(0, most), more: true }
		: { bytes: plain, more: false };
}

/** Compresses `bytes` with `format`. */
export async function compress(format: string, bytes: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(zlibHook('zlibDeflate', format)(format, bytes));
}

/** The limit for a decompression. */
export interface DecompressLimit {
	limit: number | ((head: Uint8Array) => number);
	headBytes?: number;
}

/** A decompression's plain bytes. */
export interface DecompressResult {
	bytes: Uint8Array;
	more: boolean;
}
