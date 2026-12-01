// The harness's report line and its allowance for a compressed image.

import { expect, test } from 'bun:test';
import {
	IMAGE_ALLOWANCE_MOST,
	IMAGE_EXPANSION,
} from '../../../packages/cli/src/assets/image-allowance.js';
import { modelAllowance } from '../../../packages/engine/src/scene/file-limits.ts';
import { imageAllowance } from './guard.ts';
import { rerunLine } from './report.ts';

test('a rerun line names the seed, the target and the case', () => {
	expect(rerunLine('tga', 7, 67)).toBe('    again: bun run fuzz --target tga --seed 7 --case 67');
});

test('a compressed image may expand past the model allowance, up to the model cap', () => {
	// A small file keeps the model allowance, which is more than its format's expansion.
	expect(imageAllowance(1627)).toBe(64 * 1024 * 1024 + 32 * 1627);
	// A run-length TGA of 1.27 MB asks for a 324 MB array, so the allowance follows its expansion.
	expect(imageAllowance(1_270_000)).toBe(1 << 30);
	// The expansion is capped, so a large file cannot allow more than the engine's model cap.
	expect(imageAllowance(4_200_000)).toBe(1 << 30);
});

test('the shared allowance is the engine model allowance or the format expansion', () => {
	// The CLI cannot import the engine's model allowance, so its figures are repeated in the shared
	// module. This fails if a change moves one without the other.
	for (const bytes of [0, 1, 1627, 4096, 65_536, 1_270_000, 4_200_000, 40_000_000, 1 << 30])
		expect(imageAllowance(bytes)).toBe(
			Math.min(IMAGE_ALLOWANCE_MOST, Math.max(modelAllowance(bytes), IMAGE_EXPANSION * bytes)),
		);
});
