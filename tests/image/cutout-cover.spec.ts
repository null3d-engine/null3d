// Alpha to coverage with `alphaToCoverage: 'centered'` keeps a far cut-out surface's cover. A far
// crown's leaves read several texels a pixel, so their alpha changes across each pixel, and the fade
// that smooths the cut edges covers much of every pixel. The engine's default fade, the centered
// one, covers what the cut keeps, on average. Three.js's fade starts at the cutoff and takes half
// the alpha's change off every pixel, so it thins the surface well below the cover that a plain cut
// gives it. WebGL2 hands the coverage to the GPU's own alpha to coverage, which turns an alpha into
// samples its own way, so its bounds are wider.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** The least and the most share of the cut square's cover that the centered fade may take. */
const BOUNDS: Record<string, [number, number]> = {
	webgpu: [0.95, 1.05],
	compat: [0.95, 1.05],
	webgl2: [0.85, 1.2],
};

/** The most share of the cut square's cover that three.js's fade takes, well below the cut's. */
const THREE_MOST = 0.7;

for (const [gpu, [least, most]] of Object.entries(BOUNDS))
	test(`a far cut-out surface keeps its cover with the centered fade on ${gpu}`, async ({
		page,
		browserName,
	}, info) => {
		test.skip(
			browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
			"the fade's bounds are measured on a real GPU",
		);
		const read = async (a2c: 'centered' | 'three' | 'off') => {
			await page.goto(`cutout-cover.html?gpu=${gpu}&a2c=${a2c}`);
			const result = await pageResult<{
				error?: string;
				mass: { linear: number; display: number };
			}>(page, 60_000);
			expect(result.error).toBeUndefined();
			// Compatibility mode resolves MSAA's samples on its 8-bit path, after the tone mapping.
			return gpu === 'compat' ? result.mass.display : result.mass.linear;
		};
		const centered = await read('centered');
		const faded = await read('three');
		const cut = await read('off');
		expect(cut).toBeGreaterThan(0);
		expect(centered / cut).toBeGreaterThanOrEqual(least);
		expect(centered / cut).toBeLessThanOrEqual(most);
		// Three.js's fade from the cutoff up thins the surface.
		expect(faded / cut).toBeLessThanOrEqual(THREE_MOST);
	});
