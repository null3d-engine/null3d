// The light-map debug views and switches: the page draws one light-mapped quad that fills the
// canvas (sketches/lightmap-debug-sketch.ts) and reads each frame back through the engine. In the
// zero view it gives the pixels that show magenta inside and outside the light map's block of zero
// texels, and the colors of a material without a light map and of a mesh that fell back from the
// second set. It gives the colors that the plain view and the direction view show over the light
// map's patches, and how far each switch moves the lit frame, and how far the frame moves back.
// It gives the same views of the sketch's other light-mapped materials: half floats, textures of
// the sketch's own, parallax, the second set over a quad that has one, and RGBM bytes.
// With ?start, the page instead starts with `createEngine`'s `debug` option, under the address's
// own switches, and gives the frames that the start draws and that the same switches draw later.
import { createEngine } from '@null3d/engine';
import { changedShare, type Frame } from './lib/frame-difference';
import { LIGHT_MAP, OTHER_MATERIALS, type TexelBox } from './lib/lightmap-debug-layout';
import { run } from './lib/result';

/** The canvas's pixels per radiance texel along each side. */
const TEXEL_PIXELS = 20;

/** A box of radiance texels as pixels, shrunk by `inset` pixels at each side. */
const pixelsOf = (box: TexelBox, scale: number, inset = 0) => ({
	x0: box.x * scale + inset,
	y0: box.y * scale + inset,
	x1: (box.x + box.w) * scale - inset,
	y1: (box.y + box.h) * scale - inset,
});

/** The color of the pixel at `x`, `y` from the top left. */
function pixel(frame: Frame, x: number, y: number): [number, number, number] {
	const at = (y * frame.width + x) * 4;
	return [
		frame.pixels[at] as number,
		frame.pixels[at + 1] as number,
		frame.pixels[at + 2] as number,
	];
}

/** The least and the most of each channel over the pixels of `box`, whose ends are exclusive. */
function channelRange(frame: Frame, box: ReturnType<typeof pixelsOf>) {
	const least = [255, 255, 255];
	const most = [0, 0, 0];
	for (let y = box.y0; y < box.y1; y++)
		for (let x = box.x0; x < box.x1; x++) {
			const color = pixel(frame, x, y);
			for (let c = 0; c < 3; c++) {
				least[c] = Math.min(least[c] as number, color[c] as number);
				most[c] = Math.max(most[c] as number, color[c] as number);
			}
		}
	return { least, most };
}

/** True for a magenta pixel within the output's one step of dither. */
const isMagenta = ([r, g, b]: [number, number, number]) => r >= 254 && g <= 1 && b >= 254;

/** True for a near-black mark: red within the output's one step of dither. */
const isNearBlack = ([r, g, b]: [number, number, number]) => r >= 254 && g <= 1 && b <= 1;

/**
 * The zero view's marks: the magenta pixels inside and outside the zero block, the near-black
 * pixels inside and outside the block's ring, and the most that any other pixel's channels differ
 * from each other, since the view shows the other texels as a gray.
 */
function zeroMarks(frame: Frame) {
	const block = pixelsOf(LIGHT_MAP.zero, TEXEL_PIXELS);
	const ring = pixelsOf(LIGHT_MAP.ring, TEXEL_PIXELS);
	let inside = 0;
	let outside = 0;
	let nearBlackInside = 0;
	let nearBlackOutside = 0;
	let grayOff = 0;
	for (let y = 0; y < frame.height; y++)
		for (let x = 0; x < frame.width; x++) {
			const color = pixel(frame, x, y);
			const inBlock = x >= block.x0 && x < block.x1 && y >= block.y0 && y < block.y1;
			const inRing = x >= ring.x0 && x < ring.x1 && y >= ring.y0 && y < ring.y1;
			if (isMagenta(color)) {
				if (inBlock) inside++;
				else outside++;
			} else if (isNearBlack(color)) {
				if (inRing && !inBlock) nearBlackInside++;
				else nearBlackOutside++;
			} else grayOff = Math.max(grayOff, Math.max(...color) - Math.min(...color));
		}
	return {
		inside,
		outside,
		block: (block.x1 - block.x0) * (block.y1 - block.y0),
		nearBlackInside,
		nearBlackOutside,
		ring: (ring.x1 - ring.x0) * (ring.y1 - ring.y0) - (block.x1 - block.x0) * (block.y1 - block.y0),
		grayOff,
	};
}

