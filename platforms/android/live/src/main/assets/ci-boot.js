// Starts the small CI sketch on the host page canvas, waits for the first frame and publishes the
// result for CiActivity. In capture mode it holds the frame at the requested time, checks the held
// frame's size, tier, draw path, pixel ratio and presentation, publishes the GPU's name and the hold
// facts, and sets up the optional invalid GPU call control. Console errors go through the native log
// service, which maps their stack locations through the build's source maps.
(async () => {
	const format = (value) => {
		if (value && typeof value === 'object' && typeof value.stack === 'string')
			return String(value) + '\n' + value.stack;
		return String(value);
	};
	const fail = (label, value) => {
		const text = format(value);
		if (!globalThis.__null3dCiError) globalThis.__null3dCiError = text;
		console.error(label + ' ' + text);
	};
	const startToken = globalThis.__null3dStartToken;
	const reportStart = (ok, error) => {
		const hooks = globalThis.__null3dHost;
		if (typeof startToken !== 'number' || !hooks || typeof hooks.reportStart !== 'function') return;
		try {
			hooks.reportStart(startToken, ok, error == null ? null : String(error));
		} catch (_) {}
	};
	const originalWarn = console.warn;
	console.warn = (...args) => {
		originalWarn.apply(console, args);
		const text = args.map(format).join(' ');
		if (
			text.includes('asks for the permutation word') ||
			text.includes('needs a shader file that did not load') ||
			text.includes('did not load its script')
		) {
			fail('NULL3D_CI_WARN_FAIL', text);
		}
	};
	try {
		const createEngine = globalThis.Null3dSketch && globalThis.Null3dSketch.createEngine;
		if (typeof createEngine !== 'function')
			throw new Error('sketch.js did not define Null3dSketch.createEngine');
		if (typeof document !== 'object' || typeof document.createElement !== 'function')
			throw new Error('the shared native page bootstrap did not install document');
		const canvas = document.createElement('canvas');
		const capture = globalThis.__null3dCapture;
		const hold =
			capture && typeof capture.hold === 'number' && Number.isFinite(capture.hold)
				? capture.hold
				: undefined;
		const hooks = globalThis.__null3dHost;
		const before =
			hold !== undefined && hooks && hooks.gpu && typeof hooks.gpu.presentStats === 'function'
				? hooks.gpu.presentStats()
				: null;
		const sketchData = globalThis.__null3dCiSketchData;
		const engine = await createEngine({
			canvas,
			sketch: 'https://appassets.androidplatform.net/sketch.js',
			preset: 'low',
			input: false,
			...(hold !== undefined ? { hold, maxPixelRatio: 1 } : {}),
			...(sketchData !== undefined ? { sketchData } : {}),
			onSketchError: (error) => fail('NULL3D_CI_SKETCH_ERROR', error),
			onWorkerRetry: (role, script) =>
				fail('NULL3D_CI_WORKER_RETRY', `the ${role} worker did not load its script at ${script}`),
		});
		await engine.firstFrame;
		const width = Number(canvas.width);
		const height = Number(canvas.height);
		const tier = String(engine.capabilities.tier);
		console.info(`NULL3D_CI_FIRST_FRAME canvas=${width}x${height} tier=${tier}`);
		const expectedWidth = capture ? capture.width : 320;
		const expectedHeight = capture ? capture.height : 180;
		if (width !== expectedWidth || height !== expectedHeight)
			throw new Error(
				`the sketch canvas is ${width}x${height}, expected ${expectedWidth}x${expectedHeight}`,
			);
		if (tier !== 'webgpu' && tier !== 'webgpu-compat')
			throw new Error(`the sketch drew on ${tier}, expected WebGPU`);
		const missing = globalThis.__null3dMissingWords;
		if (Array.isArray(missing) && missing.length > 0)
			throw new Error('the shader list lacks permutation words: ' + missing.join(', '));
		if (globalThis.__null3dCiError) throw new Error(String(globalThis.__null3dCiError));
		if (hold !== undefined) {
			const held = globalThis.__null3dHold;
			if (!held || held.ok !== true)
				throw new Error('hold mode published no held frame: ' + format(held));
			if (held.time !== hold)
				throw new Error(
					'the held frame time differs from the requested hold: ' +
						JSON.stringify({ requested: hold, held: held.time }),
				);
			if (held.tier !== 'webgpu' && held.tier !== 'webgpu-compat')
				throw new Error('the held frame did not draw on the WebGPU tier: ' + held.tier);
			if (held.directDraws !== false)
				throw new Error(
					'the held frame did not use the indirect draw path: directDraws=' +
						String(held.directDraws),
				);
			const ratio = Number(globalThis.devicePixelRatio) || 1;
			if (
				held.width !== expectedWidth ||
				held.height !== expectedHeight ||
				canvas.width !== expectedWidth ||
				canvas.height !== expectedHeight ||
				ratio !== 1 ||
				canvas.clientWidth !== expectedWidth ||
				canvas.clientHeight !== expectedHeight
			) {
				throw new Error(
					'the held canvas does not match the capture size: ' +
						JSON.stringify({
							held: { width: held.width, height: held.height },
							canvas: { width: canvas.width, height: canvas.height },
							css: { width: canvas.clientWidth, height: canvas.clientHeight },
							ratio,
						}),
				);
			}
			const pixels = held.pixels;
			const expectedBytes = expectedWidth * expectedHeight * 4;
			if (!pixels || pixels.length !== expectedBytes)
				throw new Error(
					'the held picture has the wrong byte length: ' +
						JSON.stringify({ expected: expectedBytes, length: pixels ? pixels.length : null }),
				);
			let nonZero = 0;
			let distinct = 0;
			const seen = [-1, -1];
			for (let i = 0; i + 3 < pixels.length; i += 4) {
				const r = pixels[i];
				const g = pixels[i + 1];
				const b = pixels[i + 2];
				if (r !== 0 || g !== 0 || b !== 0) nonZero++;
				if (distinct < 2) {
					const color = (r << 16) | (g << 8) | b;
					if (distinct === 0) seen[0] = color;
					else if (color !== seen[0]) seen[1] = color;
					distinct = seen[1] === -1 ? 1 : 2;
				}
			}
			if (nonZero === 0)
				throw new Error(
					'the held picture is blank: every pixel is black (' +
						expectedWidth * expectedHeight +
						' pixels)',
				);
			if (distinct < 2) {
				const color = seen[0];
				throw new Error(
					'the held picture is a solid colour: ' +
						JSON.stringify({
							color: [(color >> 16) & 255, (color >> 8) & 255, color & 255],
							nonZero,
							pixels: expectedWidth * expectedHeight,
						}),
				);
			}
			if (!hooks || !hooks.gpu || typeof hooks.gpu.presentStats !== 'function')
				throw new Error('the present statistics hook is missing');
			const beforePresent = before || {
				frames: 0,
				surfacePresents: 0,
				surfacePresentFailures: 0,
			};
			const delta = (stats) => ({
				frames: stats.frames - beforePresent.frames,
				surfacePresents: stats.surfacePresents - beforePresent.surfacePresents,
				surfacePresentFailures: stats.surfacePresentFailures - beforePresent.surfacePresentFailures,
			});
			let present = hooks.gpu.presentStats();
			let presentDelta = delta(present);
			for (
				let attempt = 0;
				attempt < 100 &&
				presentDelta.surfacePresentFailures === 0 &&
				(presentDelta.frames < 1 || presentDelta.surfacePresents < 1);
				attempt++
			) {
				await new Promise((resolve) => hooks.setTimeout(resolve, 50));
				present = hooks.gpu.presentStats();
				presentDelta = delta(present);
			}
			if (
				presentDelta.frames < 1 ||
				presentDelta.surfacePresents < 1 ||
				presentDelta.surfacePresentFailures !== 0
			) {
				throw new Error(
					'the held frame did not present: ' +
						JSON.stringify({ before: beforePresent, present, delta: presentDelta }),
				);
			}
			const adapter = await navigator.gpu.requestAdapter();
			if (!adapter) throw new Error('no WebGPU adapter names the GPU of the held picture');
			const { vendor, architecture, device, description } = adapter.info;
			console.info(
				'NULL3D_CI_GPU ' + JSON.stringify({ vendor, architecture, device, description }),
			);
			console.info(
				'NULL3D_CI_HOLD ' +
					JSON.stringify({
						hold,
						time: held.time,
						frame: held.frame,
						width: held.width,
						height: held.height,
						tier: held.tier,
						directDraws: held.directDraws,
						clusterPatches: held.clusterPatches,
						canvas: {
							width: canvas.width,
							height: canvas.height,
							cssWidth: canvas.clientWidth,
							cssHeight: canvas.clientHeight,
							ratio,
						},
						presentBefore: beforePresent,
						present,
						presentDelta,
						mode: engine.mode,
						capabilities: engine.capabilities,
					}),
			);
			if (capture.control === 'invalid-gpu-call') {
				globalThis.__ciControlReady = false;
				globalThis.__ciControlError = null;
				globalThis.__ciRunInvalidCallControl = async () => {
					try {
						const context = canvas.getContext('webgpu');
						const configuration =
							context && typeof context.getConfiguration === 'function'
								? context.getConfiguration()
								: null;
						const device = configuration ? configuration.device : null;
						if (
							!device ||
							typeof device.pushErrorScope !== 'function' ||
							typeof device.popErrorScope !== 'function'
						) {
							throw new Error(
								'the canvas WebGPU context has no device for the invalid-call control',
							);
						}
						let validationErrors = 0;
						device.pushErrorScope('validation');
						device.createTexture({
							label: 'null3d invalid-call control',
							size: [1, 1, 1],
							format: 'rgba8unorm',
							usage: GPUTextureUsage.TEXTURE_BINDING,
							mipLevelCount: 99,
						});
						const error = await device.popErrorScope();
						if (error) validationErrors++;
						const record = {
							control: capture.control,
							validationErrors,
							detected: validationErrors > 0,
							errorName: error && error.name ? String(error.name) : null,
							error: error && error.message ? String(error.message) : null,
						};
						console.info('NULL3D_CI_CONTROL ' + JSON.stringify(record));
						globalThis.__ciControl = record;
						if (validationErrors <= 0) {
							throw new Error('the invalid GPU call produced no validation error');
						}
						globalThis.__ciControlReady = true;
					} catch (error) {
						const message = format(error);
						console.error('NULL3D_CI_CONTROL_FAIL ' + message);
						globalThis.__ciControlError = message;
					}
				};
			}
		}
		globalThis.__null3dCiFrame = { width, height, tier };
		if (hold !== undefined) globalThis.__null3dCiReady = true;
		reportStart(true, null);
	} catch (error) {
		if (!globalThis.__null3dCiError) globalThis.__null3dCiError = format(error);
		reportStart(false, globalThis.__null3dCiError);
		console.error('NULL3D_CI_BOOT_FAIL ' + format(error));
	}
})();
