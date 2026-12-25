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

/** Draws one frame to the window with this device, and checks that the window showed it. */
async function drawToWindow(canvas, device, when) {
	const hooks = globalThis.__null3dHost;
	canvas.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' });
	const texture = canvas.getCurrentTexture();
	const before = hooks.gpu.presentStats();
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
	// The window shows the frame once the GPU has ended its work, which a busy machine can delay. One
	// more wait then shows whether the frame went out twice.
	let after = before;
	for (let turn = 0; turn < 100 && after.frames === before.frames; turn++) {
		await new Promise((resolve) => hooks.setTimeout(resolve, 20));
		after = hooks.gpu.presentStats();
	}
	await new Promise((resolve) => hooks.setTimeout(resolve, 20));
	after = hooks.gpu.presentStats();
	check(after.frames === before.frames + 1, `the canvas frame ${when} did not present once`);
	check(
		after.surfacePresents === before.surfacePresents + 1,
		`the canvas frame ${when} did not call the surface present`,
	);
	check(after.surfacePresentFailures === 0, `the canvas surface present failed ${when}`);
	check(
		canvas.getConfiguration()?.format === 'rgba8unorm',
		`the canvas configuration ${when} differs`,
	);
	check(canvas.getCurrentTexture() !== texture, `the canvas texture ${when} did not expire`);
}

globalThis.__smokeAfterResumeReady = false;
(async () => {
	try {
		const { gpu, createCanvasContext } = globalThis.__null3dHost;
		const adapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
		if (!adapter) throw new Error('no WebGPU adapter after resume');
		const canvas = createCanvasContext();
		canvas.resize(16, 16);
		const device = await adapter.requestDevice();
		await drawToWindow(canvas, device, 'after resume');
		// The window takes one graphics surface, so the first device's must go before the next one.
		const nextAdapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
		const nextDevice = await nextAdapter.requestDevice();
		await drawToWindow(canvas, nextDevice, 'of the next device');
		canvas.unconfigure();
		nextDevice.destroy();
		device.destroy();
		globalThis.__smokeAfterResumeReady = true;
	} catch (error) {
		globalThis.__smokeGpuError = String(error);
	}
})();
