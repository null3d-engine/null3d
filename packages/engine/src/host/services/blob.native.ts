// The Blob host service, native side. The host's TypeScript Blob holds the bytes; object addresses
// are not available on the native host.

import { HostBlob } from '../helpers.ts';
import type { HostBlobLike, HostBlobPart } from '../types.ts';

/** Makes a blob from `parts`, with `type` when given. */
export function createBlob(
	parts: readonly HostBlobPart[] = [],
	options: { type?: string } = {},
): HostBlobLike {
	return new HostBlob(parts as HostBlobPart[], options);
}

/** True when `value` is a blob. */
export function isBlob(value: unknown): value is HostBlobLike {
	return value instanceof HostBlob;
}

/** Makes a temporary address; the native host has no object addresses. */
export function createObjectUrl(): never {
	throw new Error('null3D: object URLs are not available on the native host.');
}

/** Releases an address; the native host has no object addresses. */
export function revokeObjectUrl(): void {}
