import { afterEach, describe, expect, it } from 'bun:test';
import { PERMUTATION_UPSCALE } from '../generated/gpu';
import { PermutationRecording } from './permutation-recording';

/** The page's global, where a recording publishes its words. */
const view = globalThis as unknown as {
	window?: Published;
};

/** The globals that a recording writes: the answer, and the words found so far. */
type Published = { __null3dPermutations?: number[]; __null3dPermutationsHeard?: number[] };

/** A stand-in for the page's window, which the recording publishes into. */
function pageWindow(): Published {
	const window: Published = {};
	view.window = window;
	return window;
}

afterEach(() => {
	delete view.window;
});

describe('PermutationRecording', () => {
	it('shows each word as the drawing thread finds it, apart from the answer', () => {
		const window = pageWindow();
		const recording = new PermutationRecording('render');
		recording.heard(0x20);
		expect(window.__null3dPermutationsHeard).toEqual([0x20, PERMUTATION_UPSCALE]);
		recording.heard(0x10);
		expect(window.__null3dPermutationsHeard).toEqual([0x10, 0x20, PERMUTATION_UPSCALE]);
		// The same word twice changes nothing.
		recording.heard(0x20);
		expect(window.__null3dPermutationsHeard).toEqual([0x10, 0x20, PERMUTATION_UPSCALE]);
		// A tool that waits for the answer must not take the first streamed word for it: a held
		// frame read that way recorded one word of a scene's dozens.
		expect(window.__null3dPermutations).toBeUndefined();
		recording.answered('render', [0x40]);
		expect(window.__null3dPermutations).toEqual([0x10, 0x20, 0x40, PERMUTATION_UPSCALE]);
	});

	it("publishes the words that a stop gathers, including another thread's", () => {
		const window = pageWindow();
		const recording = new PermutationRecording('render');
		recording.answered('sketch', [0x30]);
		expect(window.__null3dPermutations).toBeUndefined();
		recording.answered('render', [0x20, 0x30]);
		expect(window.__null3dPermutations).toEqual([0x20, 0x30, PERMUTATION_UPSCALE]);
	});

	it('lists the build that scales the picture once a word arrives, and stays empty without one', () => {
		const window = pageWindow();
		const recording = new PermutationRecording('render');
		recording.answered('render', []);
		expect(window.__null3dPermutations).toEqual([]);
		recording.answered('render', [0]);
		expect(window.__null3dPermutations).toEqual([0, PERMUTATION_UPSCALE]);
	});
});
