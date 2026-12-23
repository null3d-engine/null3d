// How long each shader's pipelines took to build, which a development build keeps so that it can
// name the slow ones when the first frame waits long for them. A phone builds a custom material's
// pipelines in seconds where a computer takes milliseconds, and the wait comes after the setup's
// last loading message, so without the names a developer sees only a page that stands still.

/** The wait for the first frame's pipelines from which a development build warns, in ms. */
export const LONG_WAIT_MS = 3000;

/** How many shaders the warning names. */
const NAMED = 3;

/** The longest build of each template so far. */
export class BuildTimes {
	private readonly longest = new Map<number, number>();

	/** Notes that a pipeline of `template` took `ms` to build. */
	note(template: number, ms: number): void {
		if (ms > (this.longest.get(template) ?? 0)) this.longest.set(template, ms);
	}

	/** The slowest templates, each as its name from `nameOf` and its time. */
	slowest(nameOf: (template: number) => string): string[] {
		return [...this.longest]
			.sort((a, b) => b[1] - a[1])
			.slice(0, NAMED)
			.map(([template, ms]) => `${nameOf(template)} (${seconds(ms)})`);
	}
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The warning for a first frame that waited `ms` for its `pipelines`, or undefined for a short wait. */
export function longWaitWarning(
	ms: number,
	pipelines: number,
	slowest: readonly string[],
): string | undefined {
	if (ms < LONG_WAIT_MS) return undefined;
	const names = slowest.length > 0 ? ` The slowest: ${slowest.join(', ')}.` : '';
	return `null3D: the first frame waited ${seconds(ms)} for its ${pipelines} pipelines.${names} A key such as src/sketch.ts#2 gives a file and the place of the WGSL in it, from 0. Keep a loading stage for this wait, and see "Pipelines on phones" in docs/guides/start-time.md for ways to shorten it.`;
}
