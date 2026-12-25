function check(condition, message) {
	if (!condition) throw new Error(message);
}

const functions = Object.keys(glue);
check(functions.length === 322, `glue has ${functions.length} functions, expected 322`);
for (const name of functions)
	check(typeof glue[name] === 'function', `glue.${name} is not a function`);
check(memory !== null && typeof memory === 'object', 'the memory global is missing');
check(memory.buffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer');

const hooks = globalThis.__null3dHost;
check(hooks !== null && typeof hooks === 'object', 'the host hooks are missing');
for (const name of [
	'setJobWorkersYielded',
	'stopJobWorkersThroughControlBlock',
	'wakeJobWorkers',
	'now',
	'requestFrame',
	'cancelFrame',
	'setTimeout',
	'clearTimeout',
	'setInterval',
	'clearInterval',
	'queueMicrotask',
	'log',
	'readAsset',
	'readAssetRange',
	'utf8Encode',
	'utf8Decode',
	'deviceFacts',
	'decodeImage',
	'startWorker',
	'postToWorker',
	'terminateWorker',
]) {
	check(typeof hooks[name] === 'function', `__null3dHost.${name} is not a function`);
}
check(Number.isFinite(hooks.now()), 'now() is not a finite number');
const facts = hooks.deviceFacts();
check(
	typeof facts.userAgent === 'string' && facts.userAgent.includes('Android'),
	'user agent differs',
);
check(facts.hardwareConcurrency > 0, 'hardwareConcurrency is not positive');
check(facts.devicePixelRatio > 0, 'devicePixelRatio is not positive');
check(facts.screenWidth > 0 && facts.screenHeight > 0, 'screen size is not positive');
check(facts.locationHref === 'https://appassets.androidplatform.net/', 'locationHref differs');
check(facts.crossOriginIsolated === true, 'crossOriginIsolated is not true');
check(typeof facts.pointerCoarse === 'boolean', 'pointerCoarse is not a boolean');
check(typeof facts.prefersReducedMotion === 'boolean', 'prefersReducedMotion is not a boolean');
check(facts.colorScheme === 'light' || facts.colorScheme === 'dark', 'colorScheme differs');
const scriptBytes = new Uint8Array(hooks.readAsset('smoke-start.js'));
check(scriptBytes.length > 0, 'the JS asset reader returned no bytes');
const head = new Uint8Array(hooks.readAssetRange('smoke-start.js', 0, 8));
check(
	head.join(',') === Array.from(scriptBytes.slice(0, 8)).join(','),
	'the JS asset range differs',
);
check(hooks.utf8Decode(hooks.utf8Encode('Android ✓')) === 'Android ✓', 'the UTF-8 hooks differ');
let fatal = false;
try {
	hooks.utf8Decode(new Uint8Array([0xff]).buffer, true);
} catch (error) {
	fatal = error instanceof TypeError;
}
check(fatal, 'fatal UTF-8 decode did not throw TypeError');
hooks.log('info', 'Android smoke hooks ok');

globalThis.__smokeImageReady = false;
globalThis.__smokeImageError = '';
(async () => {
	try {
		const png = await hooks.decodeImage(hooks.readAsset('images/pattern.png'), {});
		if (png.width !== 4 || png.height !== 4 || png.format !== 'rgba8-srgb') {
			throw new Error(`the Android PNG decoded as ${png.width}x${png.height} ${png.format}`);
		}
		const pngBytes = new Uint8Array(png.pixels);
		if (
			pngBytes.join(',') !==
			'255,0,0,255,0,255,0,128,0,0,255,64,255,255,0,0,10,20,30,255,40,50,60,128,70,80,90,200,100,110,120,1,200,100,50,255,25,75,125,128,0,0,0,0,255,255,255,255,1,2,3,4,5,6,7,8,9,10,11,255,12,13,14,15'
		) {
			throw new Error('the Android PNG pixels differ');
		}
		const webp = await hooks.decodeImage(hooks.readAsset('images/pattern.webp'), {
			colorSpaceConversion: 'none',
		});
		if (webp.format !== 'rgba8' || new Uint8Array(webp.pixels).join(',') !== pngBytes.join(',')) {
			throw new Error('the Android WebP pixels differ');
		}
		const flipped = await hooks.decodeImage(hooks.readAsset('images/pattern.png'), {
			imageOrientation: 'flipY',
		});
		const flippedBytes = new Uint8Array(flipped.pixels);
		if (Array.from(flippedBytes.slice(0, 4)).join(',') !== '1,2,3,4') {
			throw new Error('the Android flipped image pixels differ');
		}
		const premultiplied = await hooks.decodeImage(hooks.readAsset('images/pattern.png'), {
			premultiplyAlpha: 'premultiply',
		});
		const premultipliedBytes = new Uint8Array(premultiplied.pixels);
		if (Array.from(premultipliedBytes.slice(4, 8)).join(',') !== '0,128,0,128') {
			throw new Error('the Android premultiplied image pixels differ');
		}
		const resized = await hooks.decodeImage(hooks.readAsset('images/pattern.png'), {
			resizeWidth: 2,
			resizeHeight: 2,
			resizeQuality: 'low',
		});
		if (
			resized.width !== 2 ||
			resized.height !== 2 ||
			new Uint8Array(resized.pixels).join(',') !== '255,0,0,255,0,0,255,64,200,100,50,255,0,0,0,0'
		) {
			throw new Error('the Android resized image pixels differ');
		}
		const jpeg = await hooks.decodeImage(hooks.readAsset('images/gradient8x4-rot6.jpg'), {});
		if (jpeg.width !== 4 || jpeg.height !== 8) {
			throw new Error(`the Android rotated JPEG decoded as ${jpeg.width}x${jpeg.height}`);
		}
		const jpegBytes = new Uint8Array(jpeg.pixels);
		const near = (value, expected) => Math.abs(value - expected) <= 25;
		if (
			!near(jpegBytes[0], 0) ||
			!near(jpegBytes[1], 192) ||
			!near(jpegBytes[2], 255) ||
			!near(jpegBytes[12], 0) ||
			!near(jpegBytes[13], 0) ||
			!near(jpegBytes[14], 255)
		) {
			throw new Error('the Android rotated JPEG pixels differ');
		}
		const gray = await hooks.decodeImage(hooks.readAsset('images/gray.png'), {});
		if (
			gray.width !== 2 ||
			gray.height !== 2 ||
			new Uint8Array(gray.pixels).join(',') !==
				'0,0,0,255,85,85,85,255,170,170,170,255,255,255,255,255'
		) {
			throw new Error('the Android grayscale PNG pixels differ');
		}
		const rgb16 = await hooks.decodeImage(hooks.readAsset('images/rgb16.png'), {});
		if (rgb16.width !== 2 || rgb16.height !== 2) {
			throw new Error(`the Android 16-bit PNG decoded as ${rgb16.width}x${rgb16.height}`);
		}
		const rgb16Bytes = new Uint8Array(rgb16.pixels);
		for (const [at, value] of [
			[0, 255],
			[1, 0],
			[2, 128],
			[3, 255],
			[4, 0],
			[5, 255],
			[6, 64],
			[7, 255],
			[8, 128],
			[9, 64],
			[10, 32],
			[11, 255],
			[12, 255],
			[13, 255],
			[14, 255],
			[15, 255],
		]) {
			if (Math.abs(rgb16Bytes[at] - value) > 1) {
				throw new Error(
					`the Android 16-bit PNG byte ${at} is ${rgb16Bytes[at]}, expected ${value}`,
				);
			}
		}
		const p3Default = await hooks.decodeImage(hooks.readAsset('images/p3.png'), {});
		if (
			new Uint8Array(p3Default.pixels).join(',') !==
			'215,93,31,255,0,153,205,255,0,130,0,255,128,128,128,255'
		) {
			throw new Error(
				`the Android P3 default pixels differ: ${new Uint8Array(p3Default.pixels).join(',')}`,
			);
		}
		const p3None = await hooks.decodeImage(hooks.readAsset('images/p3.png'), {
			colorSpaceConversion: 'none',
		});
		// Android converts a wide-gamut profile to sRGB for both settings, and its two routes can round
		// one level apart (Android 10). A wrong color space differs by 15 levels or more.
		const p3DefaultPixels = new Uint8Array(p3Default.pixels);
		const p3NonePixels = new Uint8Array(p3None.pixels);
		const p3Near =
			p3NonePixels.length === p3DefaultPixels.length &&
			p3NonePixels.every((value, at) => Math.abs(value - p3DefaultPixels[at]) <= 1);
		if (p3None.format !== 'rgba8' || !p3Near) {
			throw new Error(
				`the Android P3 none pixels differ: ${p3NonePixels.join(',')} against default ${p3DefaultPixels.join(',')}`,
			);
		}
		let rejected = false;
		try {
			await hooks.decodeImage(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer, {});
		} catch {
			rejected = true;
		}
		if (!rejected) throw new Error('the Android image decoder accepted malformed bytes');
		let bombRejected = false;
		try {
			await hooks.decodeImage(hooks.readAsset('images/bomb.png'), {});
		} catch (error) {
			bombRejected = String(error).includes('header dimensions');
		}
		if (!bombRejected) throw new Error('the Android image decoder accepted the size bomb');
		const concurrent = await Promise.all([
			hooks.decodeImage(hooks.readAsset('images/pattern.png'), {}),
			hooks.decodeImage(hooks.readAsset('images/pattern.png'), {}),
			hooks.decodeImage(hooks.readAsset('images/pattern.png'), {}),
			hooks.decodeImage(hooks.readAsset('images/pattern.png'), {}),
		]);
		for (const image of concurrent) {
			if (new Uint8Array(image.pixels).join(',') !== pngBytes.join(',')) {
				throw new Error('the Android concurrent PNG pixels differ');
			}
		}
		globalThis.__smokeImageReady = true;
	} catch (error) {
		globalThis.__smokeImageError = String(error);
	}
})();

globalThis.__smokeMicrotask = false;
hooks.queueMicrotask(() => {
	globalThis.__smokeMicrotask = true;
});
globalThis.__smokeTimer = false;
hooks.setTimeout(() => {
	globalThis.__smokeTimer = true;
}, 0);
globalThis.__smokeFrame = false;
hooks.requestFrame((time) => {
	globalThis.__smokeFrame = typeof time === 'number';
});

globalThis.__null3dStartOptions = '?smoke=android';
globalThis.__smokeWorkerReady = false;
globalThis.__smokeWorkerEcho = false;
globalThis.__smokeWorkerBuffer = '';
globalThis.__smokeWorkerError = '';
globalThis.__smokeWorkerId = hooks.startWorker(
	'smoke',
	(data) => {
		if (!data || typeof data !== 'object') return;
		if (data.kind === 'ready') globalThis.__smokeWorkerReady = true;
		if (data.kind === 'echo' && data.value === 42) globalThis.__smokeWorkerEcho = true;
		if (data.kind === 'echo-buffer' && data.value instanceof ArrayBuffer) {
			globalThis.__smokeWorkerBuffer = Array.from(new Uint8Array(data.value)).join(',');
		}
	},
	(message) => {
		globalThis.__smokeWorkerError = String(message);
	},
);
hooks.postToWorker(globalThis.__smokeWorkerId, { kind: 'echo', value: 42 });
const transferBuffer = new Uint8Array([1, 2, 3, 4]).buffer;
hooks.postToWorker(globalThis.__smokeWorkerId, { kind: 'echo-buffer', value: transferBuffer }, [
	transferBuffer,
]);
check(transferBuffer.byteLength === 0, 'postToWorker did not detach the transferred buffer');

const version = glue.engineVersion();
check(typeof version === 'string' && version.length > 0, `engineVersion returned ${version}`);
check(glue.isThreadedBuild() === true, 'isThreadedBuild is not true');
check(glue.setMemoryMaximum(0) === undefined, 'setMemoryMaximum did not return undefined');

const code = glue.initEngine(
	1,
	0,
	64,
	4096,
	0,
	true,
	8 | 65536,
	4096,
	10,
	true,
	1,
	false,
	true,
	false,
	0,
	1,
	false,
	false,
	false,
	false,
	16,
);
check(code === 0, `initEngine returned ${code}, last error ${glue.lastErrorCode()}`);
check(memory.buffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer after initEngine');
check(memory.buffer.byteLength > 0, 'memory.buffer is empty after initEngine');
const capacity = glue.sceneCapacity();
check(capacity > 0, `sceneCapacity is ${capacity}`);
check(
	hooks.setJobWorkersYielded(true) === true,
	'the yield hook failed while an engine was active',
);
check(hooks.setJobWorkersYielded(false) === true, 'the yield release hook failed');

globalThis.__smokeCapacity = capacity;
globalThis.__smokeMemoryBytes = memory.buffer.byteLength;

globalThis.__smokeGpuError = '';
globalThis.__smokeGpuReady = false;
(async () => {
	try {
		const gpu = hooks.gpu;
		if (!gpu || typeof gpu.requestAdapter !== 'function') {
			throw new Error('the WebGPU hook is missing');
		}
		if (globalThis.navigator?.gpu !== gpu) {
			throw new Error('navigator.gpu is not the WebGPU hook');
		}
		const adapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
		if (!adapter) throw new Error('no WebGPU adapter');
		const device = await adapter.requestDevice();
		if (!device.queue || typeof device.queue.writeBuffer !== 'function') {
			throw new Error('the WebGPU queue is missing');
		}
		const workDone = device.queue.onSubmittedWorkDone();
		if (!(workDone instanceof Promise) || (await workDone) !== undefined) {
			throw new Error('the Android onSubmittedWorkDone promise differs');
		}
		const imageTexture = device.createTexture({
			size: [2, 1, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		device.queue.copyExternalImageToTexture(
			{
				source: {
					width: 2,
					height: 1,
					format: 'rgba8',
					data: new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]),
				},
			},
			{ texture: imageTexture },
			[2, 1],
		);
		const imageReadback = device.createBuffer({
			size: 256,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const imageEncoder = device.createCommandEncoder();
		imageEncoder.copyTextureToBuffer(
			{ texture: imageTexture },
			{ buffer: imageReadback, bytesPerRow: 256, rowsPerImage: 1 },
			[2, 1],
		);
		device.queue.submit([imageEncoder.finish()]);
		await imageReadback.mapAsync(GPUMapMode.READ);
		const imageBytes = new Uint8Array(imageReadback.getMappedRange());
		if (imageBytes[0] !== 1 || imageBytes[4] !== 5 || imageBytes[7] !== 8) {
			throw new Error('the Android external image copy bytes differ');
		}
		imageReadback.unmap();
		imageReadback.destroy();
		imageTexture.destroy();
		const buffer = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		device.queue.writeBuffer(buffer, 0, new Uint32Array([11, 22, 33, 44]));
		await buffer.mapAsync(GPUMapMode.READ);
		const words = new Uint32Array(buffer.getMappedRange());
		if (words[0] !== 11 || words[1] !== 22 || words[2] !== 33 || words[3] !== 44) {
			throw new Error('the WebGPU readback differs');
		}
		buffer.unmap();
		buffer.destroy();
		if (typeof hooks.createCanvasContext !== 'function') {
			throw new Error('the canvas context hook is missing');
		}
		const canvas = hooks.createCanvasContext();
		const otherCanvas = hooks.createCanvasContext();
		if (otherCanvas === canvas) {
			throw new Error('createCanvasContext returned a cached context');
		}
		otherCanvas.resize(16, 8);
		canvas.resize(64, 32);
		canvas.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' });
		const canvasTexture = canvas.getCurrentTexture();
		if (
			canvasTexture.width !== 64 ||
			canvasTexture.height !== 32 ||
			canvasTexture.format !== 'rgba8unorm'
		) {
			throw new Error('the Android canvas texture differs');
		}
		const presentStatsBefore = hooks.gpu.presentStats();
		device.pushErrorScope('validation');
		const canvasEncoder = device.createCommandEncoder();
		const canvasPass = canvasEncoder.beginRenderPass({
			colorAttachments: [
				{
					view: canvasTexture.createView(),
					clearValue: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
		});
		canvasPass.end();
		device.queue.submit([canvasEncoder.finish()]);
		const canvasError = await device.popErrorScope();
		if (canvasError) throw new Error(`the Android canvas frame failed: ${canvasError.message}`);
		await new Promise((resolve) => hooks.setTimeout(resolve, 20));
		const presentStatsAfter = hooks.gpu.presentStats();
		if (presentStatsAfter.frames !== presentStatsBefore.frames + 1) {
			throw new Error('the Android canvas frame did not present once');
		}
		if (presentStatsAfter.surfacePresents !== presentStatsBefore.surfacePresents + 1) {
			throw new Error('the Android canvas frame did not call the surface present');
		}
		if (presentStatsAfter.surfacePresentFailures !== 0) {
			throw new Error('the Android canvas surface present failed');
		}
		canvas.unconfigure();
		const offscreen = device.createTexture({
			size: [4, 4, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
		});
		const pixels = device.createBuffer({
			size: 4 * 256,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const frameEncoder = device.createCommandEncoder();
		const framePass = frameEncoder.beginRenderPass({
			colorAttachments: [
				{
					view: offscreen.createView(),
					clearValue: [0, 1, 0, 1],
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
		});
		framePass.end();
		frameEncoder.copyTextureToBuffer(
			{ texture: offscreen },
			{ buffer: pixels, bytesPerRow: 256, rowsPerImage: 4 },
			[4, 4],
		);
		device.queue.submit([frameEncoder.finish()]);
		await pixels.mapAsync(GPUMapMode.READ);
		const pixelBytes = new Uint8Array(pixels.getMappedRange());
		if (
			pixelBytes[0] !== 0 ||
			pixelBytes[1] !== 255 ||
			pixelBytes[2] !== 0 ||
			pixelBytes[3] !== 255
		) {
			throw new Error('the Android rendered pixel differs');
		}
		pixels.unmap();
		pixels.destroy();
		offscreen.destroy();
		device.destroy();
		globalThis.__smokeGpuReady = true;
	} catch (error) {
		globalThis.__smokeGpuError = String(error);
	}
})();
