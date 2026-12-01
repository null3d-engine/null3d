// The harness's report line and its allowance for a compressed image.

import { expect, test } from 'bun:test';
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
