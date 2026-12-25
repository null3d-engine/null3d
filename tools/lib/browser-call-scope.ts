// The scope of the browser-call rule: which files may call browser globals directly, which are
// counted against the migration baseline, and whether a web-only allowlist entry is stale.

/** The engine host directory, where browser calls belong. */
export const HOST_DIR = 'packages/engine/src/host/';

/**
 * The named web-only files that may call browser globals directly, each with its reason. Entries
 * are exact repository paths: no directories or patterns, so a shared source cannot be hidden.
 */
export const WEB_ONLY_FILES: ReadonlyMap<string, string> = new Map([
	['examples/compare-page.ts', 'comparison page entry: page DOM, controls and URL switching'],
	[
		'examples/compare/comparisons.ts',
		'comparison manifest: Vite needs its literal new URL expressions to discover comparison sketches and workers',
	],
	[
		'examples/demos.ts',
		"example demo manifest: Vite needs its literal new URL('./.../sketch.ts', import.meta.url) entries to discover sketches",
	],
	['examples/index.ts', 'examples page entry: page DOM and demo list layout'],
	[
		'examples/lib/compare.ts',
		'comparison page harness: browser timing, DOM canvas and worker start',
	],
	['examples/lib/drive-pad.ts', 'example touch drive control harness: page DOM and media query'],
	['examples/lib/hud.ts', 'example HUD harness: page DOM controls and timers'],
	['examples/lib/run.ts', 'example demo runner harness: page DOM, loading overlay and demo start'],
	['examples/lib/sound-button.ts', 'example sound button harness: page DOM and browser storage'],
	[
		'examples/lib/three-worker.ts',
		'three.js comparison worker harness: worker globals and GPU probe',
	],
	['examples/lib/toast.ts', 'example toast harness: page DOM element and timer'],
	['examples/lib/walkthrough.ts', 'example comparison walkthrough harness: page session storage'],
	['examples/replay/page.ts', 'replay demo page part: page DOM binding and input'],
	[
		'examples/showcase/island/write-layout.ts',
		'Bun-only island layout tool: reads and writes repository files',
	],
	[
		'packages/engine/src/page/fake-visibility.ts',
		'page test helper: stands in for the document and its events in tests of hidden pages',
	],
	[
		'packages/engine/src/page/early-core.ts',
		'import-free early core script: starts the core download before host services load, with literal WebAssembly URLs, browser isolation and search-switch reads',
	],
	[
		'packages/engine/src/scene/word-builds.ts',
		'development-only shader build loader: asks the page dev server for the builds a frame draws, and a native build holds its builds as files',
	],
	[
		'packages/cli/templates/empty/src/failure.ts',
		'template web page module: shows the failure text in place of the page canvas',
	],
	[
		'packages/cli/templates/game/src/failure.ts',
		'template web page module: shows the failure text in place of the page canvas',
	],
	[
		'packages/cli/templates/product/src/failure.ts',
		'template web page module: shows the failure text in place of the page canvas',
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
	[
		'packages/sound/src/mixer-worklet.ts',
		'the sound add-on web audio worklet: the native host mixes in native/host/audio_mixer.cpp',
	],
	[
		'packages/sound/src/page.ts',
		'the sound add-on web page entry: a native app plays through native-player.ts',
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

/** What the web-only allowlist entries call, with their reasons, for separate reporting. */
export interface AllowedFileCalls {
	file: string;
	reason: string;
	calls: Record<string, number>;
	uses: number;
}

/** The direct browser calls of each declared web-only file, kept apart from the baseline. */
export function allowedFileCalls(calls: BrowserCalls): AllowedFileCalls[] {
	const perFile = new Map<string, Record<string, number>>();
	for (const [call, files] of calls) {
		for (const [file, count] of files) {
			if (!WEB_ONLY_FILES.has(file)) continue;
			const entry = perFile.get(file) ?? {};
			entry[call] = count;
			perFile.set(file, entry);
		}
	}
	return [...WEB_ONLY_FILES].map(([file, reason]) => {
		const entries = perFile.get(file) ?? {};
		const sorted = Object.fromEntries(
			Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)),
		);
		return {
			file,
			reason,
			calls: sorted,
			uses: Object.values(sorted).reduce((sum, count) => sum + count, 0),
		};
	});
}
