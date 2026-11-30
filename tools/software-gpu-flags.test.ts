// Every copy of the software GPU's Chromium flags in the docs, the skills and the READMEs must match
// the list that the command line tool starts Playwright's Chromium with. A copy that drifts gives its
// readers a browser that draws differently from the tool's references, or one that offers no GPU path.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SWIFTSHADER_ARGS } from '../packages/cli/src/browser.js';
import { publishedFiles } from './hooks/check-docs-style';

const ROOT = join(import.meta.dir, '..');

/** The form that the scan can read, which every failure message repeats. */
const FORM = 'Write each copy as one array literal of quoted strings, with no comments inside it.';

/** The tool's flags that select SwiftShader, which only a copy of the whole list has reason to name. */
const SELECTORS = SWIFTSHADER_ARGS.filter((flag) => flag.endsWith('=swiftshader'));

/** How many of the tool's flags make a list a copy when none of its flags names SwiftShader. */
const COPY_FLOOR = 3;

/** A copy of the flags: the line where its list opens, from 1, and the quoted strings it holds. */
interface FlagList {
	line: number;
	flags: string[];
}

/**
 * The array literals in `text` that copy the flags. A list counts as a copy when one of its strings
 * is a flag that names SwiftShader, or when at least `COPY_FLOOR` of them are the tool's flags. A
 * copy that lost every flag that names SwiftShader still holds five of the tool's flags, so it is
 * read. A list for a real GPU, such as WebGPU's switch beside Vulkan's, holds two and is left out.
 * A name such as `chromium-swiftshader` is no flag, so a list of Playwright projects is left out.
 */
export function flagLists(text: string): FlagList[] {
	const lists: FlagList[] = [];
	for (const match of text.matchAll(/\[([^[\]]*)\]/g)) {
		const flags = [...(match[1] ?? '').matchAll(/'([^']*)'|"([^"]*)"/g)].map(
			(m) => m[1] ?? m[2] ?? '',
		);
		const known = flags.filter((flag) => SWIFTSHADER_ARGS.includes(flag)).length;
		const namesSwiftShader = flags.some(
			(flag) => flag.startsWith('--') && flag.includes('swiftshader'),
		);
		if (!namesSwiftShader && known < COPY_FLOOR) continue;
		lists.push({ line: text.slice(0, match.index).split('\n').length, flags });
	}
	return lists;
}

/** How many times `text` names one of the selectors, inside a list or outside one. */
function selectorCount(text: string): number {
	return SELECTORS.reduce((sum, flag) => sum + text.split(flag).length - 1, 0);
}

/** The docs pages, the skills and the READMEs: the files that developers copy from. */
function readerFiles(): string[] {
	return publishedFiles(ROOT).filter(
		(path) => /^(docs|skills)\//.test(path) || /^(packages\/[^/]+\/)?README\.md$/.test(path),
	);
}

describe('flagLists', () => {
	it('reads each copy, in either quote style, next to a link', () => {
		const text = [
			'```ts',
			"const a = ['--enable-unsafe-webgpu', '--use-vulkan=swiftshader'];",
			'```',
			'',
			'[a link](page.md)',
			'```json',
			'["--use-vulkan=swiftshader", "--no-sandbox"]',
			'```',
		].join('\n');
		expect(flagLists(text)).toEqual([
			{ line: 2, flags: ['--enable-unsafe-webgpu', '--use-vulkan=swiftshader'] },
			{ line: 7, flags: ['--use-vulkan=swiftshader', '--no-sandbox'] },
		]);
	});

	it('reads a copy that lost every flag that names SwiftShader', () => {
		expect(
			flagLists("['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--no-sandbox']"),
		).toEqual([
			{ line: 1, flags: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--no-sandbox'] },
		]);
	});

	it("leaves out a real GPU's list that holds two of the flags", () => {
		expect(flagLists("['--enable-unsafe-webgpu', '--enable-features=Vulkan']")).toEqual([]);
	});

	it('leaves out a list that holds one of the flags and nothing of SwiftShader', () => {
		expect(flagLists("const a = ['--no-sandbox'];")).toEqual([]);
	});

	it('leaves out a list whose only mention of SwiftShader is a name', () => {
		expect(
			flagLists("projects: [{ name: 'chromium-swiftshader', browserName: 'chromium' }]"),
		).toEqual([]);
	});
});

describe('the software GPU flags in the docs, the skills and the READMEs', () => {
	const copies = readerFiles().flatMap((file) => {
		const text = readFileSync(join(ROOT, file), 'utf8');
		const lists = flagLists(text);
		return lists.length === 0 && selectorCount(text) === 0 ? [] : [{ file, text, lists }];
	});

	it('appear somewhere, so the checks below have copies to read', () => {
		expect(copies.length).toBeGreaterThan(0);
	});

	it('sit in a list wherever a selector is named', () => {
		const loose = copies
			.filter(({ text, lists }) => {
				const inLists = lists.reduce(
					(sum, { flags }) => sum + flags.filter((flag) => SELECTORS.includes(flag)).length,
					0,
				);
				return selectorCount(text) !== inLists;
			})
			.map(({ file }) => `${file} names ${SELECTORS.join(' or ')} outside a list. ${FORM}`);
		expect(loose).toEqual([]);
	});

	it("match the command line tool's list in every copy", () => {
		const expected = JSON.stringify(SWIFTSHADER_ARGS);
		const wrong = copies.flatMap(({ file, lists }) =>
			lists
				.filter(({ flags }) => JSON.stringify(flags) !== expected)
				.map(
					({ line, flags }) =>
						`${file}:${line} lists ${JSON.stringify(flags)}, and SWIFTSHADER_ARGS in packages/cli/src/browser.js lists ${expected}. ${FORM}`,
				),
		);
		expect(wrong).toEqual([]);
	});
});
