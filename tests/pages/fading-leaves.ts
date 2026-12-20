// Draws a few leaves with the demos' plant material, so that the engine asks the driver for the
// shader that cuts them out and fades them between two levels of detail, and says whether the driver
// accepted it. Adreno 619 and 642L drivers refused a form of this shader (.dev/driver-bugs.md). The
// page listens to the device itself, so it draws on the page's own thread and gives the driver's
// words for each build.
import { createEngine } from '@null3d/engine';
import {
	type FadingLeavesResult,
	fadingLeavesNote,
	type LeavesBuild,
	shaderParts,
} from '../lib/fading-leaves';
import { progress, run } from './lib/result';

const sketch = new URL('./sketches/fading-leaves-sketch.ts', import.meta.url);

/** The longest wait for the scene to settle. */
const SETTLE_LIMIT_MS = 90_000;
/** Calls that the refused shader makes: the fade between two levels, and the sun's shadows. */
const REFUSED_CALLS = ['lod_kept(', 'sun_shadow('];

/** A build of the leaves' shader, its text, and the driver's answer once it has come. */
interface Asked {
	label: string;
	wgsl: string;
	answer: Promise<string | undefined>;
}

/** Notes each build of the leaves' shader that the engine asks any device for. */
function listen(): Asked[] {
	const asked: Asked[] = [];
	const texts = new WeakMap<GPUShaderModule, string>();
	const device = GPUDevice.prototype;
	const { createShaderModule, createRenderPipelineAsync } = device;
	device.createShaderModule = function (descriptor) {
		const module = createShaderModule.call(this, descriptor);
		texts.set(module, descriptor.code);
		return module;
	};
	device.createRenderPipelineAsync = function (descriptor) {
		const made = createRenderPipelineAsync.call(this, descriptor);
		const wgsl = (descriptor.fragment && texts.get(descriptor.fragment.module)) ?? '';
		if (
			descriptor.label?.startsWith('custom material') &&
			REFUSED_CALLS.every((call) => wgsl.includes(call))
		)
			asked.push({
				label: descriptor.label,
				wgsl,
				answer: made.then(
					() => undefined,
					(error: Error) => error.message,
				),
			});
		return made;
	};
	return asked;
}

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

run('fading-leaves', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const asked = listen();
	const engine = await createEngine({ canvas, sketch });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.message));
	if (engine.mode.renderThread !== 'main')
		throw new Error('open the page with render=main: it hears the driver only on its own thread');
	await engine.firstFrame;
	progress('first frame');
	await Promise.race([
		engine.settled.catch(() => undefined),
		new Promise((resolve) => setTimeout(resolve, SETTLE_LIMIT_MS)),
	]);
	const builds: LeavesBuild[] = [];
	for (const { label, wgsl, answer } of asked) {
		const refused = await answer;
		builds.push({ label, ...shaderParts(wgsl), sha256: await sha256(wgsl), refused });
	}
	const { tier } = engine.capabilities;
	await engine.destroy();
	const result: FadingLeavesResult = {
		tier,
		answer:
			builds.length === 0
				? 'not built'
				: builds.some(({ refused }) => refused !== undefined)
					? 'refused'
					: 'accepted',
		builds,
		failures,
	};
	progress(fadingLeavesNote(result));
	return { ...result };
});
