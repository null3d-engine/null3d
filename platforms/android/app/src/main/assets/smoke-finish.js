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
