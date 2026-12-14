// Starts the engine on the native canvas once the sketch script has registered its module, then
// waits for the first frame and logs the frame counts before and after.
(async () => {
	const hooks = globalThis.__null3dHost;
	const log = (level, message) => hooks.log(level, message);
	try {
		if (!globalThis.Null3dSketch || typeof globalThis.Null3dSketch.createEngine !== 'function')
			throw new Error('sketch.js did not define Null3dSketch.createEngine');
		const canvas = globalThis.__creekCanvas;
		if (!canvas) throw new Error('the prelude created no canvas');
		const before =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		log('info', 'NULL3D_CREEK_CREATE_ENGINE ' + JSON.stringify({ before }));
		const engine = await globalThis.Null3dSketch.createEngine({
			canvas,
			sketch: 'https://appassets.androidplatform.net/sketch.js',
			preset: 'low',
			sketchThread: 'main',
			input: false,
			onProgress: (stage, progress) => {
				log(
					'info',
					'NULL3D_CREEK_PROGRESS ' +
						stage +
						(progress === undefined ? '' : ' ' + JSON.stringify(progress)),
				);
			},
			onSketchError: (error) => {
				log(
					'warn',
					'NULL3D_CREEK_SKETCH_ERROR ' + (error && error.stack ? error.stack : String(error)),
				);
			},
		});
		log(
			'info',
			'NULL3D_CREEK_CREATED ' +
				JSON.stringify({
					mode: engine.mode,
					report: engine.report && {
						tier: engine.report.webgpu && engine.report.webgpu.available,
						webgl2: engine.report.webgl2 && engine.report.webgl2.available,
					},
				}),
		);
		const timeout = new Promise((_, reject) => {
			hooks.setTimeout(
				() => reject(new Error('the first frame did not finish within 180 s')),
				180000,
			);
		});
		await Promise.race([engine.firstFrame, timeout]);
		log('info', 'NULL3D_CREEK_FIRST_FRAME');
		await new Promise((resolve) => hooks.setTimeout(resolve, 500));
		const after =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		const configuration =
			typeof canvas.getContext === 'function'
				? (() => {
						try {
							return canvas.getContext('webgpu').getConfiguration();
						} catch {
							return null;
						}
					})()
				: null;
		const info = {
			before,
			after,
			canvas: {
				width: canvas.width,
				height: canvas.height,
				cssWidth: canvas.clientWidth,
				cssHeight: canvas.clientHeight,
			},
			configuration: configuration
				? { format: configuration.format, alphaMode: configuration.alphaMode }
				: null,
			mode: engine.mode,
			capabilities: engine.capabilities,
		};
		log('info', 'NULL3D_CREEK_INFO ' + JSON.stringify(info));
		globalThis.__creekReady = true;
	} catch (error) {
		const message = error && error.stack ? String(error) + '\n' + error.stack : String(error);
		log('error', 'NULL3D_CREEK_BOOT_FAIL ' + message);
		globalThis.__creekError = message;
	}
})();
