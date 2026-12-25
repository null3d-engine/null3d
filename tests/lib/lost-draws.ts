// The engine draws without a pipeline whose shader it does not have, and tells only the console. A
// picture taken then lacks an object, and nothing in the picture says so. Every browser test
// therefore reads the consoles of its pages through this record, and fails on such a message
// (`tests/lib/browser-test.js`).
import type { Browser, BrowserContext, ConsoleMessage, Page } from '@playwright/test';

/** A console message that says that the engine left something out of a page's picture. */
export interface LostDraw {
	/** The page's address without its origin, or its title for a page that has none. */
	page: string;
	/** What the engine said. */
	text: string;
}

/**
 * What the engine says when it draws without something: a shader that the build's list lacks, a
 * shader file that did not load, or a mesh that WebGL2 cannot animate.
 */
const LOST = /^null3D: .*(?:draws without it\b|the mesh stays out of the picture)/s;

/** True for a console message that says that the engine left something out of the picture. */
export const saysLostDraw = (text: string): boolean => LOST.test(text);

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
 * The messages that a test did not say it expects. A test names the ones that it causes on purpose
 * by a part of their text.
 */
export function unexpectedLostDraws(
	lost: readonly LostDraw[],
	expected: readonly string[],
): LostDraw[] {
	return lost.filter(({ text }) => !expected.some((part) => text.includes(part)));
}

/** The error of a test whose pages drew without something, or undefined when none did. */
export function lostDrawError(
	lost: readonly LostDraw[],
	expected: readonly string[] = [],
): Error | undefined {
	const problems = lostDrawProblems(unexpectedLostDraws(lost, expected));
	if (problems.length === 0) return undefined;
	return new Error(
		`${problems.join('\n')}\nThis run's shaders come from a list that is too short for the page (NULL3D_SHADER_PERMUTATIONS), or a file did not arrive. Build with the full set, as .dev/image-tests.md says under "Shaders that a run lacks". A test that causes the message on purpose names a part of it: test.use({ expectedLostDraws: ['...'] }).`,
	);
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
