// The test of a quality setting that changes during play while a shader file that it needs is
// missing: no frame leaves an object out, and once the file is there the scene draws as on a page
// that starts with the new settings.
import { expect, type Page } from '@playwright/test';
import { REFERENCE_PRESET_SWITCH } from '../../bench/lib/parity.ts';
import { differentShare } from './images.ts';
import { pageResult } from './page-result.ts';
import { endRoutes, routeUntilEnded } from './routes.ts';

interface SettingSwitchResult {
	error?: string;
	tier: string;
	pictures: string[];
	skippedDraws: number;
	failures: string[];
}

export interface SettingSwitch {
	/** The sketch's file with its own switches. */
	sketch: string;
	/** The quality settings before the change and after it. */
	from: Record<string, unknown>;
	to: Record<string, unknown>;
	/** The names of the shader files that the change asks for, or none when the page has them. */
	files?: RegExp;
	/** The least share of the pixels that the change shows in. */
	shows: number;
}

/** The longest that a page may take, in ms, and a test with its two pages. */
const PAGE_LIMIT_MS = 60_000;
export const SWITCH_TEST_LIMIT_MS = 3 * PAGE_LIMIT_MS;
/** The most that a channel may differ for two pixels to count as the same. */
const CHANNEL = 8;
/** The share of pixels that may differ between two pictures of one state. */
const MAX_DIFFERENT = 0.002;

async function drawn(page: Page): Promise<SettingSwitchResult & { drawn: Buffer[] }> {
	const found = await pageResult<SettingSwitchResult>(page, PAGE_LIMIT_MS);
	expect(found.error).toBeUndefined();
	expect(found.failures).toEqual([]);
	expect(found.skippedDraws, 'the draws that frames skipped').toBe(0);
	return { ...found, drawn: found.pictures.map((pixels) => Buffer.from(pixels, 'base64')) };
}

/** Waits until the page is at the stage `name`. */
const reached = (page: Page, name: string) =>
	page.waitForSelector(`body[data-stage=${name}]`, { timeout: PAGE_LIMIT_MS });
const sendOn = (page: Page) => page.evaluate("dispatchEvent(new Event('go-on'))");

/** The address of the page that changes the settings of `sketch` on `tier`. */
const addressOf = (tier: string, sketch: string, start: object, changed?: object) =>
	`setting-switch.html?gpu=${tier}&${REFERENCE_PRESET_SWITCH}&${new URLSearchParams({
		sketch,
		from: JSON.stringify(start),
		...(changed && { to: JSON.stringify(changed) }),
	})}`;

/** Changes the settings on `tier` from `from` to `to`, and returns the shader files that it asks for. */
export async function filesOfSwitch(
	page: Page,
	tier: 'webgpu' | 'compat' | 'webgl2',
	{ sketch, from, to }: Pick<SettingSwitch, 'sketch' | 'from' | 'to'>,
): Promise<string[]> {
	await page.goto(addressOf(tier, sketch, from, to));
	await reached(page, 'drawn');
	const files: string[] = [];
	page.context().on('request', (request) => {
		const file = /\/(shaders-[^/?]*)/.exec(request.url())?.[1];
		if (file) files.push(file);
	});
	await sendOn(page);
	await reached(page, 'switched');
	await sendOn(page);
	await drawn(page);
	return files;
}

/** Changes the settings on `tier` as `change` says, with the files that it asks for held back. */
export async function switchWithFilesHeld(
	page: Page,
	tier: 'webgpu' | 'compat' | 'webgl2',
	{ sketch, from, to, files, shows }: SettingSwitch,
): Promise<void> {
	const address = (start: object, changed?: object) => addressOf(tier, sketch, start, changed);
	await page.goto(address(from, to));
	await reached(page, 'drawn');
	let asked = 0;
	let letThrough = () => {};
	const held = new Promise<void>((resolve) => {
		letThrough = resolve;
	});
	if (files)
		await routeUntilEnded(page.context(), files, async (route) => {
			asked++;
			await held;
			return route.fallback();
		});
	await sendOn(page);
	await reached(page, 'switched');
	if (files) expect(asked, 'the shader files that the change asks for').toBeGreaterThan(0);
	letThrough();
	await sendOn(page);
	const switched = await drawn(page);
	endRoutes(page);
	expect(switched.tier).toBe(tier === 'compat' ? 'webgpu-compat' : tier);
	const [before, after] = switched.drawn as [Buffer, Buffer];
	expect(differentShare(after, before, CHANNEL), 'what the change shows').toBeGreaterThan(shows);

	await page.goto(address({ ...from, ...to }));
	const [still] = (await drawn(page)).drawn as [Buffer];
	expect(
		differentShare(after, still, CHANNEL),
		'the picture against a page that starts so',
	).toBeLessThanOrEqual(MAX_DIFFERENT);
}
