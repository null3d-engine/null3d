// Measures what fog in the sky's colour costs on this device: the same sky and fog with the air's
// aerial perspective on (the fog takes the sky's colour) and off (the fog keeps one colour), in
// alternating rounds. Only the air's aerial perspective changes, so the difference is the ring's
// colouring of the fog. ?rounds=, ?seconds= and ?warm-up= set the measurement.
import { createEngine } from '@null3d/engine';
import { featureCost } from './lib/feature-cost';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
const rounds = params.get('rounds');
if (rounds !== null && !(Number.isSafeInteger(Number(rounds)) && Number(rounds) >= 1))
	throw new Error(`the page takes no round count ${rounds}`);
const seconds = params.get('seconds');
if (seconds !== null && !(Number(seconds) > 0))
	throw new Error(`the page takes no seconds ${seconds}`);
const warmUp = params.get('warm-up');
if (warmUp !== null && !(Number(warmUp) > 0))
	throw new Error(`the page takes no warm-up ${warmUp}`);

run('fog-sky-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/fog-sky-cost-sketch.ts', import.meta.url);
	const engine = await createEngine({ canvas, sketch });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const { off, on } = await featureCost(
		engine,
		async (colored) => {
			engine.postToSketch(colored ? 'sky' : 'sky-off', null);
		},
		undefined,
		{
			alternate: true,
			...(rounds === null ? {} : { rounds: Number(rounds) }),
			...(seconds === null ? {} : { seconds: Number(seconds) }),
			...(warmUp === null ? {} : { warmUpSeconds: Number(warmUp) }),
		},
	);
	const buffer: [number, number] = [canvas.width, canvas.height];
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		hdr: engine.capabilities.hdr,
		buffer,
		window: [innerWidth, innerHeight],
		devicePixelRatio,
		off,
		on,
		failures,
	};
});
