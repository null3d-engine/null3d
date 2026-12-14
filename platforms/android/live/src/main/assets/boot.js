// Starts the engine on the host page canvas once the sketch script has registered its module and
// installed the shared native page scope, waits for the first frame and then for the scene's model
// and plant loads to settle, and logs each stage.
(async () => {
	const hooks = globalThis.__null3dHost;
	const log = (level, message) => hooks.log(level, message);
	const surface = globalThis.__null3dSurface || { width: 1080, height: 2400 };
	function withTimeout(promise, ms, message) {
		let timer;
		const timeout = new Promise((_, reject) => {
			timer = hooks.setTimeout(() => reject(new Error(message)), ms);
		});
		return Promise.race([promise, timeout]).finally(() => {
			if (timer !== undefined) hooks.clearTimeout(timer);
		});
	}
	try {
		log(
			'info',
			'NULL3D_CREEK_PAGE ' +
				JSON.stringify({
					window: typeof window,
					self: typeof self,
					document: typeof document,
					worker: typeof Worker,
					messageChannel: typeof MessageChannel,
					fetch: typeof fetch,
					url: typeof URL,
					createImageBitmap: typeof createImageBitmap,
				}),
		);
		const formatValue = (value) => {
			if (value && typeof value === 'object' && typeof value.message === 'string') {
				const code = value.code ? value.code + ': ' : '';
				return code + value.message + (value.stack ? '\n' + value.stack : '');
			}
			if (typeof value === 'string') return value;
			try {
				return JSON.stringify(value);
			} catch {
				return String(value);
			}
		};
		console.error = (...args) =>
			log('error', 'NULL3D_CREEK_CONSOLE ' + args.map(formatValue).join(' '));
		if (!globalThis.Null3dSketch || typeof globalThis.Null3dSketch.createEngine !== 'function')
			throw new Error('sketch.js did not define Null3dSketch.createEngine');
		if (typeof document !== 'object' || typeof document.createElement !== 'function')
			throw new Error('the shared native page bootstrap did not install document');
		const canvas = document.createElement('canvas');
		const ratio = Number(globalThis.devicePixelRatio) || 1;
		canvas.style.width = surface.width / ratio + 'px';
		canvas.style.height = surface.height / ratio + 'px';
		const before =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		let growing = null;
		const engine = await globalThis.Null3dSketch.createEngine({
			canvas,
			sketch: 'https://appassets.androidplatform.net/sketch.js',
			preset: 'low',
			input: false,
			onProgress: (stage, progress) => {
				log(
					'info',
					'NULL3D_CREEK_PROGRESS ' +
						stage +
						(progress === undefined ? '' : ' ' + JSON.stringify(progress)),
				);
			},
			onSketchMessage: (name, data) => {
				if (name === 'growing' && data && typeof data === 'object') growing = data;
				if (name === 'hud') {
					log('info', 'NULL3D_CREEK_MESSAGE hud visible=' + String(data && data.visible));
					return;
				}
				let text;
				try {
					text = JSON.stringify(data);
				} catch {
					text = String(data);
				}
				log('info', 'NULL3D_CREEK_MESSAGE ' + String(name) + ' ' + text);
			},
			onSketchError: (error) => {
				log(
					'warn',
					'NULL3D_CREEK_SKETCH_ERROR ' + (error && error.stack ? error.stack : String(error)),
				);
			},
			onWorkerRetry: (role, script) => {
				log('warn', 'NULL3D_CREEK_WORKER_RETRY ' + String(role) + ' ' + String(script));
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
		await withTimeout(engine.firstFrame, 300000, 'the first frame did not finish within 300 s');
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
		log(
			'info',
			'NULL3D_CREEK_INFO ' +
				JSON.stringify({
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
				}),
		);
		globalThis.__creekFirstFrame = true;

		log('info', 'NULL3D_CREEK_WAIT_SETTLED');
		await withTimeout(engine.settled, 600000, 'the scene did not settle within 600 s');
		if (!growing || growing.done !== growing.total) {
			throw new Error(
				'the garden and plants did not finish loading: ' +
					JSON.stringify(growing || { done: 0, total: 2 }),
			);
		}
		await new Promise((resolve) => hooks.setTimeout(resolve, 500));
		const settledStats =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		log(
			'info',
			'NULL3D_CREEK_SETTLED ' +
				JSON.stringify({
					present: settledStats,
					canvas: { width: canvas.width, height: canvas.height },
					growing,
					mode: engine.mode,
				}),
		);
		globalThis.__creekReady = true;
	} catch (error) {
		const message = error && error.stack ? String(error) + '\n' + error.stack : String(error);
		log('error', 'NULL3D_CREEK_BOOT_FAIL ' + message);
		globalThis.__creekError = message;
	}
})();
