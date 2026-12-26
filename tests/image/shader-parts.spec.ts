// The engine gives a browser, for each stage of a render pipeline, only the part of the shader that
// the stage's entry point uses. The page cuts the generated shaders the same way and builds each
// program from its two parts in Chrome.
import { expect, test } from '@playwright/test';
import { pageResultWhileProgressing } from '../lib/page-result.ts';

interface PartsResult {
	error?: string;
	webgpu: boolean;
	programs: number;
	modules: number;
	whole: string[];
	failures: string[];
}

/** The test fails when its page notes no new step for this long. */
const STALL_MS = 60_000;

/**
 * The pages that share the check of every build, when this variable gives their number. The spec
 * otherwise checks the smallest and the largest build of each shader, on one page.
 */
const PAGES = Number(process.env.NULL3D_SHADER_PARTS_PAGES ?? 0);
const QUERIES =
	PAGES > 0 ? Array.from({ length: PAGES }, (_, k) => `?part=${k + 1}&parts=${PAGES}`) : [''];

for (const query of QUERIES)
	test(`the parts that the engine cuts from its shaders build each program${query && `, ${query}`}`, async ({
		page,
	}) => {
		test.setTimeout(10 * 60_000);
		await page.goto(`shader-parts.html${query}`);
		const result = await pageResultWhileProgressing<PartsResult>(page, STALL_MS);
		expect(result.error).toBeUndefined();
		expect(result.webgpu).toBe(true);
		expect(result.failures).toEqual([]);
		// The engine reads every shader that its own build writes, so it hands none over whole.
		expect(result.whole).toEqual([]);
		if (!query) expect(result.programs).toBeGreaterThan(0);
		console.log(`${result.programs} programs from ${result.modules} modules`);
	});
