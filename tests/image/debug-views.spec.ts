// Every debug view builds and draws over a scene with soft shadows, cloud shadows, bounce light and
// local lights that cast shadows. The soft edges of the sun's shadow are joined into the built
// shaders as text, so a view whose shader lacks a resource that the joined functions read fails to
// build its pipeline: this page test builds every debug view on both GPU paths, so a new table or
// binding that one of their shaders lacks fails here.
import { expect, test } from '@playwright/test';
import { ENGINE_DEBUG_VIEWS } from '../../packages/engine/src/debug/view-names.ts';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes once the scene has settled. */
interface Result {
	tier: string;
	directDraws: boolean;
	errors: string[];
	settled?: string;
	capture?: string;
	frame?: number;
}

/** The debug shader module that view `view` loads, by its file name, or undefined for the lit view. */
function shaderOf(view: string): string | undefined {
	switch (view) {
		case 'lit':
			return undefined;
		case 'motion':
			return 'motion-view';
		case 'lightmap':
		case 'lightmap-direction':
		case 'lightmap-zero':
			return 'light-map-view';
		case 'lightmap-weight':
		case 'environment-share':
			return 'debug-lit-channel';
		default:
			return 'debug-view';
	}
}

test.beforeEach(({ browserName: _browserName }, testInfo) => {
	test.skip(testInfo.project.name === 'production build', 'no debug views in a production build');
});

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const view of ENGINE_DEBUG_VIEWS)
		test(`${view} builds with soft shadows, clouds, bounce and local lights on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(120_000);
			const modules: string[] = [];
			page.on('request', (request) => {
				const match = /\/shaders-([a-z0-9-]+)-(?:wgsl|glsl)\b/.exec(request.url());
				if (match) modules.push(match[1] as string);
			});
			await page.goto(`debug-views.html?gpu=${gpu}&preset=high&view=${view}`);
			const result = await pageResult<Result>(page, 90_000);
			expect(result.tier).toBe(gpu);
			expect(result.errors, 'the engine reported no error').toEqual([]);
			expect(result.settled, 'the scene settled').toBeUndefined();
			expect(result.capture, 'a frame was captured').toBeUndefined();
			expect(result.frame, 'a frame was drawn').toBeGreaterThan(0);
			const module = shaderOf(view);
			if (module !== undefined)
				expect(modules, `${view} loads its debug shaders`).toContain(module);
		});
