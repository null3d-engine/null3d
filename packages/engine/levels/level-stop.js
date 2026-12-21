// The stop of a level plan. A native build has a file of its own in place of this one, because an app can
// end while a long plan runs, and the close then waits for the plan. A web page and the asset tool
// need no stop, so their plans run to the end.

/** The steps of a loop between two questions. A power of two, so the loop tests a few bits. */
export const STOP_STEPS = 4096;

/** Ends the plan that runs, by an error, when its app ends. */
export function checkStop() {}
