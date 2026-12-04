// Starts a venue whose setup replaced every material of a large model, several times over, then
// reads the material table's places from engine.measure() after the start and after each later
// round of replacement. The address can set the model's parts (`parts`), leave out its tangents
// (`tangents=0`) and set the setup's rounds (`setup-rounds`), which 0 makes a count at load.
import { createEngine, type MaterialTableStats } from '@null3d/engine';
import { run } from './lib/result';
import type { VenueData } from './sketches/material-venue-sketch';

/** Seconds that each measurement runs: a few frames, so the newest frame has seen the round. */
const MEASURE_SECONDS = 0.25;
/** Rounds of replacement after the start, each measured on its own. */
const LATER_ROUNDS = 5;

interface Report {
	parts: number;
	made: number;
}

run('material-venue', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const replies = new Map<string, (data: unknown) => void>();
	const query = new URLSearchParams(location.search);
	const number = (name: string) => (query.has(name) ? Number(query.get(name)) : undefined);
	const sketchData: VenueData = {
		parts: number('parts'),
		tangents: query.get('tangents') !== '0',
		setupRounds: number('setup-rounds'),
	};
	const engine = await createEngine({
		sketchData,
		canvas,
		sketch: new URL('./sketches/material-venue-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onSketchMessage: (name, data) => replies.get(name)?.(data),
	});
	const ask = (name: string, reply: string) =>
		new Promise<Report>((resolve) => {
			replies.set(reply, resolve as (data: unknown) => void);
			engine.postToSketch(name);
		});
	const places = async (): Promise<MaterialTableStats> =>
		(await engine.measure(MEASURE_SECONDS)).materials;

	await engine.firstFrame;
	const started = { ...(await ask('report', 'reported')), places: await places() };
	const rounds: (Report & { places: MaterialTableStats })[] = [];
	for (let k = 0; k < LATER_ROUNDS; k++)
		rounds.push({ ...(await ask('replace', 'replaced')), places: await places() });
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, started, rounds };
});
