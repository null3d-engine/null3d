import { describe, expect, it } from 'bun:test';
import {
	UPSCALE_FINER,
	UPSCALE_PLAIN,
	UPSCALE_SMALL,
	upscalePixelShare,
} from '../../shared/upscale-word';
import { atFullSize } from './full-size-maps';

describe('atFullSize', () => {
	it('moves a plain map read toward the larger copies by the share of a pixel', () => {
		expect(atFullSize('let a = textureSample(t, s, fold(uv, vec2(1f, 2f)), layer[0]);', 0.5)).toBe(
			'let a = textureSampleBias(t, s, fold(uv, vec2(1f, 2f)), layer[0], -1.0000);',
		);
	});

	it('narrows every change between pixels, once where a map read takes it', () => {
		expect(atFullSize('let w = fwidth((a + b(c)));', 0.5)).toBe(
			'let w = (fwidth((a + b(c))) * 0.50000);',
		);
		expect(atFullSize('textureSampleGrad(t, s, uv, dpdx(uv), dpdyFine(uv))', 0.5)).toBe(
			'textureSampleGrad(t, s, uv, (dpdx(uv) * 0.50000), (dpdyFine(uv) * 0.50000))',
		);
	});

	it('keeps the steps to the next pixel in a shader that reads the scene’s depth there', () => {
		const depth = 'var scene_depth: texture_2d<f32>;';
		expect(atFullSize(`${depth} let x = dpdx(p); textureSampleGrad(t, s, uv, x, y);`, 0.5)).toBe(
			`${depth} let x = dpdx(p); textureSampleGrad(t, s, uv, (x) * 0.50000, (y) * 0.50000);`,
		);
	});

	it('leaves the reads that name their own level alone', () => {
		const code =
			'textureSampleLevel(t, s, uv, 0f); textureSampleCompareLevel(t, s, uv, d); textureLoad(t, p, 0);';
		expect(atFullSize(code, 0.5)).toBe(code);
	});
});

describe('upscalePixelShare', () => {
	it('is a canvas pixel over a drawn one, and 1 without the history', () => {
		expect(upscalePixelShare(2000)).toBe(0.5);
		expect(upscalePixelShare(2000 + UPSCALE_SMALL)).toBe(0.5);
		expect(upscalePixelShare(2000 + UPSCALE_FINER)).toBe(0.25);
		expect(upscalePixelShare(2000 + UPSCALE_PLAIN)).toBe(1);
		expect(upscalePixelShare(0)).toBe(1);
	});
});
