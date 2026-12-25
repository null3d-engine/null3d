// The diffuse model of rough surfaces, checked on the reference copy that the shader library's page
// compares the shader with: it must send out as much light in all as a Lambert surface, and look
// flat under a light behind the camera.
import { expect, test } from 'bun:test';
import { roughDiffuse } from '../pages/lib/shader-library-cases';

/** The factor over Lambert, with the light and the view at angles from the normal and a turn apart. */
function factor(roughness: number, light: number, view: number, turn: number): number {
	const [nDotL, nDotV] = [Math.cos(light), Math.cos(view)];
	const lDotV = nDotL * nDotV + Math.sin(light) * Math.sin(view) * Math.cos(turn);
	return roughDiffuse(roughness, nDotL, nDotV, lDotV);
}

test('a rough surface sends out as much light in all as a Lambert surface', () => {
	const steps = 96;
	for (const roughness of [0.3, 0.6, 0.8, 0.9, 1])
		for (const view of [0, 0.4, 0.8, 1.2, 1.5]) {
			// Light directions weighted by their cosine, which a uniform disk under the hemisphere gives.
			let sum = 0;
			for (let a = 0; a < steps; a++)
				for (let b = 0; b < steps; b++) {
					const light = Math.asin(Math.sqrt((a + 0.5) / steps));
					sum += factor(roughness, light, view, ((b + 0.5) / steps) * 2 * Math.PI);
				}
			expect(Math.abs(sum / steps ** 2 - 1)).toBeLessThan(0.01);
		}
});

test('a rough surface is brighter with the light behind the camera, and darker against it', () => {
	const [slant, dry, smooth] = [Math.PI / 3, 0.9, 0.2];
	expect(factor(dry, slant, slant, 0)).toBeGreaterThan(1.4);
	expect(factor(dry, slant, slant, Math.PI)).toBeLessThan(0.75);
	expect(Math.abs(factor(smooth, slant, slant, 0) - 1)).toBeLessThan(0.05);
});
