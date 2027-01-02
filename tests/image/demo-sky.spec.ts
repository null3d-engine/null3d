// The demos whose view opens on the sky draw that sky live, not black. Each demo starts as the
// examples page starts it, with the engine's frames that only load while the first view's textures
// upload. Such a frame runs no draw, so work that the sky records once, such as the physical sky's
// tables and its light map, must wait for a frame that draws: done on a frame that only loads, it
// leaves the sky black for good. Hold mode never takes such frames, so the held frames of the image
// tests cannot see that fault.
//
// The page names the preset, as a returning visitor's stored calibration does. The check of a
// first visit measures the first frames of play, and the engine takes no frame that only loads
// while it measures, so a test without a preset would never meet the fault. Medium is the lowest
// preset that draws the physical sky in every scene here, while Island draws it on every preset.
//
// CI's software GPU draws a showcase's physical sky a frame at a time over minutes, so there the
// test opens only the scenes that it draws in time, at a smaller size and with lower presets. The
// scenes that need a real GPU are checked on a computer with one.
import { expect, test } from '@playwright/test';
import { writePng } from '../../packages/cli/src/png.js';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

/** What the page publishes: the captured frame as RGBA rows, top row first, and how it drew. */
interface SkyFrame {
	error?: string;
	tier: string;
	preset: string;
	width: number;
	height: number;
	pixels: string;
}

/** The colour of the band of the frame's top rows. */
interface Band {
	/** The mean of each channel, from 0 to 255. */
	r: number;
	g: number;
	b: number;
	/** The share of the band's pixels whose brightest channel is below the black limit. */
	black: number;
}

/** How a demo's sky must read in the band. */
interface SkyCheck {
	/** The demo's name in examples/demos.ts. */
	demo: string;
	/** The mood that the sketch starts in, for a showcase scene. */
	mood?: string;
	/**
	 * The least mean brightness of the band, from 0 to 255: under half of what the sky reads on a
	 * real GPU, and well above the black sky of the fault, which reads below 5.
	 */
	least: number;
	/**
	 * True for a scene that CI's software GPU draws in time. A showcase's physical sky draws a few
	 * frames in minutes there, past the test's limit, so its check runs on a real GPU alone.
	 */
	software?: boolean;
	/** The preset to open, where a fault shows at one preset alone. The default is `PRESET`. */
	preset?: 'low' | 'medium' | 'high';
	/**
	 * The most of the band that may read as black, where the sky's own picture leaves more of it
	 * dark. The default is `MOST_BLACK`, which a black sky fills.
	 */
	mostBlack?: number;
}

/** The preset that every demo starts at. */
const PRESET = 'medium';
/** The share of the frame's height that the band covers, from the top. */
const BAND = 0.12;
/** A pixel whose brightest channel is below this reads as black. */
const BLACK = 4;
/** The most of the band that may read as black. A black sky fills it. */
const MOST_BLACK = 0.5;

/**
 * The demos, each with the floor of its band. The physical sky of Island, Atmosphere and both
 * Skyway moods went black with the fault. The other demos draw the analytic sky, which has no
 * work that it records once, and they guard their opening view against a black sky of any cause.
 * The night floor is low, but the fault leaves that band at a third of it.
 */
const SKIES: readonly SkyCheck[] = [
	{ demo: 'island', least: 60 },
	{ demo: 'skyway', mood: 'Midday', least: 60 },
	{ demo: 'skyway', mood: 'Night', least: 12 },
	{ demo: 'atmosphere', least: 15 },
	// The aurora's green curtain lifts the night sky above black on every GPU path. Low turns the
	// physical sky off and draws the analytic stand-in, whose gain must not dim the layer over it.
	{ demo: 'aurora', least: 5, preset: 'low', mostBlack: 0.7 },
	{ demo: 'time-of-day', least: 40, software: true },
	{ demo: 'ocean', least: 30, software: true },
	{ demo: 'water', least: 50, software: true },
	{ demo: 'terrain', least: 25, software: true },
];

