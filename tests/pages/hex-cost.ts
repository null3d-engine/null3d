// Measures what hex tiling costs on this device: the wall of tests/pages/sketches/hex-cost-sketch.ts,
// timed with hex tiling off and on in alternating rounds. The same material and maps draw on both
// sides, so only the three reads per map and the lattice work differ. ?maps=four (the default) or
// anisotropy picks the wall's maps. ?scale= draws at that render scale with the frame-budget
// governor off unless ?governor is given. ?rounds=, ?seconds= and ?warm-up= set the measurement.
import { createEngine } from '@null3d/engine';
import { featureCost } from './lib/feature-cost';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);
const scale = Number(params.get('scale') ?? '1');
const fixed = !params.has('governor');
const maps = params.get('maps') ?? 'four';
if (maps !== 'four' && maps !== 'anisotropy') throw new Error(`the page takes no maps ${maps}`);
const rounds = params.get('rounds');
if (rounds !== null && !(Number.isSafeInteger(Number(rounds)) && Number(rounds) >= 1))
	throw new Error(`the page takes no round count ${rounds}`);
const seconds = params.get('seconds');
if (seconds !== null && !(Number(seconds) > 0))
	throw new Error(`the page takes no seconds ${seconds}`);
const warmUp = params.get('warm-up');
if (warmUp !== null && !(Number(warmUp) > 0))
	throw new Error(`the page takes no warm-up ${warmUp}`);

run('hex-cost', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const sketch = new URL('./sketches/hex-cost-sketch.ts', import.meta.url);
	// The fixed flag comes last, so a decimal scale never ends the address as a JavaScript extension.
	sketch.search = `?maps=${maps}&scale=${scale}&fixed=${fixed ? 1 : 0}`;
	const engine = await createEngine({ canvas, sketch });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const { off, on } = await featureCost(
		engine,
		async (drawn) => {
			engine.postToSketch(drawn ? 'hex' : 'hex-off', null);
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
		scale,
		maps,
		buffer,
		window: [innerWidth, innerHeight],
		devicePixelRatio,
		off,
		on,
		failures,
	};
});
