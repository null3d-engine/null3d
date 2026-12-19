// The service for blobs of bytes that the engine owns, native side. A large download or a model's
// image becomes a blob without a second copy of its bytes.

import { HostBlob } from '../helpers.ts';
import type { HostBlobLike, HostBlobPart } from '../types.ts';

/**
 * Makes a blob that keeps the bytes of `parts`, with `type` when given. The caller neither changes
 * nor transfers them while the blob is in use.
 */
export function createOwnedBlob(
	parts: readonly HostBlobPart[],
	options?: { type?: string },
): HostBlobLike {
	return HostBlob.owning(parts, options);
}
