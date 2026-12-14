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

function addTestPass(pass, target, reads) {
	return glue.addPass(0, pass, target, reads, 64, 64, false, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0);
}

const names = Object.keys(glue);
check(
	Number.isInteger(globalThis.expectedCoreCalls),
	'the host runner did not give the expected core call count',
);
check(
	names.length === globalThis.expectedCoreCalls,
	`glue has ${names.length} functions, expected ${globalThis.expectedCoreCalls}`,
);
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
const hostHooks = globalThis.__null3dHost;
check(
	hostHooks !== null && typeof hostHooks === 'object',
	'the native host hook object is missing',
);
for (const name of [
	'setJobWorkersYielded',
	'stopJobWorkersThroughControlBlock',
	'wakeJobWorkers',
]) {
	check(typeof hostHooks[name] === 'function', `__null3dHost.${name} is not a function`);
}
check(
	hostHooks.setJobWorkersYielded(true) === false,
	'the yield hook succeeded before an engine existed',
);
check(
	hostHooks.stopJobWorkersThroughControlBlock() === false,
	'the stop hook succeeded before an engine existed',
);
check(
	hostHooks.wakeJobWorkers() === undefined,
	'the wake hook did not return undefined before an engine existed',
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

// Text arguments: the core must see the full bytes, their lengths, and zero bytes, both in the
// names it resolves and in the message it returns.
check(addTestPass('host-pass-one', 'host-target-one', '') > 0, 'the first test pass failed');
const missingText = addTestPass('host-pass-missing', 'host-target-missing', 'host-missing-target');
check(
	missingText === 0 && glue.lastErrorCode() === 1502,
	`a missing target text returned ${missingText} with error ${glue.lastErrorCode()}`,
);
const missingMessage = glue.renderGraphMessage();
check(
	missingMessage.includes('host-pass-missing') && missingMessage.includes('host-missing-target'),
	`the text arguments did not reach the core: ${missingMessage}`,
);
const nilTarget = 'zero\0target';
check(addTestPass('host-pass-nil', nilTarget, '') > 0, 'the zero-byte target pass failed');
const truncatedRead = addTestPass('host-pass-short', 'host-target-short', 'zero');
check(
	truncatedRead === 0 &&
		glue.lastErrorCode() === 1502 &&
		glue.renderGraphMessage().includes('host-pass-short'),
	'a zero-byte target was truncated before the core saw it',
);
check(
	addTestPass('host-pass-nil-read', 'host-target-nil-read', nilTarget) > 0,
	'a zero-byte target name did not resolve',
);
check(addTestPass('host-pass-alpha', 'host-alpha-target', '') > 0, 'the alpha test pass failed');
const nilRead = addTestPass('host-pass-nil-missing', 'host-target-nil-missing', 'alpha\0beta');
check(
	nilRead === 0 && glue.lastErrorCode() === 1502,
	'a zero-byte reads name was truncated before the core saw it',
);
const nilMessage = glue.renderGraphMessage();
check(
	nilMessage.includes('host-pass-nil-missing') && nilMessage.includes('alpha\0beta'),
	`the returned graph message lost the zero-byte text: ${nilMessage}`,
);

// Float32Array arguments: the core must see the length and the values at the pointer.
const featureId = glue.createFeatureInstances(0, 4);
check(featureId !== 0, `createFeatureInstances failed with ${glue.lastErrorCode()}`);
const rowValues = new Float32Array(16);
for (let k = 0; k < 16; k++) rowValues[k] = 5000.25 + k * 1.5;
check(
	glue.setFeatureInstanceRows(featureId, 0, 1, rowValues) === 0,
	'a valid Float32Array row was refused',
);
check(
	glue.setFeatureInstanceRows(featureId, 0, 1, new Float32Array(0)) === 1,
	'an empty Float32Array passed the core length check',
);
check(
	glue.setFeatureInstanceRows(featureId, 0, 1, new Float32Array(15)) === 1,
	'a short Float32Array passed the core length check',
);
const memoryFloats = new Float32Array(memory.buffer);
let rowFound = -1;
for (let i = 0; i + 16 <= memoryFloats.length; i++) {
	if (
		memoryFloats[i] !== rowValues[0] ||
		memoryFloats[i + 1] !== rowValues[1] ||
		memoryFloats[i + 2] !== rowValues[2] ||
		memoryFloats[i + 15] !== rowValues[15]
	) {
		continue;
	}
	let equal = true;
	for (let j = 0; j < 16; j++) {
		if (memoryFloats[i + j] !== rowValues[j]) {
			equal = false;
			break;
		}
	}
	if (equal) {
		rowFound = i;
		break;
	}
}
check(rowFound >= 0, 'the Float32Array values did not reach core memory');

const firstBuffer = memory.buffer;
check(firstBuffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer after initEngine');
check(firstBuffer.byteLength > 0, 'memory.buffer is empty after initEngine');
const firstLength = firstBuffer.byteLength;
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
		Number.isInteger(address) && address > 0 && address < firstLength,
		`address ${address} is outside the ${firstLength} memory bytes`,
	);
}
const callValues = glue.callValues();
check(
	Number.isInteger(callValues) && callValues > 0 && callValues + 8 <= firstLength,
	`callValues address ${callValues} is outside the ${firstLength} memory bytes`,
);
const marker = new Uint8Array([17, 34, 51, 68, 85, 102, 119, 136]);
new Uint8Array(firstBuffer, callValues, marker.length).set(marker);
const firstLastByte = new Uint8Array(firstBuffer, firstLength - 1, 1)[0];
check(typeof firstLastByte === 'number', 'the last usable byte is not readable');
expectThrows(() => new Uint8Array(firstBuffer, firstLength, 1), 'RangeError');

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
const stagingHandles = new Uint32Array(grownBuffer, staging, 4);
check(
	stagingHandles.length === 4 && typeof stagingHandles[0] === 'number',
	'the staging handles are not readable in the new buffer',
);
const oldMarker = new Uint8Array(firstBuffer, callValues, marker.length);
const newMarker = new Uint8Array(grownBuffer, callValues, marker.length);
check(
	oldMarker.every((value, index) => value === marker[index]),
	'the old ArrayBuffer lost its bytes after growth',
);
check(
	newMarker.every((value, index) => value === marker[index]),
	'the grown ArrayBuffer lost the bytes written before growth',
);
check(
	new Uint8Array(firstBuffer, firstLength - 1, 1)[0] === firstLastByte,
	'the old ArrayBuffer is no longer readable',
);
check(
	typeof new Uint8Array(grownBuffer, grownBuffer.byteLength - 1, 1)[0] === 'number',
	'the grown ArrayBuffer last usable byte is not readable',
);
expectThrows(() => new Uint8Array(grownBuffer, grownBuffer.byteLength, 1), 'RangeError');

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
