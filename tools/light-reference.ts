// Compares the engine's light in Creek or Island with light traced through every bounce:
// `bun tools/light-reference.ts <scene> [spot...]`, with the dev server running. It prints, for each
// white card of each spot, what the engine draws and what the tracer finds, by source and by the
// number of surfaces that the light met. --out <folder> also saves the figures as JSON. .dev/aaa-light.md says how to
// read them.
//   --mood <name>     the hour, as the scene's ?mood= takes it. The default is Morning.
//   --paths <n>       the paths of each card. The default is 65536.
//   --picture <n>     also draws the view beside a traced one, with n paths for each of its pixels.
//                     It needs --out.
//   --scale <n>       the engine's pixels along one side of a traced pixel. The default is 4.
//   --size <w>x<h>    the canvas in pixels. The default is 480x360.
//   --gpu, --preset   the engine's own switches. The defaults are webgpu and high.
//   --software        draws on SwiftShader, for a machine with no GPU.
//   --server <url>    the dev server. The default is http://localhost:5173.
//   --list            prints the scenes, their spots and their cards.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { encodePng } from '../packages/cli/src/png.js';
import { launchRepoBrowser } from '../tests/lib/chrome-for-testing';
import { LIGHT_SCENES, lightPage } from '../tests/lib/light-reference-scenes';
import { reportLines, toPixels } from '../tests/lib/light-report';
import type { CardLight, LightResult } from '../tests/pages/lib/light-request';

/** How long a page may work without a new step, in milliseconds. */
const STALL_MS = 900_000;

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		mood: { type: 'string', default: 'Morning' },
		paths: { type: 'string', default: '65536' },
		picture: { type: 'string' },
		scale: { type: 'string', default: '4' },
		size: { type: 'string', default: '480x360' },
		gpu: { type: 'string', default: 'webgpu' },
		preset: { type: 'string', default: 'high' },
		software: { type: 'boolean', default: false },
		server: { type: 'string', default: 'http://localhost:5173' },
		out: { type: 'string' },
		list: { type: 'boolean', default: false },
	},
});

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

if (options.list) {
	for (const [scene, { spots }] of Object.entries(LIGHT_SCENES))
		for (const [spot, { cards }] of Object.entries(spots))
			console.log(`${scene} ${spot}: ${Object.keys(cards).join(', ')}`);
	process.exit(0);
}
const [scene = '', ...asked] = positionals;
const plan = LIGHT_SCENES[scene];
if (!plan)
	fail(`Usage: bun tools/light-reference.ts <${Object.keys(LIGHT_SCENES).join('|')}> [spot...]`);
const names = asked.length > 0 ? asked : Object.keys(plan.spots);
for (const name of names)
	if (!plan.spots[name])
		fail(`${scene} has no spot ${name}. Its spots: ${Object.keys(plan.spots).join(', ')}.`);
const whole = (text: string, name: string): number => {
	const value = Number(text);
	return Number.isSafeInteger(value) && value > 0
		? value
		: fail(`--${name} takes a whole number above 0, not ${text}.`);
};
const paths = whole(options.paths, 'paths');
const picture = options.picture && {
	scale: whole(options.scale, 'scale'),
	paths: whole(options.picture, 'picture'),
};
if (picture && !options.out) fail('--picture needs --out, the folder that keeps the pictures.');
if (options.out) mkdirSync(options.out, { recursive: true });

const browser = await launchRepoBrowser(
	options.software ? 'chromium-swiftshader' : 'chrome-real-gpu',
);
let failed = false;
try {
	for (const name of names) {
		const page = await browser.newPage();
		const path = lightPage(plan, plan.spots[name] as (typeof plan.spots)[string], {
			paths,
			...(picture && { picture }),
			size: options.size,
			sketch: { mood: options.mood },
			page: { gpu: options.gpu, preset: options.preset },
		});
		await page.goto(`${options.server}/tests/pages/${path}`);
		const result = await answer(page);
		if (!result.ok) {
			failed = true;
			console.error(`${scene} ${name}: ${result.error}`);
			await page.close();
			continue;
		}
		const { picture: drawn, ...figures } = result;
		if (figures.lostDraws) {
			failed = true;
			console.error(
				`The engine left something out, so the figures are wrong: ${figures.lostDraws[0]}`,
			);
		}
		console.log(
			`\n${scene} ${name}, ${options.mood}, ${result.tier} at ${result.preset}, edges by ${result.antialias}`,
		);
		for (const line of reportLines(figures as unknown as LightResult)) console.log(line);
		// A figure from a draw that left something out is wrong, so it is not saved.
		if (options.out && figures.lostDraws) {
			console.error(`nothing saved to ${options.out}: the figures are wrong`);
		} else if (options.out) {
			const file = join(options.out, `${scene}-${name}-${options.mood}`);
			writeFileSync(`${file}.json`, `${JSON.stringify(figures, null, '\t')}\n`);
			if (drawn) {
				const light = (text: string) => new Float32Array(Buffer.from(text, 'base64').buffer);
				const [engine, reference] = [light(drawn.engine), light(drawn.reference)];
				const { width, height } = drawn;
				for (const [kind, rgb] of [
					['engine', engine],
					['reference', reference],
				] as const)
					writeFileSync(
						`${file}-${kind}.png`,
						// Both pictures take the exposure of the traced one, so they compare by eye.
						encodePng({ width, height, data: toPixels(rgb, reference) }),
					);
			}
			console.log(`saved ${file}.json${drawn ? ' and its two pictures' : ''}`);
		}
		await page.close();
	}
} finally {
	await browser.close();
}
process.exit(failed ? 1 : 0);

type Answer =
	| { ok: false; error: string }
	| ({
			ok: true;
			tier: string;
			preset: string;
			antialias: string;
			cards: CardLight[];
			lostDraws?: string[];
	  } & {
			picture?: { width: number; height: number; engine: string; reference: string };
	  });

/** Waits for the page's result while it notes new steps, and prints each step. */
async function answer(page: Awaited<ReturnType<typeof browser.newPage>>): Promise<Answer> {
	let seen = 0;
	let since = Date.now();
	for (;;) {
		const state = await page.evaluate(() => {
			const w = globalThis as { __null3dResult?: unknown; __null3dProgress?: string[] };
			return { result: w.__null3dResult, steps: w.__null3dProgress ?? [] };
		});
		for (const step of state.steps.slice(seen))
			if (/ the (engine|tracer|scene) /.test(step)) console.error(step);
		if (state.steps.length > seen) since = Date.now();
		seen = state.steps.length;
		if (state.result) return state.result as Answer;
		if (Date.now() - since > STALL_MS)
			return {
				ok: false,
				error: `no step for ${STALL_MS / 60_000} minutes: ${state.steps.at(-1)}`,
			};
		await new Promise((done) => setTimeout(done, 500));
	}
}
