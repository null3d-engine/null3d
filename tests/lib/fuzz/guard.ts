// The fuzz harness's allocation guard. It wraps the constructors of `ArrayBuffer`, of
// `SharedArrayBuffer` and of every typed array, so each array that a reader makes counts against
// the case's allowance before its memory exists. An array past the allowance, or a case whose
// arrays together pass a multiple of it, trips the guard: the constructor throws, the array is never
// made, and the case is a fault even when the reader catches the throw. The allowance is the one
// the engine's readers keep to (`modelAllowance` in file-limits.ts), so a small hostile file that
// asks for gigabytes fails here instead of taking the machine's memory.
//
// Memory that a WebAssembly module grows, and buffers that the runtime makes itself, such as a
// decompressed stream's, are not arrays that a constructor makes. The child process watches its
// resident memory for those (child.ts).

import { modelAllowance } from '../../../packages/engine/src/scene/file-limits.ts';

/** The error that a tripped guard throws in the reader's code. */
export class AllocationFault extends Error {}

/** How many times the allowance a case's arrays may take in all, since a reader frees as it goes. */
const TOTAL_FACTOR = 8;

let armed = false;
let allowance = 0;
let used = 0;
let tripped: string | undefined;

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

/** Counts `bytes` against the case, and trips the guard past its allowance. */
function take(bytes: number, name: string): void {
	if (!armed || bytes === 0) return;
	used += bytes;
	const fault =
		bytes > allowance
			? `a ${name} of ${bytes} bytes, more than the ${allowance} bytes that the input allows`
			: used > TOTAL_FACTOR * allowance
				? `arrays of ${used} bytes in all, more than ${TOTAL_FACTOR} times the ${allowance} bytes that the input allows`
				: undefined;
	if (!fault) return;
	// The stack names the reader's line that asked, below the guard's own frames.
	tripped ??= `${fault}\n${(new Error().stack ?? '').split('\n').slice(3, 9).join('\n')}`;
	// The arrays after the first that trips stay unmade too, and the case ends as soon as it can.
	armed = false;
	throw new AllocationFault(`the allocation guard stopped ${fault}`);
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

/** Starts a case of `inputBytes` bytes. */
export function armGuard(inputBytes: number): void {
	allowance = modelAllowance(inputBytes);
	used = 0;
	tripped = undefined;
	armed = true;
}

/** Ends a case, and returns why the guard tripped in it, or undefined. */
export function disarmGuard(): string | undefined {
	armed = false;
	return tripped;
}
