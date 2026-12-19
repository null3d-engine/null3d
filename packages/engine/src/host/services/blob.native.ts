// The Blob host service, native side. The host's TypeScript Blob holds the bytes, and the host keeps
// a copy of each object address's bytes in one table that every context reads.

import { HostBlob } from '../helpers.ts';
import { nativeHostHooks } from '../native-hooks.ts';
import type { HostBlobLike, HostBlobPart } from '../types.ts';
import { HostURL } from '../url.ts';
import { baseHrefOf } from './network.native.ts';

/**
 * Makes a blob from `parts`, with `type` when given. It keeps the engine's bytes without a copy, so
 * the caller neither changes nor transfers them while the blob is in use.
 */
export function createBlob(
	parts: readonly HostBlobPart[] = [],
	options: { type?: string } = {},
): HostBlobLike {
	return HostBlob.owning(parts as HostBlobPart[], options);
}

/** True when `value` is a blob. */
export function isBlob(value: unknown): value is HostBlobLike {
	return value instanceof HostBlob;
}

/** Makes a temporary address for `blob`, which every context of the app can fetch. */
export function createObjectUrl(blob: HostBlobLike): string {
	const hooks = nativeHostHooks();
	if (typeof hooks?.blobUrlCreate !== 'function')
		throw new Error('null3D: the native host does not provide object addresses.');
	const bytes = blob instanceof HostBlob ? blob.bytesNow() : undefined;
	if (bytes === undefined)
		throw new TypeError('null3D: an object address needs a blob whose bytes are all in memory.');
	const origin = new HostURL(baseHrefOf(hooks)).origin;
	return hooks.blobUrlCreate(bytes.buffer as ArrayBuffer, blob.type, origin);
}

/** Releases an address from `createObjectUrl`. */
export function revokeObjectUrl(url: string): void {
	nativeHostHooks()?.blobUrlRevoke?.(String(url));
}
