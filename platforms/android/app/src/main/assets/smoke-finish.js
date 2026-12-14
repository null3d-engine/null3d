function check(condition, message) {
	if (!condition) throw new Error(message);
}

check(
	glue.sceneCapacity() === globalThis.__smokeCapacity,
	'pause or resume changed scene capacity',
);
check(
	memory.buffer instanceof ArrayBuffer &&
		memory.buffer.byteLength === globalThis.__smokeMemoryBytes,
	'pause or resume changed the core memory bytes',
);
check(
	typeof new Uint8Array(memory.buffer, memory.buffer.byteLength - 1, 1)[0] === 'number',
	'the last usable memory byte is not readable',
);

const capacityBefore = glue.sceneCapacity();
const storage = glue.reserveObjects(50000);
check(storage !== 0, `reserveObjects failed with ${glue.lastErrorCode()}`);
check(glue.sceneCapacity() > capacityBefore, 'sceneCapacity did not grow with reserveObjects');
check(
	memory.buffer instanceof ArrayBuffer && memory.buffer.byteLength >= globalThis.__smokeMemoryBytes,
	'memory.buffer shrank with reserveObjects',
);
check(
	typeof new Uint8Array(memory.buffer, memory.buffer.byteLength - 1, 1)[0] === 'number',
	'the grown memory last usable byte is not readable',
);

check(glue.destroyEngine() === undefined, 'destroyEngine did not return undefined');
check(globalThis.__smokeWorkerReady === true, 'the worker never reported ready');
check(globalThis.__smokeWorkerEcho === true, 'the worker echo message did not arrive');
check(globalThis.__smokeWorkerBuffer === '1,2,3,4', 'the worker buffer message differs');
globalThis.__null3dHost.terminateWorker(globalThis.__smokeWorkerId);

globalThis.__smokeAfterResumeReady = false;
(async () => {
	try {
		const hooks = globalThis.__null3dHost;
		const adapter = await hooks.gpu.requestAdapter({ featureLevel: 'compatibility' });
		if (!adapter) throw new Error('no WebGPU adapter after resume');
		const device = await adapter.requestDevice();
		const canvas = hooks.createCanvasContext();
		canvas.resize(16, 16);
		canvas.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' });
		const texture = canvas.getCurrentTexture();
		const presentStatsBefore = hooks.gpu.presentStats();
		const encoder = device.createCommandEncoder();
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: texture.createView(),
					clearValue: [0, 0, 1, 1],
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
		});
		pass.end();
		device.queue.submit([encoder.finish()]);
		await new Promise((resolve) => hooks.setTimeout(resolve, 20));
		const presentStatsAfter = hooks.gpu.presentStats();
		if (presentStatsAfter.frames !== presentStatsBefore.frames + 1) {
			throw new Error('the canvas frame after resume did not present once');
		}
		if (presentStatsAfter.surfacePresents !== presentStatsBefore.surfacePresents + 1) {
			throw new Error('the canvas frame after resume did not call the surface present');
		}
		if (presentStatsAfter.surfacePresentFailures !== 0) {
			throw new Error('the canvas surface present failed after resume');
		}
		const configuration = canvas.getConfiguration();
		if (!configuration || configuration.format !== 'rgba8unorm') {
			throw new Error('the canvas configuration after resume differs');
		}
		if (canvas.getCurrentTexture() === texture) {
			throw new Error('presentation after resume did not expire the canvas texture');
		}
		canvas.unconfigure();
		device.destroy();
		globalThis.__smokeAfterResumeReady = true;
	} catch (error) {
		globalThis.__smokeGpuError = String(error);
	}
})();
