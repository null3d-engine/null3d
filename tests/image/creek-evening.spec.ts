// Creek's evening sky: the thin layer that its dome lays over the sky at sunset, on the three GPU
// paths. The sky's own light must show through it, since the clouds, the stars and the moon stand
// there, and the low sun's rose and gold must lie on the sun's side alone.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = '/tests/pages/sketches/creek-evening-sketch.ts';
const [WIDTH, HEIGHT] = [640, 360];
/** Half the picture's height, and the panels' distance, as the sketch sets them. */
const HALF = Math.tan((35 * Math.PI) / 180);
const AWAY = 2400;
/** Places on the panels' plane, in meters across: on each black panel, and on the sky beside it. */
const SUN_SIDE = { panel: -2600, sky: -1700 };
const FAR_SIDE = { panel: 2600, sky: 1700 };
/** The heights that the checks read, in meters on the same plane: near the horizon, and high up. */
const LOW = 250;
const HIGH = 1300;

for (const tier of ['webgpu', 'compat', 'webgl2'] as const)
	test(`${tier}: at sunset the sky shows through the violet, and the glow lies by the sun`, async ({
		page,
	}) => {
		test.setTimeout(240_000);
		const draw = async (query: string) => {
			const sketch = encodeURIComponent(SKETCH + query).replaceAll('%2F', '/');
			await page.goto(
				`/tests/pages/image.html?gpu=${tier}&hold=0.25&preset=high&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
			);
			const frame = await pageResult<{ error?: string; width: number; pixels: string }>(
				page,
				90_000,
			);
			expect(frame.error).toBeUndefined();
			const pixels = Buffer.from(frame.pixels, 'base64');
			const scale = frame.width / WIDTH;
			/** The mean linear color round a place on the panels' plane. */
			return (x: number, y: number): [number, number, number] => {
				const middle = [
					WIDTH / 2 + ((x / AWAY / HALF) * HEIGHT) / 2,
					HEIGHT / 2 - ((y / AWAY / HALF) * HEIGHT) / 2,
				].map((v) => Math.round(v * scale)) as [number, number];
				const sum: [number, number, number] = [0, 0, 0];
				for (let j = -4; j <= 4; j++)
					for (let i = -4; i <= 4; i++)
						for (let c = 0; c < 3; c++) {
							const at = 4 * ((middle[1] + j) * frame.width + middle[0] + i) + c;
							const code = (pixels[at] ?? 0) / 255;
							const linear = code <= 0.04045 ? code / 12.92 : ((code + 0.055) / 1.055) ** 2.4;
							sum[c] = (sum[c] as number) + linear / 81;
						}
				return sum;
			};
		};
		const bare = await draw('?clouds=off');
		const evening = await draw('');
		for (const side of [SUN_SIDE, FAR_SIDE]) {
			const whole = bare(side.sky, HIGH)[1] - bare(side.panel, HIGH)[1];
			expect(whole, 'the bare sky beside its panel').toBeGreaterThan(0.03);
			const through = evening(side.sky, HIGH)[1] - evening(side.panel, HIGH)[1];
			expect(through / whole, "the share of the sky's light that shows").toBeGreaterThan(0.35);
			expect(through / whole, "the share of the sky's light that shows").toBeLessThan(0.75);
		}
		const [red, , blue] = evening(SUN_SIDE.panel, LOW);
		const [farRed, farGreen, farBlue] = evening(FAR_SIDE.panel, LOW);
		console.log(
			`EVENING ${tier} sun side ${red} ${blue} far side ${farRed} ${farGreen} ${farBlue}`,
		);
		expect(red, "the glow's red on the sun's side").toBeGreaterThan(farRed * 1.5);
		expect(red / blue, 'warmer than the far side').toBeGreaterThan((farRed / farBlue) * 1.4);
		expect(farBlue, 'violet on the far side').toBeGreaterThan(farRed * 1.2);
		expect(farRed, 'violet on the far side').toBeGreaterThan(farGreen);
	});
