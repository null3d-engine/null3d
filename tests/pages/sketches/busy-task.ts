// A task that does nothing useful until a set time, so a test can keep the job workers from other
// tasks. A task that starts after that time ends at once.

/** Runs until the clock of the computer reaches `until`, in ms. */
export function run(until: unknown): { output: null } {
	while (Date.now() < (until as number));
	return { output: null };
}
