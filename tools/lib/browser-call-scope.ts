// The scope of the browser-call rule: which files may call browser globals directly, which are
// counted against the migration baseline, and whether a web-only allowlist entry is stale.

/** The engine host directory, where browser calls belong. */
export const HOST_DIR = 'packages/engine/src/host/';

/**
 * The named web-only files that may call browser globals directly, each with its reason. Entries
 * are exact repository paths: no directories or patterns, so a shared source cannot be hidden.
 */
export const WEB_ONLY_FILES: ReadonlyMap<string, string> = new Map([
	[
		'packages/sound/src/page.ts',
		'the sound add-on web page entry until the native audio service lands in A3',
	],
	[
		'packages/sound/src/mixer-worklet.ts',
		'the sound add-on web audio worklet until the native mixer lands in A3',
	],
	[
		'packages/cli/templates/empty/src/page.ts',
		'template web page entry: canvas lookup and engine start only',
	],
	[
		'packages/cli/templates/game/src/page.ts',
		'template web page entry: canvas and score DOM binding to the shared message contract',
	],
	[
		'packages/cli/templates/product/src/page.ts',
		'template web page entry: canvas lookup and engine start only',
	],
]);

/** Direct browser calls by global name and file. */
export type BrowserCalls = Map<string, Map<string, number>>;

/** True for a file whose direct browser calls count against the migration baseline. */
export function isDirectOutsideHost(file: string): boolean {
	return !file.startsWith(HOST_DIR) && !WEB_ONLY_FILES.has(file);
}

/** Problems with the web-only list: an entry with no remaining direct browser call is stale. */
export function webOnlyProblems(calls: BrowserCalls): string[] {
	const problems: string[] = [];
	for (const [file, reason] of WEB_ONLY_FILES) {
		let uses = 0;
		for (const files of calls.values()) uses += files.get(file) ?? 0;
		if (uses === 0)
			problems.push(
				`the web-only allowlist lists ${file} (${reason}), and the file has no direct browser call; remove the entry`,
			);
	}
	return problems;
}

/** A file with a call that the rule records. */
export function isWebOnlyFile(file: string): boolean {
	return WEB_ONLY_FILES.has(file);
}
