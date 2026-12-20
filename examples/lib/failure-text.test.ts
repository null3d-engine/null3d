import { describe, expect, it } from 'bun:test';
import { friendlyFailure, lowQualityHref } from './failure-text';

/** An engine failure with its own code and text. */
function failure(code: string, message: string): Error {
	return Object.assign(new Error(message), { code });
}

describe('the text a failed demo shows', () => {
	it('explains a GPU loss and offers low quality', () => {
		for (const error of [
			failure('E1302', 'the render worker lost its GPU: the GPU device was lost'),
			failure('E1404', 'the render worker failed: GPUTexture.createView: Unable to create view.'),
			failure(
				'E1404',
				'the render worker failed: Range consisting of offset and length are out of bounds.',
			),
			failure(
				'E1404',
				'the render worker failed: GPUDevice.createBuffer: Unable to create buffer.',
			),
			failure('E1404', 'the render worker failed: out of memory.'),
		]) {
			const shown = friendlyFailure(error);
			expect(shown.retry).toBe(true);
			expect(shown.text).toContain('ran out of graphics memory');
		}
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
