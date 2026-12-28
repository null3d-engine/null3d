// The browser tests that run alone. Each checks a frame rate, a time limit, the frames or the work
// that come in a fixed time, or that a loop allocates nothing. On a machine that runs two workers, a
// heavy test on the other one, such as one that filters an environment map with SwiftShader, can
// slow such a test past its limit, whatever the engine does. So these tests carry a tag. The
// Playwright projects that take the tag run one test at a time, and the other projects leave them
// out. CI's browser shards run one worker each, so there no test ever runs beside another, and a
// project of its own gives each of these tests a fresh browser too.

/** The tag that puts a test among the tests that run alone. */
export const ALONE_TAG = '@alone';
/** The test details of a test that runs alone. */
export const ALONE = { tag: ALONE_TAG };
/** The end of the name of each Playwright project that takes the tests that run alone. */
export const ALONE_PROJECT_SUFFIX = ', alone';
/** Matches the tests that run alone, by their tag. */
export const RUNS_ALONE = new RegExp(ALONE_TAG);
