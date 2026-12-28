// The browser test files that stay whole, or that hold a group of tests that does. Every other test
// is a group of its own in CI (`fullyParallel` in tests/playwright.config.ts), so the shards split a long
// file between them. A file that stays whole is the floor under its shard's time, so it needs a
// reason here, and a unit test refuses a file that sets a mode of its own without one.

/** Why each file keeps all of its tests, or one group of them, in order on one worker. */
export const WHOLE_GROUPS: Readonly<Record<string, string>> = {
	'cdn-script-tag.spec.ts': 'its tests share one CDN build, which takes minutes, and one server',
	'cdn.spec.ts': 'its tests share one server, whose answers each test sets',
	'cli-script.spec.ts': "the fixture project's tests read the output of one run of the command",
	'compute-state.spec.ts': 'its cost tests time their frames, so no other test may run beside them',
	'existing-website.spec.ts': "its tests share one build of the engine's folder",
};
