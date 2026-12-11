import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { encodePng } from '../../packages/cli/src/png.js';
import { pageResult } from '../lib/page-result.ts';

const OUT = process.env.LOOK_OUT ?? '/tmp/look';
const SHOTS = (process.env.LOOK_SHOTS ?? '').split(';').filter(Boolean);

for (const shot of SHOTS) {
	const [name, path] = shot.split('|');
	test(`look ${name}`, async ({ page }) => {
		test.setTimeout(600_000);
		await page.goto(path ?? '');
		const r = await pageResult<{ error?: string; width: number; height: number; pixels: string }>(
			page,
			590_000,
		);
		expect(r.error).toBeUndefined();
		mkdirSync(OUT, { recursive: true });
		writeFileSync(
			join(OUT, `${name}.png`),
			encodePng({
				width: r.width,
				height: r.height,
				data: new Uint8Array(Buffer.from(r.pixels, 'base64')),
			}),
		);
	});
}
