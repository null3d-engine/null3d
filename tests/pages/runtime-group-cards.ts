// Runs the sketch whose crown of leaf cards, made in code, plans its levels as group cards on the job
// workers (sketches/runtime-group-cards-sketch.ts). It measures the plan: the time from the call to
// the levels, the busiest frame of each engine thread and the page's longest task while it ran, and
// the GPU memory of textures before and after. Then it counts the pixels that the full crown and
// each level cover, from the side and from 30 degrees above, each over four headings.
// ?model= names a glTF binary file of plain accessors and ?crown= its mesh of leaf cards, which the
// page sends in place of the procedural crown. ?side= sets the square canvas's side in pixels.
import { createEngine, type Engine, type FrameMetrics } from '@null3d/engine';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
/** The headings round the crown, and the heights above it, in degrees, of the cover's views. */
const TURNS = [0, 90, 180, 270];
const RISES = [0, 30];
/** A pixel counts as covered when its color lies this far from the background's. */
const COVERED = 60;
/** The measurement's window while the plan runs, in seconds. */
const WINDOW = 0.5;

/** The arrays of mesh `name` of a glTF binary file, and its base color picture. */
async function modelCrown(url: string, name: string) {
	const bytes = await (await fetch(url)).arrayBuffer();
	const view = new DataView(bytes);
	const jsonLength = view.getUint32(12, true);
	const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jsonLength)));
	const binStart = 20 + jsonLength + 8;
	const bufferView = (index: number) => {
		const found = json.bufferViews[index];
		return { start: binStart + (found.byteOffset ?? 0), length: found.byteLength as number };
	};
	const accessor = (index: number) => {
		const found = json.accessors[index];
		const { start } = bufferView(found.bufferView);
		const at = start + (found.byteOffset ?? 0);
		const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[found.type as string] as number;
		const count = found.count * size;
		if (found.componentType === 5126) return new Float32Array(bytes.slice(at, at + count * 4));
		if (found.componentType === 5123) return Uint32Array.from(new Uint16Array(bytes, at, count));
		if (found.componentType === 5125) return new Uint32Array(bytes.slice(at, at + count * 4));
		throw new Error(`the page reads no accessor of component type ${found.componentType}`);
	};
	const mesh = json.meshes.find((m: { name: string }) => m.name === name);
	if (!mesh) throw new Error(`the file has no mesh ${name}`);
	const primitive = mesh.primitives[0];
	const material = json.materials[primitive.material];
	const image =
		json.images[json.textures[material.pbrMetallicRoughness.baseColorTexture.index].source];
	const { start, length } = bufferView(image.bufferView);
	const { attributes } = primitive;
	return {
		arrays: {
			positions: accessor(attributes.POSITION),
			normals: accessor(attributes.NORMAL),
			uvs: accessor(attributes.TEXCOORD_0),
			...(attributes.TEXCOORD_1 !== undefined && { uvs1: accessor(attributes.TEXCOORD_1) }),
			...(attributes.COLOR_0 !== undefined && { colors: accessor(attributes.COLOR_0) }),
			indices: accessor(primitive.indices),
		},
		picture: new Blob([bytes.slice(start, start + length)], { type: image.mimeType }),
		cutoff: material.alphaCutoff ?? 0.5,
	};
}

/** Posts `type` to the sketch and resolves once it answers that it is done. */
function ask(engine: Engine, type: string, data?: unknown): Promise<void> {
	return new Promise((resolve, reject) => {
		const off = engine.onSketchMessage((name, reply) => {
			if (name === 'failed') {
				off();
				reject(new Error((reply as { message: string }).message));
			} else if (name === `${type} done`) {
				off();
				resolve();
			}
		});
		engine.postToSketch(type, data);
	});
}

