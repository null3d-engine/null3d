// The clone host service, native side. Copies and transfers use the host's structured clone helper.

import { cloneValue } from '../helpers.ts';

/** Copies `value` as structuredClone does, moving the buffers in `options.transfer`. */
export function clone<T>(value: T, options?: { transfer?: ArrayBuffer[] }): T {
	return cloneValue(value, options);
}