run('lightmap-debug', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const start = new URLSearchParams(location.search).has('start');
	let ready = false;
	let settled = 0;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-debug-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		antialias: 'none',
		// The start run's address turns the directions off, which wins over this option's value.
		...(start && { debug: { view: 'lightmap-zero', lightMapDirections: true } }),
		onSketchMessage(name) {
			if (name === 'ready') ready = true;
			if (name === 'settled') settled++;
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	await engine.texturesResident;

	const waitFor = async (test: () => boolean, limitMs: number, what: string) => {
		const until = performance.now() + limitMs;
		while (!test()) {
			if (performance.now() > until) throw new Error(`${what} did not happen in ${limitMs} ms`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	await waitFor(() => ready, 60_000, 'the sketch’s ready message');

	// A frame that three frames in a row repeat within rounding, so a view whose pipelines are
	// still building cannot pass for its own frame. A frame that never settles fails the run.
	const steady = async (): Promise<Frame> => {
		const limitMs = 20_000;
		const until = performance.now() + limitMs;
		let before = await engine.captureFrame();
		for (let repeats = 0; repeats < 3; ) {
			if (performance.now() > until) throw new Error(`the frame did not settle in ${limitMs} ms`);
			const next = await engine.captureFrame();
			const same =
				next.width === before.width &&
				next.height === before.height &&
				changedShare(next, before) < 0.001;
			repeats = same ? repeats + 1 : 0;
			before = next;
		}
		return before;
	};
	// Sends each message to the sketch, waits until it has answered each, and reads the frame.
	const after = async (...messages: string[]): Promise<Frame> => {
		for (const message of messages) {
			const answered = settled + 1;
			engine.postToSketch(message);
			await waitFor(() => settled >= answered, 60_000, `the sketch’s answer to '${message}'`);
		}
		return steady();
	};

	if (start) {
		// The option's view and the address's switch draw from the first frame.
		const started = await steady();
		const lit = await after('view:lit');
		const restored = await after('lightMapDirections:on');
		const switched = await after('lightMapDirections:off');
		await engine.destroy();
		return {
			tier: engine.capabilities.tier,
			width: started.width,
			height: started.height,
			started: zeroMarks(started),
			/** The share that the direction moves the lit frame of the start. */
			restoredShare: changedShare(restored, lit),
			/** The share by which the same switch, given later, differs from the start's. */
			switchedShare: changedShare(switched, lit),
			failures,
		};
	}

	const lit = await after('view:lit');
	const plainView = await after('view:lightmap');
	const directionView = await after('view:lightmap-direction');
	const zeroView = await after('view:lightmap-zero');
	const noMap = await after('material:plain');
	const fellBack = await after('material:fellBack');
	const views = async (material: string) => ({
		zero: await after(`material:${material}`, 'view:lightmap-zero'),
		plain: await after('view:lightmap'),
		direction: await after('view:lightmap-direction'),
	});
	const others: Record<string, Awaited<ReturnType<typeof views>>> = {};
	for (const material of OTHER_MATERIALS) others[material] = await views(material);
	const litAgain = await after('material:mapped', 'view:lit');

	const noMaps = await after('lightMaps:off');
	// A material made while the switch is on draws without its light map too.
	const noMapsLater = await after('material:mapped');
	const mapsBack = await after('lightMaps:on');
	const noDirections = await after('lightMapDirections:off');
	const directionsBack = await after('lightMapDirections:on');
	const metal = await after('material:metal');
	const metalOff = await after('metalEnvironment:off');
	const metalOn = await after('metalEnvironment:on');
	const metalBack = await after('metalEnvironment:material');
	await engine.destroy();

	const center = (box: TexelBox, scale: number) => {
		const { x0, y0, x1, y1 } = pixelsOf(box, scale);
		return [Math.floor((x0 + x1) / 2), Math.floor((y0 + y1) / 2)] as const;
	};
	const [cx, cy] = [Math.floor(zeroView.width / 2), Math.floor(zeroView.height / 2)];
	const direction = TEXEL_PIXELS * 2;
	/** The plain view over the patch, and the direction view over its two blocks, off their edges. */
	const patches = (plain: Frame, directions: Frame) => ({
		plainPatch: channelRange(plain, pixelsOf(LIGHT_MAP.patch, TEXEL_PIXELS, TEXEL_PIXELS)),
		directionZero: channelRange(
			directions,
			pixelsOf(LIGHT_MAP.zeroDirection, direction, direction),
		),
		directionX: channelRange(directions, pixelsOf(LIGHT_MAP.xDirection, direction, direction)),
	});
	return {
		tier: engine.capabilities.tier,
		width: zeroView.width,
		height: zeroView.height,
		zero: zeroMarks(zeroView),
		...patches(plainView, directionView),
		/** The plain view over the zero block, away from its edges. */
		plainZero: pixel(plainView, ...center(LIGHT_MAP.zero, TEXEL_PIXELS)),
		/** The same marks and patches for each of the sketch's other light-mapped materials. */
		others: Object.fromEntries(
			Object.entries(others).map(([name, frames]) => [
				name,
				{ zero: zeroMarks(frames.zero), ...patches(frames.plain, frames.direction) },
			]),
		),
		/** The zero view's color of a material without a light map, and of a mesh that fell back. */
		noMap: pixel(noMap, cx, cy),
		fellBack: pixel(fellBack, cx, cy),
		/** The shares of the pixels that each change moves. */
		litAgainShare: changedShare(litAgain, lit),
		noMapsShare: changedShare(noMaps, lit),
		noMapsLaterShare: changedShare(noMapsLater, noMaps),
		mapsBackShare: changedShare(mapsBack, lit),
		noDirectionsShare: changedShare(noDirections, lit),
		directionsBackShare: changedShare(directionsBack, lit),
		metalOffShare: changedShare(metalOff, metal),
		metalOnShare: changedShare(metalOn, metal),
		metalOnOffShare: changedShare(metalOn, metalOff),
		metalBackShare: changedShare(metalBack, metal),
		failures,
	};
});
