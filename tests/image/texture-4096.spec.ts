// A 4096 x 4096 KTX2 texture in a live engine on both GPU paths and in every thread mode. The
// device must take the size, the texture must keep every mip level in the format that its
// compressed families give, its GPU bytes must match the engine's count, a frame of its 2-texel
// checker must show both tones with a sharp step, and the upload must spread over frames. A
// texture downscaled to 2048 would average each pair of cells into one gray tone.
import { expect, test } from '@playwright/test';
import { modeProblems } from '../lib/engine-checks.ts';
import { deviceFamilies } from '../lib/ktx2-checks.ts';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { type Texture4096Result, texture4096Problems } from '../lib/texture-4096-checks.ts';

const FAMILY_FORMAT = {
	astc: 'astc-4x4-unorm',
	bc: 'bc7-rgba-unorm',
	etc2: 'etc2-rgb8unorm',
} as const;

for (const gpu of ['webgpu', 'webgl2'] as const) {
	for (const family of ['astc', 'bc', 'etc2'] as const) {
		test(`a 4096 texture takes the ${family} format that the device has, on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(150_000);
			await page.goto(`texture-4096.html?gpu=${gpu}&compression=${family}`);
			const result = await pageResult<Texture4096Result & { error?: string }>(page, 120_000);
			expect(result.error).toBeUndefined();
			const supported = deviceFamilies(result.features).includes(family);
			const expected = supported ? FAMILY_FORMAT[family] : 'rgba8unorm';
			expect(texture4096Problems(result, expected)).toEqual([]);
		});
	}
}

for (const { gpu, mode } of modeCells({ compat: false })) {
	test(`a 4096 texture keeps its size, levels and contrast, on ${gpu}, ${mode.name}`, async ({
		page,
	}) => {
		test.setTimeout(150_000);
		await page.goto(`texture-4096.html?gpu=${gpu}&${mode.query}`);
		const result = await pageResult<Texture4096Result & { error?: string }>(page, 120_000);
		expect(result.error).toBeUndefined();
		expect(modeProblems(result.mode, mode)).toEqual([]);
		expect(texture4096Problems(result)).toEqual([]);
	});
}
