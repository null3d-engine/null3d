import { describe, expect, it } from 'bun:test';
import { friendlyFailure, lowQualityHref } from './failure-text';

/** An engine failure with its own code and text. */
function failure(code: string, message: string): Error {
	return Object.assign(new Error(message), { code });
}

describe('the text a failed demo shows', () => {
	it('explains a full GPU memory and offers low quality', () => {
		for (const error of [
			failure('E1302', 'the render worker lost its GPU: Not enough memory left.'),
			failure('E1404', 'the render worker failed: out of memory.'),
		]) {
			const shown = friendlyFailure(error);
			expect(shown.retry).toBe(true);
			expect(shown.text).toContain('ran out of graphics memory');
		}
	});

	it('explains a lost GPU, and does not call it a full memory', () => {
		for (const error of [
			failure('E1302', 'the render worker lost its GPU: the GPU device was lost'),
			failure('E1404', 'the render worker failed: GPUTexture.createView: Unable to create view.'),
			failure(
				'E1404',
				'the render worker failed: GPUDevice.createBuffer: Unable to create buffer.',
			),
		]) {
			const shown = friendlyFailure(error);
			expect(shown.retry).toBe(true);
			expect(shown.text).toContain('took the graphics processor away');
			expect(shown.text).not.toContain('memory');
		}
	});

	it('explains a browser that was too busy, and does not call it a full memory', () => {
		const shown = friendlyFailure(
			failure(
				'E1404',
				'the render worker failed: Range consisting of offset and length are out of bounds.',
			),
		);
		expect(shown.retry).toBe(true);
		expect(shown.text).toContain('too busy to draw');
		expect(shown.text).not.toContain('memory');
	});

	it('offers no retry for a scene that is too heavy for the device', () => {
		const error = Object.assign(failure('E1302', 'the render worker lost its GPU: GPU hang.'), {
			gpu: { cause: 'too-heavy', losses: 2, preset: 'low', renderScale: 0.333 },
		});
		expect(friendlyFailure(error)).toEqual({
			text: 'This device is not powerful enough for this scene.',
			retry: false,
		});
	});

	it('explains a shader that the GPU refused', () => {
		const shown = friendlyFailure(failure('E1309', 'the GPU refused a shader of the engine.'));
		expect(shown.retry).toBe(false);
		expect(shown.text).toContain('cannot draw this scene with WebGPU');
	});

	it('keeps any other failure as the engine said it', () => {
		const error = failure('E1404', 'the render worker failed: a draw list is truncated at word 12');
		expect(friendlyFailure(error)).toEqual({
			text: 'the render worker failed: a draw list is truncated at word 12',
			retry: false,
		});
		expect(friendlyFailure(new Error('the model did not load'))).toEqual({
			text: 'the model did not load',
			retry: false,
		});
	});
});

describe('the low quality address', () => {
	it('keeps the page and its other settings, and names the lowest preset', () => {
		expect(lowQualityHref('https://example.test/demos/creek/?stats=on&preset=high')).toBe(
			'https://example.test/demos/creek/?stats=on&preset=low',
		);
		expect(lowQualityHref('https://example.test/demos/island/')).toBe(
			'https://example.test/demos/island/?preset=low',
		);
	});
});
