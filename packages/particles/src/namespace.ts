// The add-on's names, claimed once as the sketch's thread loads, and the errors it raises.
import { declareAddonNamespace } from '@null3d/engine';

/** The add-on's names, claimed once as the page loads: its feature and its error codes. */
export const NAMESPACE = declareAddonNamespace({
	name: 'particles',
	package: '@null3d/particles',
	errorCodes: [2700, 2799],
});

/** An option of `createLeaves` that the add-on cannot use. */
export const BAD_OPTION = 2700;
/** A call on leaves that the page destroyed. */
export const DESTROYED = 2701;

/** An error that the add-on raises, with its own code and a message that says how to fix it. */
export function leavesError(code: number, detail: string): Error {
	return new Error(`particles E${code}: ${detail}`);
}
