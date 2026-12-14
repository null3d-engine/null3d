globalThis.__smokePausedReady = false;
globalThis.__smokePausedError = '';
(async () => {
	try {
		const hooks = globalThis.__null3dHost;
		const adapter = await hooks.gpu.requestAdapter({ featureLevel: 'compatibility' });
		if (!adapter) throw new Error('no WebGPU adapter while paused');
		const device = await adapter.requestDevice();
		const canvas = hooks.createCanvasContext();
		canvas.resize(16, 16);
		canvas.configure({
			device,
			format: 'rgba8unorm',
			alphaMode: 'opaque',
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
		});
		const texture = canvas.getCurrentTexture();
		const presentStatsBefore = hooks.gpu.presentStats();
		device.pushErrorScope('validation');
		const encoder = device.createCommandEncoder();
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: texture.createView(),
					clearValue: [0, 1, 0, 1],
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
		});
		pass.end();
		const readback = device.createBuffer({
			size: 16 * 256,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		encoder.copyTextureToBuffer(
			{ texture },
			{ buffer: readback, bytesPerRow: 256, rowsPerImage: 16 },
			[16, 16],
		);
		device.queue.submit([encoder.finish()]);
		const error = await device.popErrorScope();
		if (error) throw new Error(`the paused canvas draw failed: ${error.message}`);
		await device.queue.onSubmittedWorkDone();
		await readback.mapAsync(GPUMapMode.READ);
		const bytes = new Uint8Array(readback.getMappedRange());
		const at = 4 * 256 + 4 * 4;
		if (bytes[at] !== 0 || bytes[at + 1] !== 255 || bytes[at + 2] !== 0 || bytes[at + 3] !== 255) {
			throw new Error(`the paused canvas readback differs: ${Array.from(bytes.slice(at, at + 4))}`);
		}
		readback.unmap();
		readback.destroy();
		await new Promise((resolve) => hooks.setTimeout(resolve, 20));
		const presentStatsAfter = hooks.gpu.presentStats();
		if (presentStatsAfter.frames !== presentStatsBefore.frames + 1) {
			throw new Error('the paused canvas frame did not count once');
		}
		if (presentStatsAfter.surfacePresents !== presentStatsBefore.surfacePresents) {
			throw new Error('the paused canvas frame called the surface present');
		}
		if (presentStatsAfter.surfacePresentFailures !== 0) {
			throw new Error('the paused canvas frame had a surface present failure');
		}
		canvas.unconfigure();
		device.destroy();
		globalThis.__smokePausedReady = true;
	} catch (error) {
		globalThis.__smokePausedError = String(error);
	}
})();