/** The demos whose scenery a software GPU draws in time at Low alone. */
const SOFTWARE_LOW = new Set(['terrain', 'time-of-day', 'water']);
/** The demos that this browser opens: a software GPU opens the scenes that it draws in time. */
const OPENED = SOFTWARE_GPU ? SKIES.filter((sky) => sky.software) : SKIES;
/** How long one page may take. */
const PAGE_WAIT_MS = 280_000;

/** The mean colour of the top rows of the frame, and the share of them that reads as black. */
function topBand({ width, height }: SkyFrame, pixels: Uint8Array): Band {
	const rows = Math.max(1, Math.round(height * BAND));
	let r = 0;
	let g = 0;
	let b = 0;
	let black = 0;
	for (let at = 0; at < rows * width * 4; at += 4) {
		const red = pixels[at] ?? 0;
		const green = pixels[at + 1] ?? 0;
		const blue = pixels[at + 2] ?? 0;
		r += red;
		g += green;
		b += blue;
		if (Math.max(red, green, blue) < BLACK) black++;
	}
	const count = rows * width;
	return { r: r / count, g: g / count, b: b / count, black: black / count };
}

// Each test starts a scene of its own, so they run side by side. The group's timeout covers the
// browser context's setup as well as the body: a software GPU builds every pipeline of a showcase
// scene before its first frame, which takes minutes on a busy runner.
test.describe.configure({ mode: 'parallel' });

for (const gpu of ['webgpu', 'webgl2'] as const)
	for (const sky of OPENED) {
		const named = sky.mood ? `${sky.demo} at ${sky.mood}` : sky.demo;
		test(`the ${named} demo draws its sky live, on ${gpu}`, async ({ page }, testInfo) => {
			test.setTimeout(PAGE_WAIT_MS);
			// The page waits for the first frame and a few more, not for the scene to settle: the
			// fault shows from the first frame that draws, and a showcase's later loads would take
			// minutes more. On the software GPU one drawn frame shows it at a smaller size and a
			// lower preset for the scenes that need one: water and terrain lost their WebGL2
			// context at Medium (run 53030001239), and at Low they still draw the analytic sky
			// that this check reads (D-587).
			const mood = sky.mood ? `&mood=${sky.mood}` : '';
			const preset = sky.preset ?? (SOFTWARE_GPU && SOFTWARE_LOW.has(sky.demo) ? 'low' : PRESET);
			const fewer = SOFTWARE_GPU ? '&size=320x180&frames=1' : '';
			await page.goto(`demo-sky.html?demo=${sky.demo}${mood}&gpu=${gpu}&preset=${preset}${fewer}`);
			const frame = await pageResult<SkyFrame>(page, PAGE_WAIT_MS);
			expect(frame.error).toBeUndefined();
			const pixels = new Uint8Array(Buffer.from(frame.pixels, 'base64'));
			// The frame stays beside the test's output, so a failure shows what the band read.
			const picture = testInfo.outputPath('frame.png');
			writePng(picture, { width: frame.width, height: frame.height, data: pixels });
			await testInfo.attach('frame', { path: picture, contentType: 'image/png' });
			const band = topBand(frame, pixels);
			const brightness = (band.r + band.g + band.b) / 3;
			const reading = `${named} on ${frame.tier} at ${frame.preset}: band ${band.r.toFixed(1)}, ${band.g.toFixed(1)}, ${band.b.toFixed(1)}, ${(band.black * 100).toFixed(0)}% black`;
			console.log(reading);
			expect(band.black, reading).toBeLessThanOrEqual(sky.mostBlack ?? MOST_BLACK);
			expect(brightness, reading).toBeGreaterThanOrEqual(sky.least);
			// Every sky here is blue above, even at night and at dusk.
			expect(band.b, reading).toBeGreaterThan(band.r);
		});
	}