/** The pixels of the next frame whose color lies away from the background's. */
async function coveredPixels(engine: Engine): Promise<number> {
	// Two frames first, so the frame read holds the view that the sketch just set.
	for (let k = 0; k < 2; k++) await engine.captureFrame();
	const { pixels } = await engine.captureFrame();
	const [R, G, B] = [pixels[0] as number, pixels[1] as number, pixels[2] as number];
	let covered = 0;
	for (let at = 0; at < pixels.length; at += 4)
		if (
			Math.abs((pixels[at] as number) - R) +
				Math.abs((pixels[at + 1] as number) - G) +
				Math.abs((pixels[at + 2] as number) - B) >
			COVERED
		)
			covered++;
	return covered;
}

run('runtime-group-cards', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const side = params.get('side');
	if (side) {
		canvas.style.width = `${side}px`;
		canvas.style.height = `${side}px`;
	}
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/runtime-group-cards-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		preset: 'low',
		stats: false,
	});
	await engine.firstFrame;
	await engine.presetChecked;
	const model = params.get('model');
	const sent = model ? await modelCrown(model, params.get('crown') ?? 'leaves') : undefined;
	await ask(engine, 'crown', sent);
	progress('crown drawn');
	// The texture's upload and a few frames, before the memory that the plan adds.
	const before = await engine.measure(1);

	let levels: Record<string, unknown> | undefined;
	const arrived = new Promise<void>((resolve, reject) => {
		const off = engine.onSketchMessage((name, data) => {
			if (name === 'levels') {
				levels = data as Record<string, unknown>;
				off();
				resolve();
			} else if (name === 'failed') reject(new Error((data as { message: string }).message));
		});
	});
	const windows: FrameMetrics[] = [];
	const built = ask(engine, 'build');
	while (!levels) {
		windows.push(await engine.measure(WINDOW, { slowMs: 50 }));
		if (levels) break;
	}
	await arrived;
	await built;
	progress('levels arrived');
	const after = await engine.measure(1);
	const most = (pick: (stats: FrameMetrics) => number | undefined) =>
		Math.max(0, ...windows.map((stats) => pick(stats) ?? 0));
	const threads = [...new Set(windows.flatMap((stats) => Object.keys(stats.threads)))];
	const plan = {
		intervalMs: most((stats) => stats.intervalMs.max),
		busiestMs: Object.fromEntries(
			threads.map((name) => [name, most((stats) => stats.threads[name]?.busyMs.max)]),
		),
		// Each engine thread's phases that took a millisecond or more of a frame.
		phasesMs: Object.fromEntries(
			threads.map((name) => {
				const phases = new Set(
					windows.flatMap((stats) => Object.keys(stats.threads[name]?.phases ?? {})),
				);
				const longest = [...phases].map((phase) => [
					phase,
					most(
						(stats) =>
							(stats.threads[name]?.phases as Record<string, { max: number }> | undefined)?.[phase]
								?.max,
					),
				]);
				return [name, Object.fromEntries(longest.filter(([, ms]) => (ms as number) >= 1))];
			}),
		),
		longestTaskMs: most((stats) => stats.mainThread?.longestTaskMs),
		slowFrames: windows.reduce((sum, stats) => sum + (stats.slow?.length ?? 0), 0),
	};
	const textureBytes = {
		before: before.textures?.gpuBytes ?? null,
		after: after.textures?.gpuBytes ?? null,
	};

	const count = (levels as { count: number }).count;
	const cover: Record<string, number[]> = {};
	for (const rise of RISES) {
		const full: number[] = [];
		for (let level = 0; level <= count; level++) {
			let sum = 0;
			for (const turn of TURNS) {
				await ask(engine, 'show', { level, turn, rise });
				sum += await coveredPixels(engine);
			}
			full.push(sum / TURNS.length);
		}
		const whole = full[0] as number;
		cover[`rise ${rise}`] = full
			.slice(1)
			.map((pixels) => Math.round((pixels / whole) * 1000) / 1000);
	}
	const tier = engine.capabilities.tier;
	await engine.destroy();
	return { tier, levels, plan, textureBytes, cover };
});
