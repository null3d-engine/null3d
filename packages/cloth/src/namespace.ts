// The add-on's names, claimed once as the sketch's thread loads, and the errors it raises.
import { declareAddonNamespace } from '@null3d/engine';

/**
 * The add-on's names, claimed once as the page loads: its features and its error codes.
 *
 * @category api/cloth
 */
export const NAMESPACE = declareAddonNamespace({
	name: 'cloth',
	package: '@null3d/cloth',
	errorCodes: [2600, 2699],
});

/** An option of a maker that the add-on cannot use. */
export const BAD_OPTION = 2600;
/** A call on something that the page destroyed. */
export const DESTROYED = 2601;
/** A second cloth in one sketch. */
export const SECOND = 2602;

/** An error that the add-on raises, with its own code and a message that says how to fix it. */
export function clothError(code: number, detail: string): Error {
	return new Error(`cloth E${code}: ${detail}`);
}
