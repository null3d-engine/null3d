import { describe, expect, it } from 'bun:test';
import { missingVariantWarning } from '../../packages/engine/src/gpu/variants.ts';
import {
	type LostDraw,
	LostDrawLog,
	lostDrawError,
	pageAddress,
	saysLostDraw,
} from './lost-draws.ts';

const PAGE = '/tests/pages/image.html?gpu=webgpu&sketch=/sketches/leaves.ts';
const WORD = missingVariantWarning('engine template 1', 0x10300030, false);
const JOINTS = missingVariantWarning('custom material 40', 0x40, true);
const FILE =
	'null3D: engine template 6 needs a shader file that did not load, so the engine draws without it: no shader module holds the WGSL builds of hash with permutation bits 0.';
const lost = (...texts: string[]): LostDraw[] => texts.map((text) => ({ page: PAGE, text }));

/** A console message of `page`, as a context's listener hears it. */
const message = (page: unknown, text: string) => ({ page: () => page, text: () => text });

/** A browser with the parts that the log reads, which the test drives by hand. */
function fakeBrowser() {
	const opened: ((context: unknown) => void)[] = [];
	const context = () => {
		const heard: ((said: unknown) => void)[] = [];
		return {
			on: (_event: string, listener: (said: unknown) => void) => heard.push(listener),
			say: (page: unknown, text: string) => {
				for (const listener of heard) listener(message(page, text));
			},
		};
	};
	const first = context();
	return {
		first,
		open: () => {
			const added = context();
			for (const listener of opened) listener(added);
			return added;
		},
		browser: {
			contexts: () => [first],
			on: (_event: string, listener: (added: unknown) => void) => opened.push(listener),
		} as never,
	};
}

describe('a console message about a lost draw', () => {
	it('is each of the engine texts that leave something out of the picture', () => {
		for (const text of [WORD, JOINTS, FILE]) expect(saysLostDraw(text)).toBe(true);
	});

	it('is no other warning', () => {
		expect(saysLostDraw('null3D: the page draws instead of a worker')).toBe(false);
		expect(saysLostDraw('loadGltf() uses an extension, and draws without its data')).toBe(false);
	});
});

describe('the error of a test whose page lacks a draw', () => {
	it('names the word and the page once for each different message', () => {
		const text = lostDrawError(lost(WORD, WORD, FILE))?.message ?? '';
		expect(text.split(PAGE)).toHaveLength(3);
		expect(text).toContain('0x10300030');
		expect(text).toContain('the WGSL builds of hash');
	});

	it('leaves out what the test says that it expects, and nothing else', () => {
		expect(lostDrawError(lost(WORD), ['0x10300030'])).toBeUndefined();
		expect(lostDrawError(lost(WORD, FILE), ['0x10300030'])?.message).not.toContain('0x10300030');
		expect(lostDrawError([])).toBeUndefined();
	});
});

describe('the record of a browser', () => {
	it('hears the open contexts and the ones that open later, and gives each message once', () => {
		const { browser, first, open } = fakeBrowser();
		const log = new LostDrawLog();
		log.watch(browser);
		const one = { url: () => `http://localhost:5173${PAGE}` };
		const other = { url: () => 'about:blank' };
		first.say(one, WORD);
		first.say(one, 'another message');
		open().say(other, FILE);
		expect(log.take(one as never)).toEqual(lost(WORD));
		expect(log.take()).toEqual([{ page: 'about:blank', text: FILE }]);
		expect(log.take()).toEqual([]);
	});

	it('names a page without the server that it came from', () => {
		expect(pageAddress(`https://localhost:5174${PAGE}`)).toBe(PAGE);
		expect(pageAddress('about:blank')).toBe('about:blank');
	});
});
