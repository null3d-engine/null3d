// Checks of the values that API calls get. Most callers run them inside `if (DEV)`: release builds
// define the development flag as false, so those checks become dead code and leave the download. A
// check that passes allocates nothing, so setters can run it every frame.

import { DEV } from '../shared/dev';
import { EngineError } from './engine-error';

export { DEV };

/** What a check does with a fault that it finds: warns, throws, or does nothing. */
export type CheckMode = 'warn' | 'error' | 'off';

/**
 * The text of the error for `value`, which `call` got as its option `option`, when the value is not
 * a check's mode, or undefined for `'warn'`, `'error'` or `'off'`. Each caller throws the text with
 * its own code.
 */
export function checkModeFault(value: unknown, call: string, option: string): string | undefined {
	if (value === 'warn' || value === 'error' || value === 'off') return undefined;
	return `${call}() got the ${option} ${JSON.stringify(value)}: give 'warn', 'error' or 'off'.`;
}

/**
 * True when a check of `mode` runs in this build: `'error'` in every build, and `'warn'` in a
 * development build, where its warnings print.
 */
export function checkRuns(mode: CheckMode): boolean {
	return mode === 'error' || (DEV && mode === 'warn');
}

/** Something an error message can name, such as '"Player" (slot 12)'. */
export interface Described {
	describe(): string;
}

const AXES = ['x', 'y', 'z', 'w'] as const;

/** Throws E1203 when a vector component is not finite. Call it inside `if (DEV)`. */
export function checkVector(
	call: string,
	target: Described,
	x: number,
	y: number,
	z: number,
	w = 0,
): void {
	if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(w)) return;
	const values = [x, y, z, w];
	const index = values.findIndex((v) => !Number.isFinite(v));
	throw new EngineError(
		'E1203',
		`${call}() got ${values[index]} for ${AXES[index]} on ${target.describe()}.`,
	);
}

/** Something that can be destroyed: the frame it was destroyed in, or -1 while it lives. */
export interface Destroyable extends Described {
	readonly destroyedFrame: number;
}

/**
 * Throws E1101 when a call reaches an object after it was destroyed: the object that the call runs
 * on, or with `argument`, an object that the call got. Call it inside `if (DEV)`.
 */
export function checkLive(call: string, target: Destroyable, argument = false): void {
	if (target.destroyedFrame !== -1)
		throw new EngineError(
			'E1101',
			`${call}() ${argument ? 'got' : 'was called on'} ${target.describe()}, which was destroyed in frame ${target.destroyedFrame}.`,
		);
}

/**
 * Throws E1207 when a layer mask is not a whole number that fits 32 bits, signed or not, so that
 * `1 << 31` passes.
 */
export function checkLayers(call: string, mask: number, target?: Described): void {
	if (Number.isInteger(mask) && mask >= -0x8000_0000 && mask <= 0xffff_ffff) return;
	const on = target ? ` on ${target.describe()}` : '';
	throw new EngineError('E1207', `${call}() got ${mask}${on}, which is not a 32-bit layer mask.`);
}

/** Throws E1203 when a number is not finite. Call it inside `if (DEV)`. */
export function checkNumber(call: string, name: string, value: number, target: Described): void {
	if (!Number.isFinite(value))
		throw new EngineError('E1203', `${call}() got ${value} for ${name} on ${target.describe()}.`);
}
