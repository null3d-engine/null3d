// The engine draws without a pipeline whose shader it does not have, and tells only the console. A
// picture taken then lacks an object, and nothing in the picture says so. Every browser test
// therefore reads the consoles of its pages through this record, and fails on such a message
// (`tests/lib/browser-test.js`).
import type { Browser, BrowserContext, ConsoleMessage, Page } from '@playwright/test';
import { refusedCallsError } from '../../packages/engine/src/gpu/refused-calls.ts';

/** A console message that says that the engine left something out of a page's picture. */
export interface LostDraw {
	/** The page's address without its origin, or its title for a page that has none. */
	page: string;
	/** What the engine said. */
	text: string;
}

/**
 * What the engine says when it draws without something: a shader that the build's list lacks, a
 * shader file that did not load, or a mesh that WebGL2 cannot animate. The file of the debug lines
 * has an error of its own. Then what the engine says of the calls that WebGL2 refused, and what the
 * browser says of each, which it logs only for a page that draws on its main thread.
 */
const LOST_DRAWS = [
	/^null3D: .*(?:draws without it\b|the mesh stays out of the picture|WebGL2 refused calls)/s,
	/E1451: the shader file of the debug drawing 'debug_lines'/,
	/^(?:\[\.?WebGL[^\]]*\]|WebGL:) .*(?:INVALID_|OUT_OF_MEMORY)/s,
];

/** True for a console message that says that the engine left something out of the picture. */
export const saysLostDraw = (text: string): boolean =>
	LOST_DRAWS.some((message) => message.test(text));

/** The address of a page as a test names it, without the server that it came from. */
export function pageAddress(url: string): string {
	const parsed = URL.canParse(url) ? new URL(url) : undefined;
	return parsed?.host ? parsed.pathname + parsed.search : url;
}

/** One problem for each different message, which names the page and gives the engine's words. */
export function lostDrawProblems(lost: readonly LostDraw[]): string[] {
	return [...new Set(lost.map(({ page, text }) => `the picture of ${page} lacks a draw. ${text}`))];
}

/**
 * The words that every message of a missing shader holds, and those that every message of a refused
 * call holds, so none of them names one.
 */
const COMMON = [
	'null3D: the engine draws without it. asks for the permutation word 0x, which the shader list lacks. The engine draws without it. Record the pages again with bunx @null3d/cli shaders record.',
	refusedCallsError('INVALID_'),
	'[.WebGL] WebGL: GL_INVALID_',
];

/** True for a message of a refused call, which no shader list can cure. */
const saysRefused = (text: string): boolean => /WebGL2 refused calls|^\[?\.?WebGL/.test(text);

/**
 * What is wrong with the messages of a test that causes some on purpose, and names each by a part of
 * its text: every other message, each named one that did not come, and each part that would hide
 * every message.
 */
function unexpectedProblems(lost: readonly LostDraw[], expected: readonly string[]): string[] {
	const named = (part: string) => !COMMON.some((common) => common.includes(part.trim()));
	const parts = expected.filter(named);
	return [
		...lostDrawProblems(lost.filter(({ text }) => !parts.some((part) => text.includes(part)))),
		...parts
			.filter((part) => !lost.some(({ text }) => text.includes(part)))
			.map((part) => `no page gave the message that the test expects: ${part}`),
		...expected
			.filter((part) => !named(part))
			.map(
				(part) =>
					`expectedLostDraws holds ${JSON.stringify(part)}, which names no shader and no error`,
			),
	];
}

/** The error of a test whose pages drew without something that it did not name, or undefined. */
export function lostDrawError(
	lost: readonly LostDraw[],
	expected: readonly string[] = [],
): Error | undefined {
	const problems = unexpectedProblems(lost, expected);
	if (problems.length === 0) return undefined;
	const advice = [
		lost.every(({ text }) => saysRefused(text))
			? ''
			: ' When a page lacks a draw, this run\'s shader list is too short for it (NULL3D_SHADER_PERMUTATIONS), or a file did not arrive. Build with the full set, as .dev/image-tests.md says under "Shaders that a run lacks".',
		" A test that causes the message on purpose names a part of it: test.use({ expectedLostDraws: ['...'] }).",
	];
	return new Error(`${problems.join('\n')}\n${advice.join('').trim()}`);
}

/** The messages of every page of a worker's browsers, for the test that runs. */
export class LostDrawLog {
	private readonly entries: { page: Page | null; draw: LostDraw }[] = [];

	private readonly listen = (context: BrowserContext): void => {
		context.on('console', (message: ConsoleMessage) => {
			const text = message.text();
			if (!saysLostDraw(text)) return;
			const page = message.page();
			this.entries.push({ page, draw: { page: pageAddress(page?.url() ?? 'a page'), text } });
		});
	};

	/** Hears every page of a browser, those of the contexts that it opens later among them. */
	watch(browser: Browser): void {
		browser.contexts().forEach(this.listen);
		browser.on('context', this.listen);
	}

	/** Takes the messages of one page, or of every page, out of the record. */
	take(page?: Page): LostDraw[] {
		const taken = this.entries.filter((entry) => page === undefined || entry.page === page);
		for (const entry of taken) this.entries.splice(this.entries.indexOf(entry), 1);
		return taken.map(({ draw }) => draw);
	}
}
