// A mirror draws no depth prepass while the camera's view has one, and shows the same picture as with
// one, to the pixel, on the three GPU paths. The scene holds masked leaves, see-through panes,
// sprites, a sky, fog and two boxes in one place (tests/pages/sketches/mirror-prepass-sketch.ts). On
// WebGPU, High also writes the bounce light's surface term in the prepass, which a mirror leaves out.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Result {
	error?: string;
	tier: string;
	width: number;
	height: number;
	pixels: string;
}

const PATHS = [
	{ path: 'webgpu', tier: 'webgpu' },
	{ path: 'compat', tier: 'webgpu-compat' },
	{ path: 'webgl2', tier: 'webgl2' },
];

async function frame(page: Page, search: string): Promise<Result> {
	await page.goto(`mirror-prepass.html?hold=1&prepass=on&${search}`);
	const result = await pageResult<Result>(page, 100_000);
	expect(result.error).toBeUndefined();
	return result;
}

for (const { path, tier } of PATHS)
	for (const preset of ['low', 'high'])
		test(`a mirror without a depth prepass draws the same picture on ${path} at ${preset}`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const search = `gpu=${path}&preset=${preset}`;
			const alone = await frame(page, search);
			test.skip(alone.tier !== tier, `this browser has no ${path}`);
			const both = await frame(page, `${search}&mirror-prepass=on`);
			expect([both.width, both.height]).toEqual([alone.width, alone.height]);
			const [a, b] = [alone, both].map(({ pixels }) => Buffer.from(pixels, 'base64')) as [
				Buffer,
				Buffer,
			];
			let differ = 0;
			for (let at = 0; at < a.length; at += 4)
				if (a.compare(b, at, at + 4, at, at + 4) !== 0) differ++;
			expect(differ, 'pixels that differ').toBe(0);
		});
