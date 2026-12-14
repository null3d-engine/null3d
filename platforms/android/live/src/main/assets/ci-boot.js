// Starts the small CI sketch on the host page canvas, waits for the first frame and publishes the
// result for CiActivity. Console errors go through the native log service, which maps their stack
// locations through the build's source maps.
(async () => {
	const format = (value) => {
		if (value && typeof value === 'object' && typeof value.stack === 'string')
			return String(value) + '\n' + value.stack;
		return String(value);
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
			onSketchError: (error) => console.error('NULL3D_CI_SKETCH_ERROR ' + format(error)),
		});
		await engine.firstFrame;
		console.info(
			'NULL3D_CI_FIRST_FRAME canvas=' +
				canvas.width +
				'x' +
				canvas.height +
				' tier=' +
				engine.capabilities.tier,
		);
		globalThis.__null3dCiFrame = true;
	} catch (error) {
		const text = format(error);
		console.error('NULL3D_CI_BOOT_FAIL ' + text);
		globalThis.__null3dCiError = text;
	}
})();
