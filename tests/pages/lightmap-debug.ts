// The light-map debug views and switches: the page draws one light-mapped quad that fills the
// canvas (sketches/lightmap-debug-sketch.ts) and reads each frame back through the engine. In the
// zero view it gives the pixels that show magenta inside and outside the light map's block of zero
// texels, and the colors of a material without a light map and of a mesh that fell back from the
// second set. It gives the colors that the plain view and the direction view show over the light
// map's patches. It gives the same views of the sketch's other light-mapped materials: half floats,
// textures of the sketch's own, parallax, the second set over a quad that has one, and RGBM bytes.
// With ?part=switches, it instead gives how far each switch moves the lit frame, and how far the
// frame moves back. With ?channels, it gives the lit channels and the pixel probe's values instead.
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
	const failures: string[] = [];
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/lightmap-debug-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		antialias: 'none',
		// The start run's address turns the directions off, which wins over this option's value.
		...(start && { debug: { view: 'lightmap-zero', lightMapDirections: true } }),
		onSketchMessage(name, data) {
			if (name === 'ready') ready = true;
			if (name === 'settled') settled++;
			if (name === 'sketch-error') failures.push(String(data));
		},
	});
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
	await waitFor(() => ready, 120_000, 'the sketch’s ready message');

	// A held page draws the frame it holds and no channel frame, so the probe refuses. The page
	// asks for one probe and reports the refusal, and runs none of the frame comparisons.
	if (new URLSearchParams(location.search).has('hold')) {
		const held = await new Promise<string>((resolve, reject) => {
			const timer = setTimeout(() => {
				off();
				reject(new Error('the probe answered nothing'));
			}, 120_000);
			const off = engine.onSketchMessage((name, data) => {
				if (name !== 'probed' && name !== 'probe-failed') return;
				clearTimeout(timer);
				off();
				if (name === 'probe-failed') resolve(String(data));
				else reject(new Error('the probe answered a held page'));
			});
			engine.postToSketch('pixel-probe', { x: 400, y: 300 });
		});
		const tier = engine.capabilities.tier;
		await engine.destroy();
		return { tier, held, failures };
	}

	// A frame that repeats within rounding, so a view whose pipelines are still building cannot pass
	// for its own frame. A software GPU captures slowly, and each sketch message follows the scene's
	// warm-up, so the page can confirm a view with one repeat there. A frame that never settles
	// fails the run.
	const settles = Math.max(1, Number(new URLSearchParams(location.search).get('settle') ?? 3));
	const steady = async (): Promise<Frame> => {
		const limitMs = 120_000;
		const until = performance.now() + limitMs;
		let before = await engine.captureFrame();
		for (let repeats = 0; repeats < settles; ) {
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
	// Sends each message to the sketch and waits until it has answered each. A message that only
	// changes the scene needs no frame of its own: the next capture draws the change.
	const send = async (...messages: string[]): Promise<void> => {
		for (const message of messages) {
			const answered = settled + 1;
			engine.postToSketch(message);
			await waitFor(
				() => settled >= answered || failures.length > 0,
				120_000,
				`the sketch’s answer to '${message}'`,
			);
			const failure = failures[0];
			if (failure !== undefined) throw new Error(`the sketch failed: ${failure}`);
		}
	};
	// Sends each message to the sketch, waits until it has answered each, and reads the frame.
	const after = async (...messages: string[]): Promise<Frame> => {
		await send(...messages);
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

	// The channels' values at points that the spec checks. Each probe draws the channels itself and
	// reads one pixel back, so a probe and a channel frame are compared on the same still scene. A
	// page that asks for them draws no other part.
	const channelsPart = new URLSearchParams(location.search).get('channels');
	if (channelsPart !== null) {
		const channels: Record<string, unknown> = {};
		const probeAt = (x: number, y: number): Promise<Record<string, unknown>> =>
			new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					off();
					reject(new Error('the probe answered nothing'));
				}, 120_000);
				const off = engine.onSketchMessage((name, data) => {
					if (name !== 'probed' && name !== 'probe-failed') return;
					clearTimeout(timer);
					off();
					if (name === 'probed') resolve(data as Record<string, unknown>);
					else reject(new Error(String(data)));
				});
				engine.postToSketch('pixel-probe', { x, y });
			});
		const framePixel = (frame: Frame, x: number, y: number) =>
			pixel(frame, Math.round(x), Math.round(y));
		const dot = (a: readonly number[], b: readonly number[]) =>
			(a[0] as number) * (b[0] as number) +
			(a[1] as number) * (b[1] as number) +
			(a[2] as number) * (b[2] as number);
		// The weight that the reported normals give, so the channel is checked against a second sum.
		const weightOf = (probe: Record<string, unknown>) => {
			const shaded = probe.shadingNormal as [number, number, number];
			const mesh = probe.meshNormal as [number, number, number];
			const guarded = probe.guardedDirection as [number, number, number];
			return (1 + dot(shaded, guarded)) / (1 + dot(mesh, guarded));
		};
		// A pixel of `frame` where the channel's red byte is the most, or the least, along a row.
		const extreme = (frame: Frame, y: number, most: boolean) => {
			let best = [0, framePixel(frame, 0, y)[0]] as [number, number];
			for (let x = 1; x < frame.width; x++) {
				const value = framePixel(frame, x, y)[0];
				if (most ? value > best[1] : value < best[1]) best = [x, value];
			}
			return best;
		};
		// A frame for the probe points that both parts share.
		const sized = await after('view:lit');
		const shareRow = Math.floor(sized.height * 0.35);
		const shareX = Math.floor(sized.width * 0.6);
		if (channelsPart !== '2') {
			await after('material:mapped', 'environment:room', 'light:off', 'grid:off', 'view:lit');
			const weightView = await after('view:lightmap-weight');
			const high = extreme(weightView, Math.floor(weightView.height / 2), true);
			const low = extreme(weightView, Math.floor(weightView.height / 2), false);
			const highProbe = await probeAt(high[0], weightView.height / 2);
			await after('view:lit');
			const lowProbe = await probeAt(low[0], weightView.height / 2);
			await after('view:lit');
			channels.weightHigh = {
				byte: high[1],
				weight: highProbe.weight,
				expected: weightOf(highProbe),
			};
			channels.weightLow = { byte: low[1], weight: lowProbe.weight, expected: weightOf(lowProbe) };

			// The environment alone fills the share and the channel shows what the probe read. An area
			// light brightens the lit frame but is not in the channel's build, so the share stays as it
			// was: that is the documented limit.
			const litEnvironment = await after('view:lit');
			const shareFrame = await after('view:environment-share');
			const envShare = await probeAt(shareX, shareRow);
			const litArea = await after('view:lit', 'light:area');
			const areaFrame = await after('view:environment-share');
			const areaShare = await probeAt(shareX, shareRow);
			// A hidden light, one on another layer and one too short to reach the point give the pair
			// no light, so the probe does not name them.
			const hiddenShare = await (async () => {
				await after('view:lit', 'light:hidden');
				return probeAt(shareX, shareRow);
			})();
			const elsewhereShare = await (async () => {
				await after('view:lit', 'light:elsewhere');
				return probeAt(shareX, shareRow);
			})();
			const shortShare = await (async () => {
				await after('view:lit', 'light:short');
				return probeAt(shareX, shareRow);
			})();
			// The case the camera-layer check exists for: the camera draws two layers, the object sits
			// on one and the light on the other, so the frame takes the light and the pair does too.
			const cameraLayerShare = await (async () => {
				await after('view:lit', 'camera:two', 'light:other');
				const probe = await probeAt(shareX, shareRow);
				await after('camera:one', 'light:off', 'view:lit');
				return probe;
			})();
			channels.share = {
				environment: envShare.environmentShare,
				environmentByte: framePixel(shareFrame, shareX, shareRow)[0],
				environmentLimits: envShare.limits,
				withArea: areaShare.environmentShare,
				withAreaByte: framePixel(areaFrame, shareX, shareRow)[0],
				withAreaLimits: areaShare.limits,
				hiddenLimits: hiddenShare.limits,
				elsewhereLimits: elsewhereShare.limits,
				shortLimits: shortShare.limits,
				cameraLayerLimits: cameraLayerShare.limits,
				litEnvironment: framePixel(litEnvironment, shareX, shareRow),
				litArea: framePixel(litArea, shareX, shareRow),
			};
		}
		if (channelsPart !== '1') {
			await send('material:mapped', 'environment:room', 'light:off', 'grid:off', 'view:lit');
			// The materials' checks compare the grid's share with the environment's, so this part
			// reads that share too.
			const shareOnly = await probeAt(shareX, shareRow);
			channels.share = { environment: shareOnly.environmentShare };
			// The grid's light joins the total but not the numerator.
			const gridOnlyFrame = await after('environment:off', 'grid:on', 'view:environment-share');
			const gridOnly = await probeAt(shareX, shareRow);
			await send('view:lit');
			const gridRoom = await after('environment:room', 'view:environment-share');
			const gridRoomShare = await probeAt(shareX, shareRow);
			// A metal takes no grid diffuse light, so the probe does not name the grid for it.
			const metalGrid = await (async () => {
				await send('material:metal', 'view:environment-share');
				return probeAt(shareX, shareRow);
			})();
			await send('view:lit', 'grid:off', 'environment:off', 'material:mapped');
			channels.grid = {
				only: gridOnly.environmentShare,
				onlyByte: framePixel(gridOnlyFrame, shareX, shareRow)[0],
				onlyLimits: gridOnly.limits,
				withEnvironment: gridRoomShare.environmentShare,
				withEnvironmentByte: framePixel(gridRoom, shareX, shareRow)[0],
				withEnvironmentLimits: gridRoomShare.limits,
				metalLimits: metalGrid.limits,
			};

			// The frame cuts the mask's hole; the channel's build carries no alpha test, so it draws the
			// surface there: the documented limit.
			const maskLit = await after('material:mask', 'environment:room', 'view:lit');
			const maskFrame = await after('view:environment-share');
			const holeAt = Math.floor(maskFrame.height * 0.8);
			const solidAt = Math.floor(maskFrame.height * 0.2);
			const maskProbe = await probeAt(shareX, holeAt);
			await send('view:lit');
			channels.mask = {
				litHole: framePixel(maskLit, shareX, holeAt),
				hole: framePixel(maskFrame, shareX, holeAt),
				solid: framePixel(maskFrame, shareX, solidAt),
				limits: maskProbe.limits,
			};

			// A coat and a vertex colour draw the shading the channel's build carries, and the channel
			// shows what the probe read.
			const coatFrame = await after('material:coat', 'environment:room', 'view:environment-share');
			const coatProbe = await probeAt(shareX, shareRow);
			await send('view:lit');
			const vertexFrame = await after(
				'material:vertex',
				'environment:room',
				'view:environment-share',
			);
			const vertexProbe = await probeAt(shareX, shareRow);
			await send('view:lit', 'light:off', 'environment:off');
			channels.coat = {
				share: coatProbe.environmentShare,
				byte: framePixel(coatFrame, shareX, shareRow)[0],
				limits: coatProbe.limits,
			};
			channels.vertex = {
				share: vertexProbe.environmentShare,
				byte: framePixel(vertexFrame, shareX, shareRow)[0],
				limits: vertexProbe.limits,
			};

			// A sheen, light through the surface and weighted blending each name their limit.
			const limitProbe = async (message: string) => {
				await send(message, 'environment:room', 'view:environment-share');
				const probe = await probeAt(shareX, shareRow);
				await send('view:lit');
				return probe;
			};
			channels.sheen = { limits: (await limitProbe('material:sheen')).limits };
			channels.lightThrough = { limits: (await limitProbe('material:lightThrough')).limits };
			channels.weighted = { limits: (await limitProbe('material:weighted')).limits };

			// A batch row with values of its own, which the channel's build leaves out.
			await send('material:mapped', 'environment:off', 'view:lightmap-weight', 'batch:on');
			const rowProbe = await probeAt(shareX, shareRow);
			await send('batch:off', 'view:lit');
			channels.rowValues = { limits: rowProbe.limits };

			// A parallax pair draws its channel and reports a weight.
			const parallaxFrame = await after('material:parallax', 'view:lightmap-weight');
			const parallaxProbe = await probeAt(shareX, shareRow);
			await send('view:lit');
			channels.parallax = {
				weight: parallaxProbe.weight,
				byte: framePixel(parallaxFrame, shareX, shareRow)[0],
			};

			// A placed map reads the texel that the frame draws: the repeat halves the coordinate and the
			// offset moves it by a quarter, so a pixel reads the map where a pixel at the transformed
			// coordinate reads it without the placement.
			const placeY = Math.floor(sized.height * 0.7);
			const placeX = Math.floor(sized.width * 0.7);
			const shiftedX = Math.floor(sized.width * 0.6);
			await send('material:mapped', 'view:lit');
			const mappedAtPlace = await probeAt(placeX, placeY);
			const mappedAtShifted = await probeAt(shiftedX, placeY);
			await send('material:placed');
			const placedAtPlace = await probeAt(placeX, placeY);
			await send('material:mapped');
			channels.placed = {
				placed: placedAtPlace.radiance,
				mappedAtShifted: mappedAtShifted.radiance,
				mappedAtPlace: mappedAtPlace.radiance,
			};

			// A map whose file scale is 2 lifts its byte-6 patch above the threshold: the zero view must
			// not mark it, and the probe must not name it near-black.
			const scaledView = await after('material:scaled', 'view:lightmap-zero');
			const scaledProbe = await probeAt(
				((LIGHT_MAP.patch.x + LIGHT_MAP.patch.w / 2) / LIGHT_MAP.width) * scaledView.width,
				((LIGHT_MAP.patch.y + LIGHT_MAP.patch.h / 2) / LIGHT_MAP.height) * scaledView.height,
			);
			await send('view:lit');
			const patchBox = pixelsOf(LIGHT_MAP.patch, Math.round(scaledView.width / LIGHT_MAP.width));
			let scaledRed = 0;
			for (let y = patchBox.y0; y < patchBox.y1; y++)
				for (let x = patchBox.x0; x < patchBox.x1; x++)
					if (isNearBlack(framePixel(scaledView, x, y))) scaledRed++;
			channels.scaled = {
				redInPatch: scaledRed,
				radiance: scaledProbe.radiance,
				verdict: scaledProbe.verdict,
			};

			// A paused engine draws no channel frame, so the probe refuses.
			engine.setPaused(true);
			let pausedError = '';
			try {
				await probeAt(shareX, shareRow);
			} catch (error) {
				pausedError = String(error);
			}
			engine.setPaused(false);
			channels.paused = pausedError;
		}
		await engine.destroy();
		// The page's whole time, which the test holds to its budget so a slow page fails with its
		// figure rather than at the job's clock.
		return {
			tier: engine.capabilities.tier,
			channels,
			failures,
			pageMs: Math.round(performance.now()),
		};
	}

	// The switches: each moves the lit frame, and giving it back restores the frame.
	if (new URLSearchParams(location.search).get('part') === 'switches') {
		const lit = await after('view:lit');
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
		return {
			tier: engine.capabilities.tier,
			width: lit.width,
			height: lit.height,
			/** The shares of the pixels that each change moves. */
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
	}

	// The views of each material, and the lit frame once the views are done.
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
				{
					zero: zeroMarks(frames.zero),
					...patches(frames.plain, frames.direction),
					plainZero: pixel(frames.plain, ...center(LIGHT_MAP.zero, TEXEL_PIXELS)),
				},
			]),
		),
		/** The zero view's color of a material without a light map, and of a mesh that fell back. */
		noMap: pixel(noMap, cx, cy),
		fellBack: pixel(fellBack, cx, cy),
		/** The share of the pixels that the views leave moved in the lit frame. */
		litAgainShare: changedShare(litAgain, lit),
		failures,
	};
});
