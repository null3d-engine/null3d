// The Blob host service, web side. A blob is the browser's own Blob; object addresses come from the
// browser's URL API.

import type { HostBlobLike, HostBlobPart } from '../types.ts';

/**
 * Makes a blob from `parts`, with `type` when given. The native host keeps the bytes without a copy,
 * so the caller neither changes nor transfers them while the blob is in use.
 */
export function createBlob(
	parts?: readonly HostBlobPart[],
	options?: BlobPropertyBag,
): HostBlobLike {
	return new Blob(parts as unknown as BlobPart[], options) as unknown as HostBlobLike;
}

/** True when `value` is a blob. */
export function isBlob(value: unknown): value is HostBlobLike {
	return value instanceof globalThis.Blob;
}

/** Makes a temporary address for `blob`. */
export function createObjectUrl(blob: HostBlobLike): string {
	return globalThis.URL.createObjectURL(blob as unknown as Blob);
}

/** Releases an address from `createObjectUrl`. */
export function revokeObjectUrl(url: string): void {
	globalThis.URL.revokeObjectURL(url);
}
