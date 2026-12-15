// The streams host service, native side. A2 has no native stream implementation; the optional
// factories return undefined and availability is false.

import type { HostStreams } from '../types.ts';

/** Makes the native streams service, which reports the feature unavailable in A2. */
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

/** True when the native host offers decompression, or a named format when given. */
export function decompressionAvailable(_format?: string): boolean {
	return false;
}

/** True when the native host offers compression. */
export function compressionAvailable(): boolean {
	return false;
}

/** Decompresses bytes; the native host has no decompressor yet. */
export function decompress(): Promise<never> {
	return Promise.reject(new Error('null3D: decompression is not available on the native host.'));
}

/** Compresses bytes; the native host has no compressor yet. */
export function compress(): Promise<never> {
	return Promise.reject(new Error('null3D: compression is not available on the native host.'));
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
