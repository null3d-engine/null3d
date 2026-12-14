// biome-ignore lint/suspicious/noRedundantUseStrict: the script runs as a classic script in JavaScriptCore
'use strict';

// Exercises the native host's glue functions, job workers and memory bridge. The C++ runner checks
// the workers, the memory wrap count and the final memory.buffer binding after this script ends.

function check(condition, message) {
	if (!condition) throw new Error(message);
}

function expectThrows(call, text) {
	let threw = false;
	try {
		call();
	} catch (error) {
		threw = true;
		if (text !== undefined) {
			check(String(error).includes(text), `expected error containing "${text}", got ${error}`);
		}
	}
	check(threw, 'the call did not throw');
}

function initEngine(workers, expectedObjects) {
	return glue.initEngine(
		workers,
		expectedObjects,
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
}
globalThis.initHostEngine = initEngine;

const names = Object.keys(glue);
check(names.length === 322, `glue has ${names.length} functions, expected 322`);
for (const name of names) check(typeof glue[name] === 'function', `glue.${name} is not a function`);

check(memory !== null && typeof memory === 'object', 'the memory global object is missing');
const initialBuffer = memory.buffer;
check(initialBuffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer');
check(initialBuffer.byteLength === 0, `memory.buffer starts at ${initialBuffer.byteLength} bytes`);
const descriptor = Object.getOwnPropertyDescriptor(memory, 'buffer');
check(
	descriptor !== undefined && 'value' in descriptor && descriptor.get === undefined,
	'memory.buffer is not a plain data property',
);

const version = glue.engineVersion();
check(typeof version === 'string' && version.length > 0, `engineVersion returned ${version}`);
check(glue.isThreadedBuild() === true, 'isThreadedBuild is not true');
check(typeof glue.lastErrorCode() === 'number', 'lastErrorCode is not a number');
check(typeof glue.heapRoom() === 'number', 'heapRoom did not return a number');
check(glue.setMemoryMaximum(0) === undefined, 'setMemoryMaximum did not return undefined');
expectThrows(() => glue.engineVersion(1), 'expected 0 arguments');

// Exercise the non-scalar conversions with no engine active: each returns a numeric failure code.
check(
	typeof glue.createBatchPart(0, 0, false, false, 0, 0, new Float32Array(12)) === 'number',
	'createBatchPart did not return a number',
);
check(
	typeof glue.setFeatureInstanceRows(0, 0, 0, new Float32Array(0)) === 'number',
	'setFeatureInstanceRows did not return a number',
);
check(
	typeof glue.addFullscreenPass('pass', 'target', 64, 64, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0) ===
		'number',
	'addFullscreenPass did not return a number',
);
check(
	typeof glue.addFullscreenPass('pa\0ss', 'tar\0get', 64, 64, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0) ===
		'number',
	'addFullscreenPass failed with a zero byte in its text',
);
check(
	typeof glue.addComputePass('pass', 'target', 64, 64, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0) ===
		'number',
	'addComputePass did not return a number',
);
check(
	typeof glue.addPass(
		0,
		'pass',
		'target',
		'',
		64,
		64,
		false,
		0,
		0,
		0,
		1,
		1,
		1,
		0,
		0,
		0,
		0,
		0,
		0,
		0,
	) === 'number',
	'addPass did not return a number',
);
expectThrows(() => glue.setFeatureInstanceRows(0, 0, 0, [1, 2, 3]), 'Float32Array');

const firstCode = initEngine(2, 0);
check(firstCode === 0, `initEngine(2) returned ${firstCode}, last error ${glue.lastErrorCode()}`);
check(glue.allowMotion(true, true) === 0, 'allowMotion failed');
check(typeof glue.setDepthPrepass(true) === 'number', 'setDepthPrepass did not return a number');
check(typeof glue.jobWorkerCalls(0) === 'number', 'jobWorkerCalls did not return a number');

const firstBuffer = memory.buffer;
check(firstBuffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer after initEngine');
check(firstBuffer.byteLength > 0, 'memory.buffer is empty after initEngine');
const capacityBefore = glue.sceneCapacity();
check(capacityBefore > 0, `sceneCapacity is ${capacityBefore}`);
for (const addressOf of [
	glue.arraysMovedAddress,
	glue.jobsWakeAddress,
	glue.jobsStopAddress,
	glue.jobsYieldAddress,
]) {
	const address = addressOf();
	check(
		Number.isInteger(address) && address > 0 && address < firstBuffer.byteLength,
		`address ${address} is outside the ${firstBuffer.byteLength} memory bytes`,
	);
}
check(
	new Uint8Array(firstBuffer, firstBuffer.byteLength - 1, 1).length === 1,
	'the last usable byte is not readable',
);

const firstLength = firstBuffer.byteLength;
const staging = glue.reserveObjects(50000);
check(staging !== 0, `reserveObjects failed with ${glue.lastErrorCode()}`);
const grownBuffer = memory.buffer;
check(grownBuffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer after growth');
check(grownBuffer !== firstBuffer, 'memory.buffer was not rewrapped after growth');
check(
	grownBuffer.byteLength > firstLength,
	`memory did not grow: ${firstLength} -> ${grownBuffer.byteLength}`,
);
check(firstBuffer.byteLength === firstLength, 'the old ArrayBuffer changed its length');
check(glue.sceneCapacity() > capacityBefore, 'sceneCapacity did not grow with reserveObjects');
check(
	staging + 16 <= grownBuffer.byteLength,
	`staging handles at ${staging} are outside the ${grownBuffer.byteLength} memory bytes`,
);
check(
	new Uint32Array(grownBuffer, staging, 4).length === 4,
	'the staging handles are not readable in the new buffer',
);
check(
	new Uint8Array(firstBuffer, firstLength - 1, 1).length === 1,
	'the old ArrayBuffer is no longer readable',
);

check(glue.destroyEngine() === undefined, 'destroyEngine did not return undefined');
check(memory.buffer === grownBuffer, 'destroyEngine replaced the memory buffer without growth');

const sameCountCode = initEngine(2, 0);
check(
	sameCountCode === 0,
	`initEngine(2) restart returned ${sameCountCode}, last error ${glue.lastErrorCode()}`,
);
check(glue.destroyEngine() === undefined, 'restart destroyEngine did not return undefined');

const secondCode = initEngine(3, 0);
check(secondCode === 0, `initEngine(3) returned ${secondCode}, last error ${glue.lastErrorCode()}`);
check(glue.sceneCapacity() > 0, 'sceneCapacity is 0 after restart');
check(
	memory.buffer instanceof ArrayBuffer && memory.buffer.byteLength >= grownBuffer.byteLength,
	'memory.buffer shrank after restart',
);
check(glue.destroyEngine() === undefined, 'second destroyEngine did not return undefined');

const thirdCode = initEngine(0, 0);
check(thirdCode === 0, `initEngine(0) returned ${thirdCode}, last error ${glue.lastErrorCode()}`);
check(glue.destroyEngine() === undefined, 'third destroyEngine did not return undefined');
