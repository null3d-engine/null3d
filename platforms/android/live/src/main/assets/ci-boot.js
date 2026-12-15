// Starts the small CI sketch on the host page canvas, waits for the first frame and publishes the
// result for CiActivity. Console errors go through the native log service, which maps their stack
// locations through the build's source maps.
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
		const engine = await createEngine({
			canvas,
			sketch: 'https://appassets.androidplatform.net/sketch.js',
			preset: 'low',
			input: false,
			onSketchError: (error) => fail('NULL3D_CI_SKETCH_ERROR', error),
			onWorkerRetry: (role, script) =>
				fail('NULL3D_CI_WORKER_RETRY', `the ${role} worker did not load its script at ${script}`),
		});
		await engine.firstFrame;
		const width = Number(canvas.width);
		const height = Number(canvas.height);
		const tier = String(engine.capabilities.tier);
		console.info(`NULL3D_CI_FIRST_FRAME canvas=${width}x${height} tier=${tier}`);
		if (width !== 320 || height !== 180)
			throw new Error(`the sketch canvas is ${width}x${height}, expected 320x180`);
		if (tier !== 'webgpu' && tier !== 'webgpu-compat')
			throw new Error(`the sketch drew on ${tier}, expected WebGPU`);
		const missing = globalThis.__null3dMissingWords;
		if (Array.isArray(missing) && missing.length > 0)
			throw new Error('the shader list lacks permutation words: ' + missing.join(', '));
		if (globalThis.__null3dCiError) throw new Error(String(globalThis.__null3dCiError));
		globalThis.__null3dCiFrame = { width, height, tier };
		reportStart(true, null);
	} catch (error) {
		if (!globalThis.__null3dCiError) globalThis.__null3dCiError = format(error);
		reportStart(false, globalThis.__null3dCiError);
		console.error('NULL3D_CI_BOOT_FAIL ' + format(error));
	}
})();
