// The fuzz harness's allocation guard. It wraps the constructors of `ArrayBuffer`, of
// `SharedArrayBuffer` and of every typed array, so each array that a reader makes counts against
// the case's allowance before its memory exists. An array past the allowance, or a case whose
// arrays together pass a multiple of it, trips the guard: the constructor throws, the array is never
// made, and the case is a fault even when the reader catches the throw. The allowance is the one
// the engine's readers keep to (`modelAllowance` in file-limits.ts), unless the target gives a
// larger one for a format that the input allows to expand further, such as a compressed image. So a
// small hostile file that asks for gigabytes fails here instead of taking the machine's memory.
//
// The guard wraps the constructors alone. Memory that a WebAssembly module grows, and arrays that
// the runtime makes another way, such as a typed array's `slice`, `Buffer.alloc` or plain arrays,
// do not count against the allowance. The resident memory is checked during each case as well as
// after it, so a case that grows without end still stops at the ceiling.

import { modelAllowance } from '../../../packages/engine/src/scene/file-limits.ts';

/** The memory that the process may hold during or after a case, which only an unbounded allocation passes. */
export const RESIDENT_CEILING = 3 * 1024 * 1024 * 1024;

/** How many bytes a case's arrays may take between checks of its resident memory. */
const CHECK_EVERY = 64 * 1024 * 1024;

/** The error that a tripped guard throws in the reader's code. */
export class AllocationFault extends Error {}

/** How many times the allowance a case's arrays may take in all, since a reader frees as it goes. */
const TOTAL_FACTOR = 8;

/**
 * The most bytes of pixels that a byte of a compressed image may hold, by the readers' own bounds:
 * deflate's 1,032 to 1, and the 4 bytes of an RGBA texel for each 2-byte sample of the deepest PNG.
 * A run-length TGA reaches 512, and a JPEG's blocks code at least 28 pixels a byte.
 */
const IMAGE_EXPANSION = 4096;

/** The largest allowance that an image's expansion reaches: the engine's cap on what a file decodes to. */
const IMAGE_ALLOWANCE_MOST = 1024 * 1024 * 1024;

/** The bytes that a compressed image of `bytes` bytes may decode to, as its reader's own bound allows. */
export function imageAllowance(bytes: number): number {
	return Math.min(IMAGE_ALLOWANCE_MOST, Math.max(modelAllowance(bytes), IMAGE_EXPANSION * bytes));
}

/** Why a case tripped: an array past the allowance, or memory past the ceiling. */
export interface Trip {
	kind: 'allocation' | 'memory';
	message: string;
}

let armed = false;
let allowance = 0;
let used = 0;
let nextCheck = CHECK_EVERY;
let tripped: Trip | undefined;
let sampling = false;

/** The constructors that the guard wraps, by their global names. */
const GUARDED = [
	'ArrayBuffer',
	'SharedArrayBuffer',
	'Int8Array',
	'Uint8Array',
	'Uint8ClampedArray',
	'Int16Array',
	'Uint16Array',
	'Int32Array',
	'Uint32Array',
	'Float16Array',
	'Float32Array',
	'Float64Array',
	'BigInt64Array',
	'BigUint64Array',
] as const;

/** The bytes that `new Type(...args)` allocates: a length, or a copy of an array or a list. */
function bytesOf(type: { BYTES_PER_ELEMENT?: number }, args: readonly unknown[]): number {
	const first = args[0];
	const element = type.BYTES_PER_ELEMENT ?? 1;
	if (typeof first === 'number') return Number.isFinite(first) && first > 0 ? first * element : 0;
	if (first instanceof ArrayBuffer || first instanceof SharedArrayBuffer) return 0;
	if (first && typeof first === 'object' && 'length' in first) {
		const length = (first as { length: unknown }).length;
		return typeof length === 'number' && length > 0 ? length * element : 0;
	}
	return 0;
}

/** Ends the case as a fault, and throws in the reader's code. */
function trip(kind: Trip['kind'], fault: string): never {
	// The stack names the reader's line that asked, below the guard's own frames.
	tripped ??= {
		kind,
		message: `${fault}\n${(new Error().stack ?? '').split('\n').slice(3, 9).join('\n')}`,
	};
	// The arrays after the trip stay unmade too, and the case ends as soon as it can.
	armed = false;
	throw new AllocationFault(`the allocation guard stopped ${fault}`);
}

/** Stops a case whose resident memory passed the ceiling, for memory that no constructor counted. */
function checkResident(): void {
	if (sampling) return;
	sampling = true;
	let held = 0;
	try {
		held = process.memoryUsage.rss();
	} finally {
		sampling = false;
	}
	if (held > RESIDENT_CEILING)
		trip(
			'memory',
			`the process held ${Math.round(held / 1048576)} MiB of resident memory during the case, past the ${RESIDENT_CEILING / 1048576} MiB ceiling`,
		);
}

/** Counts `bytes` against the case, and trips the guard past its allowance or ceiling. */
function take(bytes: number, name: string): void {
	if (!armed || bytes === 0) return;
	used += bytes;
	const fault =
		bytes > allowance
			? `a ${name} of ${bytes} bytes, more than the ${allowance} bytes that the input allows`
			: used > TOTAL_FACTOR * allowance
				? `arrays of ${used} bytes in all, more than ${TOTAL_FACTOR} times the ${allowance} bytes that the input allows`
				: undefined;
	if (fault) trip('allocation', fault);
	if (used >= nextCheck) {
		nextCheck = used + CHECK_EVERY;
		checkResident();
	}
}

/** Wraps the constructors. Call once, before the targets' modules make their arrays. */
export function installGuard(): void {
	const global = globalThis as unknown as Record<string, unknown>;
	for (const name of GUARDED) {
		const type = global[name] as (new (...args: unknown[]) => object) | undefined;
		if (!type) continue;
		const proxy: unknown = new Proxy(type, {
			construct(target, args, newTarget) {
				take(bytesOf(target as { BYTES_PER_ELEMENT?: number }, args), name);
				return Reflect.construct(target, args, newTarget === proxy ? target : newTarget);
			},
		});
		global[name] = proxy;
	}
}

/** Starts a case of `inputBytes` bytes, with `limit` in place of the model allowance when given. */
export function armGuard(inputBytes: number, limit?: number): void {
	allowance = limit ?? modelAllowance(inputBytes);
	used = 0;
	nextCheck = CHECK_EVERY;
	tripped = undefined;
	armed = true;
}

/** Ends a case, and returns why the guard tripped in it, or undefined. */
export function disarmGuard(): Trip | undefined {
	armed = false;
	return tripped;
}
