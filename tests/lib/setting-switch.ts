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
	preset: string;
	pictures: string[];
	skippedDraws: number;
	failures: string[];
	/** True when the engine measured which preset the scene runs with. */
	calibrated: boolean;
}

export interface SettingSwitch {
	/** The sketch's file with its own switches. */
	sketch: string;
	/** The quality settings before the change and after it. */
	from: Record<string, unknown>;
	to: Record<string, unknown>;
	/** The names of the shader files that the change asks for, or none when the page has them. */
	files?: RegExp;
	/** The least share of the pixels that the change shows in, or none where it may show in none. */
	shows?: number;
}

/** The longest that a page may take, in ms, and a test with its two pages. */
const PAGE_LIMIT_MS = 60_000;
export const SWITCH_TEST_LIMIT_MS = 3 * PAGE_LIMIT_MS;
/** The most that a channel may differ for two pixels to count as the same. */
export const CHANNEL = 8;
/**
 * The channel difference that shows a stalled switch's change. Two captures of one state are byte
 * for byte the same, so no difference is rounding: the heaviest settings change the picture by 4 to
 * 7 levels in about a third of a per cent of pixels or more on a real GPU and on the software GPU,
 * while smaller differences could be a device's rounding between frames.
 */
const STALL_CHANNEL = 3;
/** The share of pixels that may differ between two pictures of one state. */
const MAX_DIFFERENT = 0.002;
/**
 * How long after the page announces its switch the test waits for the shader file that the change
 * asks for to be requested. The page announces the stage after a fixed measure window, while the
 * sketch worker asks for the new file once it applies the change; a stalled worker can ask after
 * the stage appears, so the test waits for the request itself, within this bound.
 */
const HELD_REQUEST_WAIT_MS = 10_000;

/** The address of the page that changes the settings of `sketch` on `tier`. */
const addressOf = (tier: string, sketch: string, start: object, changed?: object) =>
	`setting-switch.html?gpu=${tier}&${REFERENCE_PRESET_SWITCH}&${new URLSearchParams({
		sketch,
		from: JSON.stringify(start),
		...(changed && { to: JSON.stringify(changed) }),
	})}`;

/** The page's result, where frames may leave draws out if `skips`. */
async function drawn(
	page: Page,
	skips = false,
): Promise<SettingSwitchResult & { drawn: Buffer[] }> {
	const found = await pageResult<SettingSwitchResult>(page, PAGE_LIMIT_MS);
	expect(found.error).toBeUndefined();
	expect(found.failures).toEqual([]);
	if (!skips) expect(found.skippedDraws, 'the draws that frames skipped').toBe(0);
	return { ...found, drawn: found.pictures.map((pixels) => Buffer.from(pixels, 'base64')) };
}

/** Waits until the page is at the stage `name`. */
const reached = (page: Page, name: string) =>
	page.waitForSelector(`body[data-stage=${name}]`, { timeout: PAGE_LIMIT_MS });
const sendOn = (page: Page) => page.evaluate("dispatchEvent(new Event('go-on'))");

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

/**
 * Changes the settings on `tier`, where the files that the change asks for are gone from the server.
 * The scene keeps its picture, and the console warns once for each file's shaders.
 */
export async function switchWithFilesGone(
	page: Page,
	tier: 'webgpu' | 'compat' | 'webgl2',
	{ sketch, from, to, files }: Required<Omit<SettingSwitch, 'shows'>>,
): Promise<void> {
	const warnings: string[] = [];
	page.on('console', (message) => {
		if (message.type() === 'warning') warnings.push(message.text());
	});
	await page.goto(addressOf(tier, sketch, from, to));
	await reached(page, 'drawn');
	const before = warnings.length;
	await routeUntilEnded(page.context(), files, (route) => route.fulfill({ status: 404 }));
	await sendOn(page);
	await reached(page, 'switched');
	await sendOn(page);
	const [start, end] = (await drawn(page)).drawn as [Buffer, Buffer];
	endRoutes(page);
	expect(
		differentShare(end, start, CHANNEL),
		'the picture against the one before',
	).toBeLessThanOrEqual(MAX_DIFFERENT);
	const missed = warnings.slice(before).filter((text) => text.includes('could not download'));
	expect(missed.length, 'the warnings of the missing files').toBeGreaterThan(0);
	expect(new Set(missed).size, 'each warning comes once').toBe(missed.length);
}

