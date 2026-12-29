import { describe, expect, it } from 'bun:test';
import {
	missingVariantWarning,
	refusedCallsError,
} from '../../packages/engine/src/gpu/variants.ts';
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
const LINES =
	"EngineError: E1451: the shader file of the debug drawing 'debug_lines' did not load: Failed to fetch.";
const REFUSED = refusedCallsError('INVALID_OPERATION');
const BROWSER =
	'[.WebGL-0x11c00] GL_INVALID_OPERATION: glDrawArraysInstanced: It is undefined behaviour to use a uniform buffer that is too small.';
const CALL = 'WebGL: INVALID_VALUE: bufferSubData: buffer overflow';
const FULL = '[.WebGL-0x11c00] GL_OUT_OF_MEMORY: glBufferData: Failed to allocate the buffer.';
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
		for (const text of [WORD, JOINTS, FILE, LINES, REFUSED, BROWSER, CALL, FULL])
			expect(saysLostDraw(text)).toBe(true);
	});

	it('is no other warning', () => {
		expect(saysLostDraw('[.WebGL-0x11c00] GL Driver Message: GPU stall due to ReadPixels')).toBe(
			false,
		);
		expect(saysLostDraw('null3D: the page draws instead of a worker')).toBe(false);
		// A debug view whose file is missing leaves the picture as it was.
		expect(saysLostDraw(LINES.replace('debug_lines', 'debug_view'))).toBe(false);
		expect(saysLostDraw('loadGltf() uses an extension, and draws without its data')).toBe(false);
	});
});

describe('the error of a test whose page lacks a draw', () => {
	it('gives the advice about the shader list only where a shader is missing', () => {
		const list = 'NULL3D_SHADER_PERMUTATIONS';
		expect(lostDrawError(lost(REFUSED, CALL, BROWSER))?.message).not.toContain(list);
		expect(lostDrawError(lost(REFUSED, WORD))?.message).toContain(list);
	});

	it('refuses an expected text that every message of a refused call holds', () => {
		for (const part of ['WebGL2', 'WebGL2 refused calls', 'INVALID_', 'picture', 'WebGL:'])
			expect(lostDrawError(lost(REFUSED, CALL), [part])?.message).toContain('names no shader');
		expect(lostDrawError(lost(REFUSED), ['INVALID_OPERATION'])).toBeUndefined();
	});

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

	it('says that a message which the test expects did not come', () => {
		const text = lostDrawError(lost(WORD), ['0x10300030', '0x00000124'])?.message ?? '';
		expect(text).toContain('no page gave the message that the test expects: 0x00000124');
		expect(text).not.toContain('0x10300030');
	});

	it('refuses an expected text that every message holds, and still names the messages', () => {
		const fixed = missingVariantWarning('', 0, false).split('00000000');
		for (const part of ['', ' ', '.', 'null3D', '0x', 'The engine', fixed[1] as string]) {
			const text = lostDrawError(lost(WORD), [part])?.message ?? '';
			expect(text).toContain(`expectedLostDraws holds ${JSON.stringify(part)}`);
			expect(text).toContain('0x10300030');
		}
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
