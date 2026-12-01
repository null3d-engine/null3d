// The line that reports how to run one faulting case again. It names the run's seed as well as the
// target and the case, because the daily pass takes its seed from the run's number: the same case
// number under another seed makes another input.

/** The command that runs case `at` of target `name` again, under the run's `seed`. */
export function rerunLine(name: string, seed: number, at: number): string {
	return `    again: bun run fuzz --target ${name} --seed ${seed} --case ${at}`;
}