/**
 * Changes the settings on `tier`, where the shader files that `files` names lack every build with
 * the permutation bit `bit`, as after a build with a shader list that is too short. Returns the
 * pictures before the change and after it. The console warns of each missing build once.
 */
export async function switchWithBuildsGone(
	page: Page,
	tier: 'webgpu' | 'compat' | 'webgl2',
	{ sketch, from, to, files, bit }: Required<Omit<SettingSwitch, 'shows'>> & { bit: number },
): Promise<[Buffer, Buffer]> {
	const warnings: string[] = [];
	page.on('console', (message) => {
		if (message.text().includes('which the shader list lacks')) warnings.push(message.text());
	});
	await routeUntilEnded(page.context(), files, async (route) => {
		const response = await route.fetch();
		const body = (await response.text()).replace(/permutation: (\d+)/g, (entry, word) =>
			Number(word) & bit ? 'permutation: -1' : entry,
		);
		await route.fulfill({ response, body });
	});
	await page.goto(addressOf(tier, sketch, from, to));
	await reached(page, 'drawn');
	expect(warnings, 'the missing builds before the change').toEqual([]);
	await sendOn(page);
	await reached(page, 'switched');
	await sendOn(page);
	const pictures = (await drawn(page, true)).drawn as [Buffer, Buffer];
	endRoutes(page);
	expect(warnings.length, 'the warnings of the missing builds').toBeGreaterThan(0);
	expect(new Set(warnings).size, 'each warning comes once').toBe(warnings.length);
	return pictures;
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
	let noteAsked = () => {};
	const held = new Promise<void>((resolve) => {
		letThrough = resolve;
	});
	const arrived = new Promise<void>((resolve) => {
		noteAsked = resolve;
	});
	if (files)
		await routeUntilEnded(page.context(), files, async (route) => {
			asked++;
			noteAsked();
			await held;
			return route.fallback();
		});
	await sendOn(page);
	await reached(page, 'switched');
	if (files) {
		// The file is still held while the test waits for its request, so the page keeps drawing
		// with the builds that it has; a bounded wait keeps a change that asks for no file failing
		// at the assertion below.
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			arrived,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, HELD_REQUEST_WAIT_MS);
			}),
		]);
		if (timer) clearTimeout(timer);
		expect(asked, 'the shader files that the change asks for').toBeGreaterThan(0);
	}
	letThrough();
	await sendOn(page);
	const switched = await drawn(page);
	endRoutes(page);
	expect(switched.tier).toBe(tier === 'compat' ? 'webgpu-compat' : tier);
	const [before, after] = switched.drawn as [Buffer, Buffer];
	if (shows !== undefined)
		expect(differentShare(after, before, CHANNEL), 'what the change shows').toBeGreaterThan(shows);

	await page.goto(address({ ...from, ...to }));
	const [still] = (await drawn(page)).drawn as [Buffer];
	expect(
		differentShare(after, still, CHANNEL),
		'the picture against a page that starts so',
	).toBeLessThanOrEqual(MAX_DIFFERENT);
}

/**
 * Changes the settings on `tier` to `to`, on a page whose browser stalled earlier starts while they
 * built other presets ahead. The calibration's frames for those presets then only count their
 * pipelines, and the change needs some of them. Each builds slowly, and no frame may miss one.
 */
export async function switchAfterStalls(
	page: Page,
	tier: 'webgpu' | 'compat' | 'webgl2',
	{ sketch, to }: Required<Pick<SettingSwitch, 'sketch' | 'to'>>,
): Promise<{ preset: string; change: number }> {
	const query = new URLSearchParams({ sketch, to: JSON.stringify(to) });
	await page.goto(`setting-switch.html?gpu=${tier}&threads=off&stall&${query}`);
	await reached(page, 'drawn');
	await sendOn(page);
	await reached(page, 'switched');
	await sendOn(page);
	const switched = await drawn(page);
	expect(switched.calibrated, 'the calibration ran').toBe(true);
	const [before, after] = switched.drawn as [Buffer, Buffer];
	return { preset: switched.preset, change: differentShare(after, before, STALL_CHANNEL) };
}
