// Starts the lighting cost sketch for each case of boxes and lamps in turn, and publishes what each
// case timed: the median of a check with no change, of a check after a change, and of a report.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';
import type { LightingCostData, LightingCostFigures } from './sketches/lighting-cost-sketch';

/** The cases: 1,000 and 10,000 boxes, each under 16 and 128 lamps, then under 16 casting lamps. */
const CASES: LightingCostData[] = [
	{ meshes: 1_000, lamps: 16 },
	{ meshes: 1_000, lamps: 128 },
	{ meshes: 10_000, lamps: 16 },
	{ meshes: 10_000, lamps: 128 },
	{ meshes: 1_000, lamps: 16, casting: true },
	{ meshes: 10_000, lamps: 16, casting: true },
];

run('lighting-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const cases: (LightingCostData & LightingCostFigures)[] = [];
	let tier = '';
	for (const data of CASES) {
		const { promise, resolve, reject } = Promise.withResolvers<LightingCostFigures>();
		const engine = await createEngine({
			canvas,
			sketch: new URL('./sketches/lighting-cost-sketch.ts', import.meta.url),
			sketchData: data,
			maxPixelRatio: 1,
			onSketchMessage: (name, value) => {
				if (name === 'timed') resolve(value as LightingCostFigures);
				if (name === 'failed') reject(new Error(String(value)));
			},
			onSketchError: reject,
		});
		tier = engine.capabilities.tier;
		cases.push({ ...data, ...(await promise) });
		await engine.destroy();
	}
	return { tier, cases };
});
