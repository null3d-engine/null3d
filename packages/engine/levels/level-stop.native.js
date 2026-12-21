// The stop of a level plan in a native app. The planner asks between its parts, so a player who leaves
// during a load does not wait for the rest of a plan.

/** The steps of a loop between two questions. A power of two, so the loop tests a few bits. */
export const STOP_STEPS = 4096;

/** The part of the native host that says whether the app ends. */
const lifecycle = /** @type {{ __null3dHost?: { lifecycle?: { leaving?(): boolean } } }} */ (
	globalThis
).__null3dHost?.lifecycle;

/** Ends the plan that runs, by an error, when its app ends. */
export function checkStop() {
	if (lifecycle?.leaving?.()) throw new Error('the app ends');
}
