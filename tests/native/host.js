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

for (const name of [
	'storageGetItem',
	'storageSetItem',
	'storageRemoveItem',
	'storageClear',
	'storageKeys',
]) {
	check(typeof hostHooks[name] === 'function', `__null3dHost.${name} is not a function`);
}
check(
	hostHooks.storageGetItem('local', 'missing') === null,
	'a missing local item did not read null',
);
hostHooks.storageSetItem('local', 'note', 'value');
check(hostHooks.storageGetItem('local', 'note') === 'value', 'the local item did not read back');
hostHooks.storageSetItem('session', 'note', 'tab');
check(JSON.stringify(hostHooks.storageKeys('local')) === '["note"]', 'local keys differ');
check(JSON.stringify(hostHooks.storageKeys('session')) === '["note"]', 'session keys differ');
hostHooks.storageRemoveItem('local', 'note');
check(hostHooks.storageGetItem('local', 'note') === null, 'the removed local item stayed');
hostHooks.storageClear('session');
check(hostHooks.storageGetItem('session', 'note') === null, 'the cleared session item stayed');
expectThrows(() => hostHooks.storageSetItem('other', 'note', 'value'), 'native storage');
expectThrows(() => hostHooks.storageGetItem('local', 1), 'expected a string');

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

function expectThrow(call, type, text) {
	let thrown = null;
	try {
		call();
	} catch (error) {
		thrown = error;
	}
	check(thrown !== null, `expected an error${text ? ` with "${text}"` : ''}`);
	if (type) check(thrown instanceof type, `expected ${type.name}, got ${thrown}`);
	if (text) {
		const message = String(thrown?.message ? thrown.message : thrown);
		check(message.includes(text), `expected error with "${text}", got "${message}"`);
	}
	return thrown;
}

function expectRejects(promise, text) {
	return promise.then(
		() => {
			throw new Error(`expected rejection${text ? ` with "${text}"` : ''}`);
		},
		(error) => {
			if (text) {
				const message = String(error?.message ? error.message : error);
				check(message.includes(text), `expected rejection with "${text}", got "${message}"`);
			}
			return error;
		},
	);
}

/** A WAV file of one channel at 16 bits with `quiet` silent samples at either end of a square wave. */
function squareWav(sampleRate, frames, quiet) {
	const data = new DataView(new ArrayBuffer(44 + frames * 2));
	const text = (at, value) => {
		for (let i = 0; i < value.length; i++) data.setUint8(at + i, value.charCodeAt(i));
	};
	text(0, 'RIFF');
	data.setUint32(4, 36 + frames * 2, true);
	text(8, 'WAVEfmt ');
	data.setUint32(16, 16, true);
	data.setUint16(20, 1, true);
	data.setUint16(22, 1, true);
	data.setUint32(24, sampleRate, true);
	data.setUint32(28, sampleRate * 2, true);
	data.setUint16(32, 2, true);
	data.setUint16(34, 16, true);
	text(36, 'data');
	data.setUint32(40, frames * 2, true);
	for (let i = quiet; i < frames - quiet; i++)
		data.setInt16(44 + i * 2, (i >> 5) & 1 ? 16000 : -16000, true);
	return data.buffer;
}

/** Plays a sound through the host's mixer hooks, on an output that takes samples in real time. */
async function runSoundHookTests(host, waitFor) {
	const audio = host.audio;
	expectThrow(() => audio.copy(new Float32Array(1)), Error, 'not open');
	expectThrow(() => audio.decode(new ArrayBuffer(4)), Error, 'not open');
	check(audio.stats().running === false, 'the sound output runs before it opens');
	audio.start();
	check(audio.stats().running === true, 'the sound output did not open');

	// The sound add-on's table for one emitter.
	const layout = {
		capacity: 1,
		frame: 0,
		volume: 1,
		listenerAt: 4,
		listenerTurn: 7,
		places: 12,
		levels: 15,
		rates: 16,
		tones: 17,
		length: 18,
	};
	const table = new Float32Array(layout.length);
	const frame = new Int32Array(table.buffer, 0, 1);
	const turn = layout.listenerTurn + 3;
	for (const at of [layout.volume, turn, layout.levels, layout.rates, layout.tones]) table[at] = 1;
	const step = () => {
		frame[0]++;
		return audio.copy(table);
	};
	expectThrow(() => audio.table({ ...layout, length: 4 }), Error, 'does not fit');
	expectThrow(() => audio.table({ capacity: 1 }), TypeError, 'frame');
	audio.table(layout);
	expectThrow(() => audio.copy(new Float64Array(layout.length)), Error, 'Float32Array');
	check(step() === true, 'the mixer refused the first copy of the table');
	globalThis.__soundStep = step;
	globalThis.__soundLevel = (level) => {
		table[layout.levels] = level;
	};

	await expectRejects(audio.decode(new Uint8Array([1, 2, 3, 4]).buffer), 'no audio decoder');
	const file = squareWav(24000, 12000, 240);
	const clip = await audio.decode(file);
	check(file.byteLength === 24044, "a decode took the caller's bytes");
	check(clip.frames === 24000 && clip.sampleRate === 48000, `a clip of ${clip.frames} frames`);
	check(
		Math.abs(clip.start - 0.01) < 0.001 && Math.abs(clip.end - 0.49) < 0.001,
		`the sound of the clip runs from ${clip.start} to ${clip.end}`,
	);

	// The ear filters come from a thread of their own, while sounds play on.
	check(audio.stats().hrtf === false, 'a new output already uses the ear filters');
	audio.panning(true);
	await waitFor(() => step() && audio.stats().hrtf, 'the ear filters');
	audio.panning(false);
	check(step() && !audio.stats().hrtf, 'the ear filters stayed after the plain panning came back');
	audio.panning(true);
	check(audio.stats().hrtf, 'the ear filters did not come back at once');

	expectThrow(() => audio.add(1, 0, 0, 1, false, 0, 0, false, [32]), Error, 'voice');
	audio.add(1, 0, 0, 1, false, 0, 0, false, [0]);
	expectThrow(() => audio.loop(0, 99, 0, 1, 0), Error, 'does not exist');
	audio.stats();
	audio.loop(0, clip.clip, clip.start, clip.end, 0);
	let heard = { peak: 0 };
	await waitFor(() => {
		step();
		heard = audio.stats();
		return heard.peak > 0.3;
	}, 'the loop through the mixer');
	check(heard.frames > heard.silentFrames && heard.underruns === 0, 'the loop has no sound');

	// The output stops with the sketch's frames, and starts again when they move.
	await waitFor(() => !audio.stats().running, 'the end of the output after the last frame');
	check(audio.copy(table) === false, 'a copy of the same frame started the output');
	check(step() === true && audio.stats().running, 'a moved frame did not start the output');
	await waitFor(() => {
		step();
		return audio.stats().peak > 0.3;
	}, 'the loop after the restart');

	check(audio.fade(0) === false, 'a loop faded as a shot');
	audio.add(2, 2, 0, 1, false, 0, 0, false, [1]);
	audio.shot(1, clip.clip, clip.start, clip.end, 0.02);
	check(audio.fade(1) === true, 'a shot did not fade');
	audio.remove(2);
	audio.free(1);
	await waitFor(() => !audio.fade(1), 'the end of a shot whose voice was freed');
}

async function runHostHookTests() {
	const host = globalThis.__null3dHost;
	const delay = (ms) => new Promise((resolve) => host.setTimeout(resolve, ms));
	const waitFor = (predicate, label, timeoutMs = 4000) => {
		const start = host.now();
		return new Promise((resolve, reject) => {
			const step = () => {
				let value;
				try {
					value = predicate();
				} catch (error) {
					reject(error);
					return;
				}
				if (value) {
					resolve(value);
					return;
				}
				if (host.now() - start > timeoutMs) {
					reject(new Error(`${label} timed out`));
					return;
				}
				host.setTimeout(step, 5);
			};
			step();
		});
	};
	const throwUncaught = async (marker, frame) => {
		let settled = false;
		host.setTimeout(() => {
			host.setTimeout(() => {
				settled = true;
			}, 0);
			throw `${marker}\n${frame}`;
		}, 0);
		await waitFor(() => settled, `uncaught report for ${marker}`);
	};
	const fnv32 = (bytes) => {
		let hash = 0x811c9dc5;
		for (let i = 0; i < bytes.length; i++) {
			hash ^= bytes[i];
			hash = Math.imul(hash, 0x01000193) >>> 0;
		}
		return (hash >>> 0).toString(16).padStart(8, '0');
	};
	const hexBytes = (hex) => {
		const bytes = new Uint8Array(hex.length / 2);
		for (let i = 0; i < bytes.length; i++)
			bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
		return bytes;
	};
	const expectOwnedBuffer = (buffer, length, label) => {
		check(
			buffer instanceof ArrayBuffer && buffer.byteLength === length,
			`${label} did not return ${length} bytes`,
		);
		const moved = buffer.transfer();
		check(
			buffer.byteLength === 0 && moved.byteLength === length,
			`${label} did not transfer its output`,
		);
	};
	const paddedView = (Ctor, source, offset = 2) => {
		const storage = new Ctor(source.length + offset + 1);
		storage.set(source, offset);
		return { view: storage.subarray(offset, offset + source.length), storage };
	};
	const decoderGrid = (n) => {
		const row = n + 1;
		const vertices = row * row;
		const positions = new Float32Array(vertices * 3);
		const attributes = new Float32Array(vertices * 5);
		for (let y = 0; y <= n; y++)
			for (let x = 0; x <= n; x++) {
				const v = y * row + x;
				const u = x / n;
				const w = y / n;
				positions.set([u, ((x * 7 + y * 13) % 11) / 55, w], v * 3);
				attributes.set([u, w, x / n, y / n, ((x + y) % 3) / 3], v * 5);
			}
		const indices = new Uint32Array(n * n * 6);
		for (let y = 0; y < n; y++)
			for (let x = 0; x < n; x++) {
				const [a, b] = [y * row + x, (y + 1) * row + x];
				indices.set([a, b, a + 1, a + 1, b, b + 1], (y * n + x) * 6);
			}
		const weights = new Float32Array([1, 0.5]);
		const lock = new Uint8Array(vertices);
		for (let v = 0; v < vertices; v += 5) lock[v] = 1;
		return { positions, attributes, indices, weights, lock };
	};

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
		'meshoptDecode',
		'meshoptSimplify',
		'meshoptCacheOrder',
		'meshoptBuildMeshlets',
		'ktx2Transcode',
		'heapBytes',
		'zlibInflate',
		'zlibDeflate',
		'blobUrlCreate',
		'blobUrlRevoke',
		'blobUrlRead',
		'startWorker',
		'postToWorker',
		'terminateWorker',
		'broadcastOpen',
		'broadcastPost',
		'broadcastClose',
	]) {
		check(typeof host[name] === 'function', `__null3dHost.${name} is not a function`);
	}
	check(host.postToMain === undefined, 'the main host has postToMain');
	check(host.setWorkerMessageHandler === undefined, 'the main host has setWorkerMessageHandler');
	check(host.heapBytes() === 0, 'heapBytes did not return zero');
	check(host.saves && typeof host.saves === 'object', 'the saved-games hooks are missing');
	for (const name of ['get', 'set', 'delete', 'names'])
		check(typeof host.saves[name] === 'function', `__null3dHost.saves.${name} is not a function`);
	check((await host.saves.get('game', 'missing')) === undefined, 'a missing saved value read back');
	await host.saves.set('game', 'text', 'level 3 \u{1F3AE}');
	check((await host.saves.get('game', 'text')) === 'level 3 \u{1F3AE}', 'saved text differs');
	await host.saves.set('game', 'empty', '');
	check((await host.saves.get('game', 'empty')) === '', 'empty saved text differs');
	const savedBytes = new Uint8Array([0, 1, 2, 255]);
	await host.saves.set('game', 'bytes', savedBytes.buffer);
	const readBytes = await host.saves.get('game', 'bytes');
	check(
		readBytes instanceof ArrayBuffer &&
			new Uint8Array(readBytes).every((byte, i) => byte === savedBytes[i]) &&
			readBytes.byteLength === savedBytes.length,
		'saved bytes differ',
	);
	check(
		JSON.stringify(await host.saves.names('game')) === '["bytes","empty","text"]',
		'saved names differ',
	);
	await host.saves.delete('game', 'text');
	check((await host.saves.get('game', 'text')) === undefined, 'a deleted saved value stayed');
	await host.saves.delete('game', 'text');
	await host.saves.set('game', 'bytes', new ArrayBuffer(0));
	const emptyBytes = await host.saves.get('game', 'bytes');
	check(
		emptyBytes instanceof ArrayBuffer && emptyBytes.byteLength === 0,
		'empty saved bytes differ',
	);
	let totalFault;
	try {
		await host.saves.set('game', 'big', new ArrayBuffer((4 << 20) + 1));
	} catch (error) {
		totalFault = error.fault;
	}
	check(totalFault === 'total', `a value past its limit gave fault ${totalFault}`);
	check((await host.saves.get('game', 'big')) === undefined, 'a refused saved value stayed');

	const firstNow = host.now();
	check(typeof firstNow === 'number' && Number.isFinite(firstNow), 'now() is not a number');
	await delay(15);
	const secondNow = host.now();
	check(secondNow >= firstNow && secondNow - firstNow >= 5, 'now() did not advance');

	host.log('info', 'host hook log test');
	expectThrow(() => host.log('verbose', 'x'), TypeError, 'log level');
	expectThrow(() => host.log(42, 'x'), TypeError);

	// An uncaught callback exception reaches the JavaScript log hook, where a page bootstrap can
	// map its stack locations before the native host writes the line to the platform log.
	{
		const seen = [];
		const originalLog = host.log;
		const marker = 'uncaught host log mapping test';
		const rawFrame = 'frame@remap-fixture.js:12:34';
		const mappedFrame = 'frame@src/remap-fixture.ts:5:6';
		host.log = (level, message) => {
			const text = String(message);
			seen.push([level, text]);
			originalLog.call(host, level, text.replace(rawFrame, mappedFrame));
		};
		try {
			host.setTimeout(() => {
				throw `${marker}\n${rawFrame}`;
			}, 0);
			await waitFor(() => seen.length > 0, 'uncaught exception log hook');
			const entry = seen[0];
			check(entry !== undefined && entry[0] === 'error', 'uncaught log level is not error');
			check(
				entry[1].includes(marker) && entry[1].includes(rawFrame),
				`uncaught log did not reach the hook with its stack: ${entry[1]}`,
			);
		} finally {
			host.log = originalLog;
		}
	}

	// When the hook cannot report the exception, the native host writes the raw text instead.
	{
		const originalLog = host.log;
		try {
			delete host.log;
			check(host.log === undefined, 'the host log hook was not removed');
			await throwUncaught(
				'uncaught missing log hook fallback test',
				'missing-log@remap-fixture.js:1:1',
			);
			host.log = 42;
			await throwUncaught(
				'uncaught non-callable hook fallback test',
				'noncallable@remap-fixture.js:2:2',
			);
			host.log = () => {
				throw new Error('hook failed before logging');
			};
			await throwUncaught('uncaught throwing hook fallback test', 'throwing@remap-fixture.js:3:3');
		} finally {
			host.log = originalLog;
		}
	}
	{
		const originalHost = globalThis.__null3dHost;
		try {
			delete globalThis.__null3dHost;
			await throwUncaught(
				'uncaught missing host hook fallback test',
				'missing-host@remap-fixture.js:4:4',
			);
		} finally {
			globalThis.__null3dHost = originalHost;
		}
	}

	// A wrapper that logs the mapped line and then throws must not also trigger the raw fallback.
	{
		const originalLog = host.log;
		host.log = (level, message) => {
			const text = String(message);
			originalLog.call(
				host,
				level,
				text.replace('after@remap-fixture.js:5:5', 'after@src/remap-fixture.ts:6:6'),
			);
			throw new Error('hook failed after logging');
		};
		try {
			await throwUncaught('uncaught logging then throwing hook test', 'after@remap-fixture.js:5:5');
		} finally {
			host.log = originalLog;
		}
	}

	const encoded = new Uint8Array(host.utf8Encode('Aé😀'));
	check(
		Array.from(encoded).join(',') === '65,195,169,240,159,152,128',
		`utf8Encode wrote ${Array.from(encoded).join(',')}`,
	);
	check(
		Array.from(new Uint8Array(host.utf8Encode('\ud800'))).join(',') === '239,191,189',
		'utf8Encode did not replace a lone surrogate',
	);
	check(new Uint8Array(host.utf8Encode()).length === 0, 'utf8Encode() was not empty');
	const decoded = host.utf8Decode(encoded.buffer);
	check(decoded === 'Aé😀', `utf8Decode returned ${JSON.stringify(decoded)}`);
	check(host.utf8Decode(new ArrayBuffer(0)) === '', 'utf8Decode of empty bytes was not empty');
	check(
		host.utf8Decode(new Uint8Array([0xe2, 0x82]).buffer) === '�',
		'utf8Decode did not replace a cut sequence once',
	);
	check(
		host.utf8Decode(new Uint8Array([0xe2, 0x28, 0xa1]).buffer) === '�(�',
		'utf8Decode mishandled an invalid continuation',
	);
	expectThrow(() => host.utf8Decode(new Uint8Array([0xff]).buffer, true), TypeError, 'UTF-8');
	expectThrow(() => host.utf8Decode('nope'), TypeError);
	check(
		host.utf8Decode(new Uint8Array([1]).buffer, true) === '\u0001',
		'fatal decode rejected valid bytes',
	);
	check(
		host.utf8Decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]).buffer) === 'A',
		'utf8Decode did not strip a leading UTF-8 BOM',
	);
	check(
		host.utf8Decode(new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x41]).buffer) ===
			'\ufeffA',
		'utf8Decode stripped more than one leading BOM',
	);
	expectThrow(
		() => host.utf8Decode(new Uint8Array([0xef, 0xbb, 0xbf, 0xff]).buffer, true),
		TypeError,
		'UTF-8',
	);
	const ordinaryBuffer = new Uint8Array([1, 2, 3, 4]).buffer;
	const movedBuffer = ordinaryBuffer.transfer();
	check(
		ordinaryBuffer.byteLength === 0 && movedBuffer.byteLength === 4,
		'ArrayBuffer transfer no longer works for ordinary buffers',
	);

	const facts = host.deviceFacts();
	check(facts && typeof facts === 'object', 'deviceFacts returned no object');
	check(facts.userAgent === 'null3D-test/1', `userAgent is ${facts.userAgent}`);
	check(facts.hardwareConcurrency === 3, `hardwareConcurrency is ${facts.hardwareConcurrency}`);
	check(facts.deviceMemory === 6, `deviceMemory is ${facts.deviceMemory}`);
	check(facts.devicePixelRatio === 2, `devicePixelRatio is ${facts.devicePixelRatio}`);
	check(facts.screenWidth === 800 && facts.screenHeight === 600, 'screen size differs');
	check(
		facts.locationHref === 'https://appassets.androidplatform.net/',
		`locationHref is ${facts.locationHref}`,
	);
	check(facts.crossOriginIsolated === true, 'crossOriginIsolated is not true');
	check(facts.pointerCoarse === true, 'pointerCoarse differs');
	check(facts.prefersReducedMotion === true, 'prefersReducedMotion differs');
	check(facts.colorScheme === 'dark', 'colorScheme differs');

	const assetName = globalThis.__testAssetName;
	const whole = host.readAsset(assetName);
	check(
		whole instanceof ArrayBuffer && whole.byteLength > 100,
		'readAsset returned no script bytes',
	);
	const wholeBytes = new Uint8Array(whole);
	const piece = new Uint8Array(host.readAssetRange(assetName, 10, 24));
	check(piece.length === 24, `readAssetRange returned ${piece.length} bytes`);
	for (let i = 0; i < piece.length; i++) {
		check(piece[i] === wholeBytes[10 + i], `readAssetRange differs at ${i}`);
	}
	check(
		host.readAssetRange(assetName, wholeBytes.length, 8).byteLength === 0,
		'readAssetRange at the exact end was not empty',
	);
	expectThrow(() => host.readAsset('missing-asset.js'), Error, 'missing-asset.js');
	expectThrow(() => host.readAsset('../escape.js'), Error, 'cannot leave the asset root');
	expectThrow(() => host.readAsset('../native/host.js'), Error, 'cannot leave the asset root');
	expectThrow(
		() => host.readAsset('nested/../../native/host.js'),
		Error,
		'cannot leave the asset root',
	);
	expectThrow(
		() => host.readAssetRange('../native/host.js', 0, 4),
		Error,
		'cannot leave the asset root',
	);
	const schemeError = expectThrow(
		() => host.readAsset('https://example.com/file.js'),
		Error,
		'not available in the app assets',
	);
	check(
		schemeError.message.includes('https://example.com/file.js'),
		'the URL scheme error did not name the URL',
	);
	for (const scheme of ['data:text/plain,hello', 'file:///tmp/asset.js', 'javascript:alert(1)']) {
		expectThrow(() => host.readAsset(scheme), Error, 'not available in the app assets');
	}
	expectThrow(
		() => host.readAssetRange('https://example.com/file.js', 0, 1),
		Error,
		'not available in the app assets',
	);
	expectThrow(() => host.readAsset('dir/name:part.js'), Error, 'cannot open asset');
	expectThrow(() => host.readAssetRange(assetName, -1, 1), Error, 'non-negative');
	expectThrow(() => host.readAssetRange(assetName, 0, -1), Error, 'non-negative');
	expectThrow(
		() => host.readAssetRange(assetName, wholeBytes.length + 1, 1),
		Error,
		'past the end',
	);

	const zlibText = 'null3D unpacks this text on the native host.\n';
	const textOf = (buffer) => host.utf8Decode(buffer);
	const gzipBytes = hexBytes(
		'1f8b0800000000000213cb2bcdc931765128cd2b484cce2e5628c9c80412a915250af979404eaa425e62496659aa42467e71891e1700b6c2c5482d000000',
	);
	const deflateBytes = hexBytes(
		'789ccb2bcdc931765128cd2b484cce2e5628c9c80412a915250af979404eaa425e62496659aa42467e71891e17007b9a1020',
	);
	check(textOf(host.zlibInflate('gzip', gzipBytes, 1000)) === zlibText, 'zlibInflate misread gzip');
	check(
		textOf(host.zlibInflate('deflate', deflateBytes, 1000)) === zlibText,
		'zlibInflate misread deflate',
	);
	check(
		textOf(host.zlibInflate('gzip', gzipBytes, 6)) === 'null3D',
		'zlibInflate did not stop at its limit',
	);
	const zlibPlain = new Uint8Array(100000);
	for (let i = 0; i < zlibPlain.length; i++) zlibPlain[i] = (i * 7 + (i >> 9)) & 255;
	for (const format of ['gzip', 'deflate', 'deflate-raw']) {
		const packed = host.zlibDeflate(format, zlibPlain);
		check(packed instanceof ArrayBuffer && packed.byteLength > 0, `zlibDeflate wrote no ${format}`);
		const unpacked = new Uint8Array(host.zlibInflate(format, packed, zlibPlain.length + 1));
		check(
			unpacked.length === zlibPlain.length && unpacked.every((value, i) => value === zlibPlain[i]),
			`zlibInflate did not undo zlibDeflate for ${format}`,
		);
	}
	expectThrow(
		() => host.zlibInflate('gzip', gzipBytes.subarray(0, 20), 1000),
		Error,
		'ends before its end',
	);
	const trailing = new Uint8Array(gzipBytes.length + 3);
	trailing.set(gzipBytes);
	expectThrow(() => host.zlibInflate('gzip', trailing, 1000), Error, 'bytes follow');
	expectThrow(() => host.zlibInflate('gzip', deflateBytes, 1000), Error, '');
	expectThrow(() => host.zlibInflate('zstd', gzipBytes, 1000), TypeError, 'does not support');
	expectThrow(() => host.zlibDeflate('zstd', zlibPlain), TypeError, 'does not support');
	expectThrow(() => host.zlibInflate('gzip', gzipBytes, -1), TypeError, 'non-negative');

	const decoderMesh = decoderGrid(4);
	const encodedMeshopt = hexBytes(
		'a000000700ffff8080ffffff8080ffffff8080ffffffc000ffff8080ffffff808005383e0f837c7d7c7d7c7de0f800007c7d7c07006f8cfcfb098284fa0000116f8cfcfbff0fc000098284fa116f8c0700a630797af1c3c37700001ca630797aff0fc000f1c3c3771ca630070004ba49b56a26d94bffffd804ba49b5ffffc0006a26d94bffffd804ba05364977d97c04797c25df400004797c00000500300c03ffff8000c000008001003008007c0000000000000000000000000000000000000000000000000000000000000000',
	);
	const decodedMeshopt = host.meshoptDecode(encodedMeshopt, 25, 12, 'ATTRIBUTES', 'NONE');
	check(
		decodedMeshopt instanceof ArrayBuffer && decodedMeshopt.byteLength === 300,
		'meshoptDecode returned a wrong buffer',
	);
	check(fnv32(new Uint8Array(decodedMeshopt)) === 'e53ec58b', 'meshoptDecode decoded wrong bytes');
	check(
		fnv32(new Uint8Array(host.meshoptDecode(encodedMeshopt, 25, 12, 'ATTRIBUTES'))) === 'e53ec58b',
		'meshoptDecode without a filter decoded wrong bytes',
	);
	const paddedMeshopt = new Uint8Array(encodedMeshopt.length + 8);
	paddedMeshopt.set(encodedMeshopt, 3);
	const meshoptView = paddedMeshopt.subarray(3, 3 + encodedMeshopt.length);
	const decodedView = host.meshoptDecode(meshoptView, 25, 12, 'ATTRIBUTES', 'NONE');
	check(
		fnv32(new Uint8Array(decodedView)) === 'e53ec58b',
		'meshoptDecode on a sliced view decoded wrong bytes',
	);
	const paddedMeshoptBuffer = paddedMeshopt.buffer;
	paddedMeshoptBuffer.transfer();
	check(paddedMeshoptBuffer.byteLength === 0, 'meshoptDecode input buffer became undetachable');
	expectThrow(
		() => host.meshoptDecode(encodedMeshopt, 25, 12, 'BOGUS'),
		Error,
		'Unknown meshopt mode',
	);
	expectThrow(
		() => host.meshoptDecode(encodedMeshopt, 25, 12, 'ATTRIBUTES', 'BOGUS'),
		Error,
		'Unknown meshopt filter',
	);
	expectThrow(
		() => host.meshoptDecode(new Uint8Array([1, 2, 3, 4]), 4, 4, 'ATTRIBUTES', 'NONE'),
		Error,
		'Malformed buffer data',
	);
	expectThrow(() => host.meshoptDecode('nope', 25, 12, 'ATTRIBUTES'), TypeError);
	expectThrow(() => host.meshoptDecode(encodedMeshopt, -1, 12, 'ATTRIBUTES'), TypeError);
	expectOwnedBuffer(decodedMeshopt, 300, 'meshoptDecode output');
	for (const bad of [null, true, '25', [25], undefined]) {
		expectThrow(() => host.meshoptDecode(encodedMeshopt, bad, 12, 'ATTRIBUTES'), TypeError);
	}
	expectThrow(() => host.meshoptDecode(encodedMeshopt, 25, true, 'ATTRIBUTES'), TypeError);
	expectThrow(() => host.meshoptDecode(encodedMeshopt, 25, 12, 5), TypeError);
	expectThrow(() => host.meshoptDecode(encodedMeshopt, 25, 12, 'ATTRIBUTES', 5), TypeError);
	const decodeCases = [
		{
			label: 'triangles 16-bit',
			source: 'e1fe1efffef004f1020226007687566778a9866589689801690000',
			count: 12,
			stride: 2,
			mode: 'TRIANGLES',
			filter: 'NONE',
			expected: '000002000100010002000300040005000300020004000000',
		},
		{
			label: 'indices 32-bit',
			source: 'd10008020806040804060a080808040604060c00000000',
			count: 18,
			stride: 4,
			mode: 'INDICES',
			filter: 'NONE',
			expected:
				'000000000200000001000000030000000100000002000000040000000500000003000000000000000200000004000000060000000700000005000000060000000400000007000000',
		},
		{
			label: 'octahedral filter',
			source:
				'a00133000000fd5400013f000000fefd5400000000000000000000000000000000000000000000000000000000007f0000007f000000',
			count: 4,
			stride: 8,
			mode: 'ATTRIBUTES',
			filter: 'OCTAHEDRAL',
			expected: 'ff7f0000000000000000ff7f0000000000000000ff7f0000504950490f4b0000',
		},
		{
			label: 'quaternion filter',
			source:
				'a00118000000013c0000000e0d0106000000010f0000000e0d010100000001030000000e011500000000000000000000000000000000000000000000000000000000000000000000ff07',
			count: 4,
			stride: 8,
			mode: 'ATTRIBUTES',
			filter: 'QUATERNION',
			expected: '000000000000ff7f00000000825a825a0000825a0000825a825a00000000825a',
		},
		{
			label: 'exponential filter',
			source:
				'a0010f000000403f0000012200000000000000000000000000000000000000000000000000000000000000400000fa',
			count: 4,
			stride: 4,
			mode: 'ATTRIBUTES',
			filter: 'EXPONENTIAL',
			expected: '0000803f000000400000404000008040',
		},
		{
			label: 'color filter',
			source:
				'a0013f0000007e7d4c013f000000fdfdfe013f000000838280013f0000007d3f7e00000000000000000000000000000000000000000000000000000000407fc1ff',
			count: 4,
			stride: 4,
			mode: 'ATTRIBUTES',
			filter: 'COLOR',
			expected: 'fe0100ff00fe00800100ff40666666bf',
		},
	];
	for (const item of decodeCases) {
		const source = hexBytes(item.source);
		const expected = hexBytes(item.expected);
		const output = host.meshoptDecode(source, item.count, item.stride, item.mode, item.filter);
		check(
			output instanceof ArrayBuffer && output.byteLength === expected.length,
			`meshoptDecode ${item.label} returned a wrong buffer`,
		);
		const actual = new Uint8Array(output);
		for (let i = 0; i < expected.length; i++) {
			check(
				actual[i] === expected[i],
				`meshoptDecode ${item.label} differs at byte ${i}: ${actual[i]} not ${expected[i]}`,
			);
		}
		expectOwnedBuffer(output, expected.length, `meshoptDecode ${item.label} output`);
	}

	const simplified = host.meshoptSimplify(
		decoderMesh.indices,
		decoderMesh.positions,
		3,
		decoderMesh.attributes,
		5,
		decoderMesh.weights,
		decoderMesh.lock,
		30,
		0.5,
		1,
	);
	check(
		simplified && simplified.indices instanceof ArrayBuffer,
		'meshoptSimplify returned no indices buffer',
	);
	check(
		simplified.indices.byteLength === 168 &&
			fnv32(new Uint8Array(simplified.indices)) === 'fea9ab3d',
		'meshoptSimplify wrote wrong indices',
	);
	check(
		Math.abs(simplified.error - 0.11942309141159058) < 1e-6,
		`meshoptSimplify returned error ${simplified.error}`,
	);
	expectOwnedBuffer(simplified.indices, 168, 'meshoptSimplify output');
	const simplifiedNoLock = host.meshoptSimplify(
		decoderMesh.indices,
		decoderMesh.positions,
		3,
		decoderMesh.attributes,
		5,
		decoderMesh.weights,
		null,
		30,
		0.5,
		0,
	);
	check(
		simplifiedNoLock.indices.byteLength === 120 &&
			fnv32(new Uint8Array(simplifiedNoLock.indices)) === '7cee915f',
		'meshoptSimplify without a lock wrote wrong indices',
	);
	check(
		Math.abs(simplifiedNoLock.error - 0.1325262039899826) < 1e-6,
		`meshoptSimplify without a lock returned error ${simplifiedNoLock.error}`,
	);
	expectOwnedBuffer(simplifiedNoLock.indices, 120, 'meshoptSimplify without a lock output');
	const paddedIndices = new Uint32Array(decoderMesh.indices.length + 4);
	paddedIndices.set(decoderMesh.indices, 2);
	const indicesView = paddedIndices.subarray(2, 2 + decoderMesh.indices.length);
	const simplifiedView = host.meshoptSimplify(
		indicesView,
		decoderMesh.positions,
		3,
		decoderMesh.attributes,
		5,
		decoderMesh.weights,
		null,
		30,
		0.5,
		0,
	);
	check(
		fnv32(new Uint8Array(simplifiedView.indices)) === '7cee915f',
		'meshoptSimplify on a sliced view wrote wrong indices',
	);
	expectOwnedBuffer(simplifiedView.indices, 120, 'meshoptSimplify sliced-view output');
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices.subarray(0, 4),
				decoderMesh.positions,
				3,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				3,
				0.5,
				0,
			),
		Error,
		'multiple of three',
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				999,
				0.5,
				0,
			),
		Error,
		'target index count',
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				new Float32Array(0),
				5,
				decoderMesh.weights,
				null,
				30,
				0.5,
				0,
			),
		Error,
		'attributes are missing',
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				new Float32Array(decoderMesh.attributes.length - 1),
				5,
				decoderMesh.weights,
				null,
				30,
				0.5,
				0,
			),
		Error,
		'vertex stride',
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				new Uint8Array(5),
				30,
				0.5,
				0,
			),
		Error,
		'vertex lock',
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				0,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				30,
				0.5,
				0,
			),
		Error,
		'position stride',
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				'nope',
				decoderMesh.positions,
				3,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				30,
				0.5,
				0,
			),
		TypeError,
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				'3',
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				30,
				0.5,
				0,
			),
		TypeError,
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				30,
				'0.5',
				0,
			),
		TypeError,
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				decoderMesh.attributes,
				5,
				decoderMesh.weights,
				null,
				30,
				0.5,
				true,
			),
		TypeError,
	);
	expectThrow(
		() =>
			host.meshoptSimplify(
				decoderMesh.indices,
				decoderMesh.positions,
				3,
				new Float32Array(decoderMesh.attributes.length - 1),
				5,
				new Float32Array(0),
				null,
				30,
				0.5,
				0,
			),
		Error,
		'vertex stride',
	);

	const cacheOrdered = host.meshoptCacheOrder(decoderMesh.indices);
	check(
		cacheOrdered instanceof ArrayBuffer &&
			cacheOrdered.byteLength === 384 &&
			fnv32(new Uint8Array(cacheOrdered)) === '43f1464d',
		'meshoptCacheOrder wrote wrong indices',
	);
	const cacheOrderedView = host.meshoptCacheOrder(indicesView);
	check(
		fnv32(new Uint8Array(cacheOrderedView)) === '43f1464d',
		'meshoptCacheOrder on a sliced view wrote wrong indices',
	);
	const paddedIndicesBuffer = paddedIndices.buffer;
	paddedIndicesBuffer.transfer();
	check(
		paddedIndicesBuffer.byteLength === 0,
		'meshoptSimplify or meshoptCacheOrder input buffer became undetachable',
	);
	expectOwnedBuffer(cacheOrdered, 384, 'meshoptCacheOrder output');
	expectOwnedBuffer(cacheOrderedView, 384, 'meshoptCacheOrder sliced-view output');
	const paddedCache = paddedView(Uint32Array, decoderMesh.indices, 3);
	const cacheFromView = host.meshoptCacheOrder(paddedCache.view);
	check(
		fnv32(new Uint8Array(cacheFromView)) === '43f1464d',
		'meshoptCacheOrder on a padded view wrote wrong indices',
	);
	const paddedCacheBuffer = paddedCache.storage.buffer;
	paddedCacheBuffer.transfer();
	check(paddedCacheBuffer.byteLength === 0, 'meshoptCacheOrder input buffer became undetachable');
	expectOwnedBuffer(cacheFromView, 384, 'meshoptCacheOrder padded-view output');
	const emptyCacheOrder = host.meshoptCacheOrder(new Uint32Array(0));
	check(
		emptyCacheOrder instanceof ArrayBuffer && emptyCacheOrder.byteLength === 0,
		'meshoptCacheOrder of no indices was not empty',
	);
	expectThrow(
		() => host.meshoptCacheOrder(decoderMesh.indices.subarray(0, 4)),
		Error,
		'multiple of three',
	);
	expectThrow(() => host.meshoptCacheOrder('bad'), TypeError);

	const meshlets = host.meshoptBuildMeshlets(
		decoderMesh.indices,
		decoderMesh.positions,
		3,
		6,
		2,
		8,
		0.25,
		0,
	);
	check(
		meshlets.meshlets instanceof ArrayBuffer &&
			meshlets.meshlets.byteLength === 128 &&
			fnv32(new Uint8Array(meshlets.meshlets)) === '7e0aaeb5',
		'meshoptBuildMeshlets wrote wrong meshlet records',
	);
	check(
		meshlets.vertices instanceof ArrayBuffer &&
			meshlets.vertices.byteLength === 192 &&
			fnv32(new Uint8Array(meshlets.vertices)) === 'e2ae541b',
		'meshoptBuildMeshlets wrote wrong meshlet vertices',
	);
	check(
		meshlets.triangles instanceof ArrayBuffer &&
			meshlets.triangles.byteLength === 96 &&
			fnv32(new Uint8Array(meshlets.triangles)) === '26f46988',
		'meshoptBuildMeshlets wrote wrong meshlet triangles',
	);
	expectOwnedBuffer(meshlets.meshlets, 128, 'meshoptBuildMeshlets meshlets output');
	expectOwnedBuffer(meshlets.vertices, 192, 'meshoptBuildMeshlets vertices output');
	expectOwnedBuffer(meshlets.triangles, 96, 'meshoptBuildMeshlets triangles output');
	const paddedMeshletIndices = paddedView(Uint32Array, decoderMesh.indices, 2);
	const paddedMeshletPositions = paddedView(Float32Array, decoderMesh.positions, 3);
	const meshletsFromViews = host.meshoptBuildMeshlets(
		paddedMeshletIndices.view,
		paddedMeshletPositions.view,
		3,
		6,
		2,
		8,
		0.25,
		0,
	);
	check(
		fnv32(new Uint8Array(meshletsFromViews.meshlets)) === '7e0aaeb5' &&
			fnv32(new Uint8Array(meshletsFromViews.vertices)) === 'e2ae541b' &&
			fnv32(new Uint8Array(meshletsFromViews.triangles)) === '26f46988',
		'meshoptBuildMeshlets on padded views wrote wrong data',
	);
	const paddedMeshletIndicesBuffer = paddedMeshletIndices.storage.buffer;
	const paddedMeshletPositionsBuffer = paddedMeshletPositions.storage.buffer;
	paddedMeshletIndicesBuffer.transfer();
	paddedMeshletPositionsBuffer.transfer();
	check(
		paddedMeshletIndicesBuffer.byteLength === 0 && paddedMeshletPositionsBuffer.byteLength === 0,
		'meshoptBuildMeshlets input buffer became undetachable',
	);
	const engineMeshlets = host.meshoptBuildMeshlets(
		decoderMesh.indices,
		decoderMesh.positions,
		3,
		256,
		128,
		128,
		0.25,
		0,
	);
	check(
		engineMeshlets.meshlets.byteLength === 16 &&
			fnv32(new Uint8Array(engineMeshlets.meshlets)) === 'c7a0c2dc' &&
			engineMeshlets.vertices.byteLength === 100 &&
			fnv32(new Uint8Array(engineMeshlets.vertices)) === '73d2974d' &&
			engineMeshlets.triangles.byteLength === 96 &&
			fnv32(new Uint8Array(engineMeshlets.triangles)) === 'c4eb4311',
		'meshoptBuildMeshlets with engine group sizes wrote wrong data',
	);
	const emptyMeshlets = host.meshoptBuildMeshlets(
		new Uint32Array(0),
		new Float32Array(0),
		3,
		6,
		2,
		8,
		0.25,
		0,
	);
	check(
		emptyMeshlets.meshlets.byteLength === 0 &&
			emptyMeshlets.vertices.byteLength === 0 &&
			emptyMeshlets.triangles.byteLength === 0,
		'meshoptBuildMeshlets of no triangles was not empty',
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 3, 2, 2, 8, 0.25, 0),
		Error,
		'maximum meshlet vertices',
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 3, 6, 0, 8, 0.25, 0),
		Error,
		'triangle range',
	);
	expectThrow(
		() => host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 3, 6, 2, 8, 1.5, 0),
		Error,
		'cone weight',
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 3, 6, 2, 8, 0.25, -1),
		Error,
		'split factor',
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 3, true, 2, 8, 0.25, 0),
		TypeError,
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 3, 6, 2, 8, '0.25', 0),
		TypeError,
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(
				decoderMesh.indices.subarray(0, 4),
				decoderMesh.positions,
				3,
				6,
				2,
				8,
				0.25,
				0,
			),
		Error,
		'multiple of three',
	);
	expectThrow(
		() =>
			host.meshoptBuildMeshlets(decoderMesh.indices, decoderMesh.positions, 2, 6, 2, 8, 0.25, 0),
		Error,
		'position stride',
	);

	const ktxFile = host.readAsset('fixtures/ktx2/quarters-etc1s.ktx2');
	check(
		ktxFile instanceof ArrayBuffer && ktxFile.byteLength === 966,
		'the KTX2 fixture did not read',
	);
	const ktxRgba = host.ktx2Transcode(ktxFile, {
		format: 'cTFRGBA32',
		levels: 7,
		layers: 1,
		maxSize: 4096,
	});
	check(
		ktxRgba instanceof ArrayBuffer && ktxRgba.byteLength === 21844,
		'ktx2Transcode returned a wrong RGBA8 buffer',
	);
	const ktxRgbaBytes = new Uint8Array(ktxRgba);
	check(fnv32(ktxRgbaBytes) === '556432a4', 'ktx2Transcode wrote wrong RGBA8 texels');
	check(
		ktxRgbaBytes[0] === 0x08 &&
			ktxRgbaBytes[1] === 0x10 &&
			ktxRgbaBytes[2] === 0x31 &&
			ktxRgbaBytes[3] === 0xff,
		'ktx2Transcode wrote wrong first texel bytes',
	);
	expectOwnedBuffer(ktxRgba, 21844, 'ktx2Transcode RGBA8 output');
	const ktxBc7 = host.ktx2Transcode(ktxFile, {
		format: 'cTFBC7_RGBA',
		levels: 0,
		layers: 0,
		maxSize: 4096,
	});
	check(
		ktxBc7.byteLength === 5488 && fnv32(new Uint8Array(ktxBc7)) === 'b1c5b92a',
		'ktx2Transcode wrote wrong BC7 blocks',
	);
	expectOwnedBuffer(ktxBc7, 5488, 'ktx2Transcode BC7 output');
	const ktxHdr = host.readAsset('fixtures/ktx2/quarters-hdr.ktx2');
	check(
		ktxHdr instanceof ArrayBuffer && ktxHdr.byteLength === 707,
		'the HDR KTX2 fixture did not read',
	);
	const ktxFormatCases = [
		{ file: ktxFile, format: 'cTFASTC_4x4_RGBA', length: 5488, fnv: '4e5bdbba' },
		{ file: ktxFile, format: 'cTFETC1_RGB', length: 2744, fnv: '8a1947ad' },
		{ file: ktxFile, format: 'cTFETC2_RGBA', length: 5488, fnv: '7114ad67' },
		{ file: ktxHdr, format: 'cTFBC6H', length: 5488, fnv: 'b07aea62' },
		{ file: ktxHdr, format: 'cTFRGB_9E5', length: 21844, fnv: 'e8e70879' },
	];
	for (const item of ktxFormatCases) {
		const output = host.ktx2Transcode(item.file, {
			format: item.format,
			levels: 0,
			layers: 0,
			maxSize: 4096,
		});
		check(
			output instanceof ArrayBuffer &&
				output.byteLength === item.length &&
				fnv32(new Uint8Array(output)) === item.fnv,
			`ktx2Transcode wrote wrong ${item.format} texels`,
		);
		expectOwnedBuffer(output, item.length, `ktx2Transcode ${item.format} output`);
	}
	const ktxLevel1 = host.ktx2Transcode(ktxFile, {
		format: 'cTFRGBA32',
		levels: 1,
		layers: 1,
		maxSize: 4096,
	});
	check(
		ktxLevel1.byteLength === 16384 && fnv32(new Uint8Array(ktxLevel1)) === 'a6012dc5',
		'ktx2Transcode wrote wrong first level texels',
	);
	expectOwnedBuffer(ktxLevel1, 16384, 'ktx2Transcode first-level output');
	const paddedKtx = new Uint8Array(ktxFile.byteLength + 7);
	paddedKtx.set(new Uint8Array(ktxFile), 5);
	const ktxView = paddedKtx.subarray(5, 5 + ktxFile.byteLength);
	const ktxFromView = host.ktx2Transcode(ktxView, {
		format: 'cTFRGBA32',
		levels: 1,
		layers: 1,
		maxSize: 4096,
	});
	check(
		fnv32(new Uint8Array(ktxFromView)) === 'a6012dc5',
		'ktx2Transcode on a sliced view wrote wrong texels',
	);
	expectOwnedBuffer(ktxFromView, 16384, 'ktx2Transcode sliced-view output');
	const paddedKtxBuffer = paddedKtx.buffer;
	paddedKtxBuffer.transfer();
	check(paddedKtxBuffer.byteLength === 0, 'ktx2Transcode input buffer became undetachable');
	const ktxProbe = host.readAsset('fixtures/ktx2/quarters-etc1s.ktx2');
	host.ktx2Transcode(ktxProbe, { format: 'cTFRGBA32', levels: 1, layers: 1, maxSize: 4096 });
	ktxProbe.transfer();
	check(ktxProbe.byteLength === 0, 'ktx2Transcode left its input buffer attached');
	expectThrow(
		() =>
			host.ktx2Transcode(ktxFile, {
				format: 'cTFRGBA32',
				levels: 7,
				layers: 1,
				maxSize: 32,
			}),
		Error,
		'64 x 64',
	);
	expectThrow(
		() => host.ktx2Transcode(ktxFile, { format: 'cTFBOGUS', maxSize: 4096 }),
		Error,
		'no KTX2 format',
	);
	expectThrow(
		() => host.ktx2Transcode(ktxFile, { format: 'cTFRGBA32', maxSize: 0 }),
		TypeError,
		'maxSize',
	);
	expectThrow(() => host.ktx2Transcode(ktxFile, { maxSize: 4096 }), TypeError);
	expectThrow(() => host.ktx2Transcode(ktxFile, null), TypeError);
	expectThrow(() => host.ktx2Transcode(new Uint8Array([1, 2, 3]), { format: 'cTFRGBA32' }), Error);
	expectThrow(
		() =>
			host.ktx2Transcode(ktxFile, {
				format: 'cTFRGBA32',
				levels: 8,
				layers: 1,
				maxSize: 4096,
			}),
		Error,
		'fewer mip levels',
	);
	expectThrow(
		() =>
			host.ktx2Transcode(ktxFile, {
				format: 'cTFRGBA32',
				levels: 7,
				layers: 2,
				maxSize: 4096,
			}),
		Error,
		'fewer layers',
	);
	const patchedKtx = new Uint8Array(ktxFile.slice(0));
	new DataView(patchedKtx.buffer).setUint32(32, 257, true);
	expectThrow(
		() => host.ktx2Transcode(patchedKtx, { format: 'cTFRGBA32', maxSize: 4096 }),
		Error,
		'257 layers, more than the 256',
	);
	for (const bad of ['7', true, null, [7]]) {
		expectThrow(
			() =>
				host.ktx2Transcode(ktxFile, {
					format: 'cTFRGBA32',
					levels: bad,
					layers: 1,
					maxSize: 4096,
				}),
			TypeError,
		);
	}
	expectThrow(
		() =>
			host.ktx2Transcode(ktxFile, {
				format: 'cTFRGBA32',
				levels: 1,
				layers: 1,
				maxSize: true,
			}),
		TypeError,
	);
	expectThrow(
		() => host.ktx2Transcode(ktxFile, { format: 5, levels: 1, layers: 1, maxSize: 4096 }),
		TypeError,
	);

	const microOrder = [];
	await new Promise((resolve) => {
		Promise.resolve().then(() => microOrder.push('p1'));
		host.queueMicrotask(() => microOrder.push('micro'));
		Promise.resolve().then(() => microOrder.push('p2'));
		host.queueMicrotask(resolve);
	});
	check(microOrder.join(',') === 'p1,micro,p2', `microtask order was ${microOrder.join(',')}`);

	const timerOrder = [];
	await new Promise((resolve) => {
		host.setTimeout(() => {
			timerOrder.push('t1');
			Promise.resolve().then(() => timerOrder.push('m1'));
		}, 0);
		host.setTimeout(() => {
			timerOrder.push('t2');
			resolve();
		}, 0);
	});
	check(timerOrder.join(',') === 't1,m1,t2', `timer order was ${timerOrder.join(',')}`);

	let cancelledFired = false;
	const cancelledId = host.setTimeout(() => {
		cancelledFired = true;
	}, 5);
	host.clearTimeout(cancelledId);
	await delay(30);
	check(!cancelledFired, 'clearTimeout did not cancel the timer');
	expectThrow(() => host.setTimeout(42, 0), TypeError);
	expectThrow(() => host.setInterval(42, 0), TypeError);

	const intervalTicks = [];
	await new Promise((resolve) => {
		let count = 0;
		const id = host.setInterval(() => {
			count += 1;
			intervalTicks.push(count);
			if (count === 3) {
				host.clearInterval(id);
				resolve();
			}
		}, 5);
	});
	await delay(25);
	check(intervalTicks.join(',') === '1,2,3', `interval ticks were ${intervalTicks.join(',')}`);

	const frameTimes = [];
	const frameIds = [];
	await new Promise((resolve) => {
		const onFrame = (time) => {
			frameTimes.push(time);
			if (frameTimes.length < 2) frameIds.push(host.requestFrame(onFrame));
			else resolve();
		};
		frameIds.push(host.requestFrame(onFrame));
	});
	check(
		frameTimes.length === 2 && typeof frameTimes[0] === 'number' && frameTimes[1] >= frameTimes[0],
		`frame times were ${frameTimes.join(',')}`,
	);
	check(
		frameIds.every((id) => typeof id === 'number' && id > 0),
		'frame ids were not positive numbers',
	);
	let cancelledFrame = false;
	const frameCancel = host.requestFrame(() => {
		cancelledFrame = true;
	});
	host.cancelFrame(frameCancel);
	await delay(50);
	check(!cancelledFrame, 'cancelFrame did not cancel the frame callback');
	const frameOrder = [];
	await new Promise((resolve) => {
		host.requestFrame(() => frameOrder.push(1));
		host.requestFrame(() => {
			frameOrder.push(2);
			resolve();
		});
	});
	check(frameOrder.join(',') === '1,2', `frame callback order was ${frameOrder.join(',')}`);
	expectThrow(() => host.requestFrame(42), TypeError);

	const decodeOptions = {
		premultiplyAlpha: 'premultiply',
		colorSpaceConversion: 'none',
		imageOrientation: 'flipY',
		resizeWidth: 2,
		resizeHeight: 1,
		resizeQuality: 'high',
	};
	const image1 = await host.decodeImage(new Uint8Array([1, 2, 3, 4]).buffer, decodeOptions);
	check(
		image1.width === 8 && image1.height === 4 && image1.format === 'rgba8',
		`decoded image 1 was ${image1.width}x${image1.height} ${image1.format}`,
	);
	check(image1.pixels instanceof ArrayBuffer, 'decoded pixels are not an ArrayBuffer');
	check(
		Array.from(new Uint8Array(image1.pixels)).join(',') === '9,8,7,6',
		'decoded pixels 1 differ',
	);
	const image2 = await host.decodeImage(new Uint8Array([5, 6, 7, 8]).buffer, {
		premultiplyAlpha: 'none',
		colorSpaceConversion: 'default',
		imageOrientation: 'from-image',
		resizeQuality: 'low',
	});
	check(image2.format === 'rgba8-srgb', `decoded image 2 format is ${image2.format}`);
	const image3 = await host.decodeImage(new Uint8Array([9, 10, 11, 12]).buffer, {
		premultiplyAlpha: 'none',
		colorSpaceConversion: 'default',
		imageOrientation: 'from-image',
		resizeQuality: 'medium',
	});
	check(image3.format === 'bgra8', `decoded image 3 format is ${image3.format}`);
	await expectRejects(
		host.decodeImage(new Uint8Array([255]).buffer, {
			premultiplyAlpha: 'none',
			colorSpaceConversion: 'default',
			imageOrientation: 'from-image',
			resizeQuality: 'low',
		}),
		'decoder rejected the bytes',
	);
	expectThrow(
		() =>
			host.decodeImage(new ArrayBuffer(0), {
				premultiplyAlpha: 'bad',
				colorSpaceConversion: 'default',
				imageOrientation: 'from-image',
				resizeQuality: 'low',
			}),
		TypeError,
		'premultiplyAlpha',
	);
	expectThrow(() => host.decodeImage('not bytes', decodeOptions), TypeError);

	const patternPixels = [
		[255, 0, 0, 255],
		[0, 255, 0, 128],
		[0, 0, 255, 64],
		[255, 255, 0, 0],
		[10, 20, 30, 255],
		[40, 50, 60, 128],
		[70, 80, 90, 200],
		[100, 110, 120, 1],
		[200, 100, 50, 255],
		[25, 75, 125, 128],
		[0, 0, 0, 0],
		[255, 255, 255, 255],
		[1, 2, 3, 4],
		[5, 6, 7, 8],
		[9, 10, 11, 255],
		[12, 13, 14, 15],
	];
	const pixelsOf = (image) => new Uint8Array(image.pixels);
	const expectImageBytes = (image, expected, label) => {
		const actual = pixelsOf(image);
		check(
			actual.length === expected.length,
			`${label} returned ${actual.length} bytes, expected ${expected.length}`,
		);
		for (let i = 0; i < expected.length; i++)
			check(
				actual[i] === expected[i],
				`${label} differs at byte ${i}: ${actual[i]} not ${expected[i]}`,
			);
	};
	const premultiplyRows = (source) => {
		const out = new Uint8Array(source);
		for (let i = 0; i < out.length; i += 4) {
			const alpha = out[i + 3] / 255;
			out[i] = Math.round(out[i] * alpha);
			out[i + 1] = Math.round(out[i + 1] * alpha);
			out[i + 2] = Math.round(out[i + 2] * alpha);
		}
		return out;
	};
	const flipRows = (source, width, height) => {
		const row = width * 4;
		const out = new Uint8Array(source.length);
		for (let y = 0; y < height; y++)
			out.set(source.subarray(y * row, y * row + row), (height - 1 - y) * row);
		return out;
	};
	const patternBytes = new Uint8Array(patternPixels.flat());
	const patternPng = host.readAsset('fixtures/images/pattern.png');
	const decodedPng = await host.decodeImage(patternPng, {});
	check(
		decodedPng.width === 4 && decodedPng.height === 4 && decodedPng.format === 'rgba8-srgb',
		`pattern.png decoded as ${decodedPng.width}x${decodedPng.height} ${decodedPng.format}`,
	);
	expectImageBytes(decodedPng, patternBytes, 'pattern.png');
	const decodedWebp = await host.decodeImage(host.readAsset('fixtures/images/pattern.webp'), {
		colorSpaceConversion: 'none',
	});
	check(
		decodedWebp.width === 4 && decodedWebp.height === 4 && decodedWebp.format === 'rgba8',
		`pattern.webp decoded as ${decodedWebp.width}x${decodedWebp.height} ${decodedWebp.format}`,
	);
	expectImageBytes(decodedWebp, patternBytes, 'pattern.webp');
	const premultipliedPng = await host.decodeImage(patternPng, {
		premultiplyAlpha: 'premultiply',
	});
	expectImageBytes(premultipliedPng, premultiplyRows(patternBytes), 'premultiplied pattern.png');
	const flippedPng = await host.decodeImage(patternPng, { imageOrientation: 'flipY' });
	expectImageBytes(flippedPng, flipRows(patternBytes, 4, 4), 'flipped pattern.png');
	const gradientPixels = [];
	for (let y = 0; y < 4; y++)
		for (let x = 0; x < 8; x++) gradientPixels.push(x * 32, y * 64, 255 - x * 24, 255);
	const gradientPng = host.readAsset('fixtures/images/gradient8x4.png');
	const patternLow2 = Uint8Array.from([
		255, 0, 0, 255, 0, 0, 255, 64, 200, 100, 50, 255, 0, 0, 0, 0,
	]);
	const patternHigh2 = Uint8Array.from([
		76, 81, 23, 192, 106, 111, 116, 66, 58, 46, 46, 99, 69, 70, 70, 131,
	]);
	const resizedLow = await host.decodeImage(patternPng, {
		resizeWidth: 2,
		resizeHeight: 2,
		resizeQuality: 'low',
	});
	check(resizedLow.width === 2 && resizedLow.height === 2, 'resize low returned a wrong size');
	expectImageBytes(resizedLow, patternLow2, 'resized pattern low');
	const resizedHigh = await host.decodeImage(patternPng, {
		resizeWidth: 2,
		resizeHeight: 2,
		resizeQuality: 'high',
	});
	check(resizedHigh.width === 2 && resizedHigh.height === 2, 'resize high returned a wrong size');
	expectImageBytes(resizedHigh, patternHigh2, 'resized pattern high');
	const gradMedium = Uint8Array.from([
		16, 32, 243, 255, 80, 32, 195, 255, 144, 32, 147, 255, 208, 32, 99, 255, 16, 160, 243, 255, 80,
		160, 195, 255, 144, 160, 147, 255, 208, 160, 99, 255,
	]);
	const resizedMedium = await host.decodeImage(gradientPng, {
		resizeWidth: 4,
		resizeHeight: 2,
		resizeQuality: 'medium',
	});
	check(
		resizedMedium.width === 4 && resizedMedium.height === 2,
		'resize medium returned a wrong size',
	);
	expectImageBytes(resizedMedium, gradMedium, 'resized gradient medium');
	const resizedWidthOnly = await host.decodeImage(gradientPng, {
		resizeWidth: 4,
		resizeQuality: 'high',
	});
	check(
		resizedWidthOnly.width === 4 && resizedWidthOnly.height === 2,
		`resize high returned ${resizedWidthOnly.width}x${resizedWidthOnly.height}`,
	);
	expectImageBytes(resizedWidthOnly, gradMedium, 'resized gradient high');
	const resizedHeight = await host.decodeImage(gradientPng, {
		resizeHeight: 2,
		resizeQuality: 'medium',
	});
	check(
		resizedHeight.width === 4 && resizedHeight.height === 2,
		`resize height returned ${resizedHeight.width}x${resizedHeight.height}`,
	);
	const decodedJpeg = await host.decodeImage(host.readAsset('fixtures/images/gradient8x4.jpg'), {});
	check(
		decodedJpeg.width === 8 && decodedJpeg.height === 4 && decodedJpeg.format === 'rgba8-srgb',
		`gradient jpeg decoded as ${decodedJpeg.width}x${decodedJpeg.height} ${decodedJpeg.format}`,
	);
	const jpegPixels = pixelsOf(decodedJpeg);
	check(
		jpegPixels.length === 128 &&
			jpegPixels.every((value, index) => index % 4 !== 3 || value === 255),
		'gradient jpeg alpha is not opaque',
	);
	const near = (actual, expected, tolerance) => Math.abs(actual - expected) <= tolerance;
	check(
		near(jpegPixels[0], 0, 20) && near(jpegPixels[1], 0, 20) && near(jpegPixels[2], 255, 20),
		`gradient jpeg top-left pixel is ${jpegPixels[0]},${jpegPixels[1]},${jpegPixels[2]}`,
	);
	const rotatedJpeg = await host.decodeImage(
		host.readAsset('fixtures/images/gradient8x4-rot6.jpg'),
		{},
	);
	check(
		rotatedJpeg.width === 4 && rotatedJpeg.height === 8 && rotatedJpeg.format === 'rgba8-srgb',
		`rotated jpeg decoded as ${rotatedJpeg.width}x${rotatedJpeg.height} ${rotatedJpeg.format}`,
	);
	const rotatedPixels = pixelsOf(rotatedJpeg);
	check(
		near(rotatedPixels[0], 0, 25) &&
			near(rotatedPixels[1], 192, 25) &&
			near(rotatedPixels[2], 255, 25),
		`rotated jpeg top-left is ${rotatedPixels[0]},${rotatedPixels[1]},${rotatedPixels[2]}`,
	);
	const topRight = 3 * 4;
	check(
		near(rotatedPixels[topRight], 0, 25) &&
			near(rotatedPixels[topRight + 1], 0, 25) &&
			near(rotatedPixels[topRight + 2], 255, 25),
		`rotated jpeg top-right is ${rotatedPixels[topRight]},${rotatedPixels[topRight + 1]},${rotatedPixels[topRight + 2]}`,
	);
	const rotatedLinear = await host.decodeImage(
		host.readAsset('fixtures/images/gradient8x4-rot6.jpg'),
		{ colorSpaceConversion: 'none' },
	);
	check(rotatedLinear.format === 'rgba8', `rotated linear jpeg format is ${rotatedLinear.format}`);
	const gray = await host.decodeImage(host.readAsset('fixtures/images/gray.png'), {});
	check(gray.width === 2 && gray.height === 2, 'gray png decoded to a wrong size');
	expectImageBytes(
		gray,
		Uint8Array.from([0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 255, 255, 255, 255, 255]),
		'gray png',
	);
	const rgb16 = await host.decodeImage(host.readAsset('fixtures/images/rgb16.png'), {});
	check(rgb16.width === 2 && rgb16.height === 2, '16-bit png decoded to a wrong size');
	const rgb16Bytes = pixelsOf(rgb16);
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
		check(
			Math.abs(rgb16Bytes[at] - value) <= 1,
			`16-bit png byte ${at} is ${rgb16Bytes[at]}, expected ${value}`,
		);
	}
	const combined = await host.decodeImage(patternPng, {
		imageOrientation: 'flipY',
		premultiplyAlpha: 'premultiply',
		resizeWidth: 2,
		resizeHeight: 2,
		resizeQuality: 'low',
	});
	expectImageBytes(
		combined,
		Uint8Array.from([0, 0, 0, 4, 9, 10, 11, 255, 10, 20, 30, 255, 55, 63, 71, 200]),
		'combined flip premultiply resize',
	);
	const p3Png = host.readAsset('fixtures/images/p3.png');
	const p3Default = await host.decodeImage(p3Png, {});
	check(p3Default.format === 'rgba8-srgb', `p3 default format is ${p3Default.format}`);
	expectImageBytes(
		p3Default,
		Uint8Array.from([215, 93, 31, 255, 0, 153, 205, 255, 0, 130, 0, 255, 128, 128, 128, 255]),
		'p3 default',
	);
	const p3None = await host.decodeImage(p3Png, { colorSpaceConversion: 'none' });
	check(p3None.format === 'rgba8', `p3 none format is ${p3None.format}`);
	expectImageBytes(
		p3None,
		Uint8Array.from([200, 100, 50, 255, 50, 150, 200, 255, 0, 128, 0, 255, 128, 128, 128, 255]),
		'p3 none',
	);
	await expectRejects(
		host.decodeImage(host.readAsset('fixtures/images/bomb.png'), {}),
		'header dimensions',
	);
	await expectRejects(
		host.decodeImage(new ArrayBuffer(64 * 1024 * 1024 + 1), {}),
		'host byte limit',
	);
	const concurrent = await Promise.all(
		Array.from({ length: 4 }, () => host.decodeImage(patternPng, {})),
	);
	for (const image of concurrent) expectImageBytes(image, patternBytes, 'concurrent png');
	await expectRejects(host.decodeImage(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer, {}), 'image');

	globalThis.__null3dStartOptions = '?mood=Night&test=1';

	const startWorkerState = (key) => {
		const state = { messages: [], errors: [] };
		state.id = host.startWorker(
			key,
			(data) => state.messages.push(data),
			(message) => state.errors.push(String(message)),
		);
		state.waitMessage = (predicate, label) => waitFor(() => state.messages.find(predicate), label);
		state.waitError = (predicate, label) => waitFor(() => state.errors.find(predicate), label);
		return state;
	};

	const worker = startWorkerState('main-worker');
	const ready = await worker.waitMessage((data) => data && data.kind === 'ready', 'worker ready');
	check(ready.name === 'main-worker', `worker name is ${ready.name}`);
	check(ready.startOptions === '?mood=Night&test=1', `start options are ${ready.startOptions}`);
	for (const name of [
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
		'meshoptDecode',
		'meshoptSimplify',
		'meshoptCacheOrder',
		'meshoptBuildMeshlets',
		'ktx2Transcode',
		'heapBytes',
		'postToMain',
		'setWorkerMessageHandler',
		'broadcastOpen',
		'broadcastPost',
		'broadcastClose',
	]) {
		check(ready.api[name] === 'function', `worker hook ${name} is ${ready.api[name]}`);
	}
	for (const name of ['startWorker', 'postToWorker', 'terminateWorker']) {
		check(ready.api[name] === 'undefined', `worker hook ${name} is ${ready.api[name]}`);
	}

	host.postToWorker(worker.id, {
		kind: 'decoder-hooks',
		source: encodedMeshopt.slice(),
		count: 25,
		stride: 12,
		ktx: ktxFile.slice(0),
	});
	const workerDecoded = await worker.waitMessage(
		(data) => data && data.kind === 'decoder-hooks',
		'worker decoder hooks',
	);
	check(
		workerDecoded.meshoptLength === 300 &&
			workerDecoded.meshopt instanceof ArrayBuffer &&
			fnv32(new Uint8Array(workerDecoded.meshopt)) === 'e53ec58b',
		`the worker meshoptDecode returned ${
			workerDecoded.meshoptError || `${workerDecoded.meshoptLength} bytes`
		}`,
	);
	check(
		workerDecoded.ktxLength === 16384 &&
			workerDecoded.ktxFirst.slice(0, 4).join(',') === '8,16,49,255',
		`the worker ktx2Transcode returned ${workerDecoded.ktxLength} bytes`,
	);
	check(workerDecoded.heapBytes === 0, 'the worker heapBytes did not return zero');

	const blobUrl = host.blobUrlCreate(
		new Uint8Array([5, 6, 7]).buffer,
		'application/test',
		'https://appassets.androidplatform.net',
	);
	check(
		/^blob:https:\/\/appassets\.androidplatform\.net\/\d+$/.test(blobUrl),
		`blobUrlCreate made ${blobUrl}`,
	);
	const mainBlob = host.blobUrlRead(blobUrl);
	check(
		mainBlob.type === 'application/test' && new Uint8Array(mainBlob.bytes).join(',') === '5,6,7',
		'blobUrlRead misread the main thread address',
	);
	host.postToWorker(worker.id, { kind: 'blob-url', url: blobUrl });
	const workerBlob = await worker.waitMessage(
		(data) => data && data.kind === 'blob-url',
		'worker blob address',
	);
	check(
		workerBlob.type === 'application/test' && workerBlob.bytes === '5,6,7',
		`the worker read the main thread address as ${JSON.stringify(workerBlob)}`,
	);
	host.blobUrlRevoke(blobUrl);
	check(host.blobUrlRead(blobUrl) === null, 'a revoked address still reads');
	check(host.blobUrlRead('blob:https://x/0') === null, 'an unknown address reads');
	expectThrow(() => host.blobUrlCreate(new Uint8Array(1), '', ''), TypeError, 'ArrayBuffer');

	await runSoundHookTests(host, waitFor);

	// A timer whose callback outlasts its delay is always due, and a worker's answer still arrives.
	let spinning = true;
	const spin = () => {
		const end = host.now() + 3;
		while (host.now() < end) {
			// Busy, so that the next timer is due as soon as this one is set.
		}
		if (spinning) host.setTimeout(spin, 0);
	};
	host.setTimeout(spin, 0);
	try {
		host.postToWorker(worker.id, { kind: 'echo', value: { pastBusyTimer: true } });
		await worker.waitMessage(
			(data) => data && data.kind === 'echo' && data.value && data.value.pastBusyTimer === true,
			'a worker answer behind an always-due timer',
		);
	} finally {
		spinning = false;
	}

	// Each of the first timers of a chain may fire at once, and every later one waits 4 ms.
	const chained = (count, set) => {
		const start = host.now();
		return new Promise((resolve) => set(count, () => resolve(host.now() - start)));
	};
	const timeouts = await chained(25, (left, done) => {
		const step = () => (--left > 0 ? host.setTimeout(step, 0) : done());
		host.setTimeout(step, 0);
	});
	check(timeouts >= 19 * 4, `25 nested timers without a delay took only ${timeouts} ms`);
	const repeats = await chained(25, (left, done) => {
		const id = host.setInterval(() => {
			if (--left > 0) return;
			host.clearInterval(id);
			done();
		}, 0);
	});
	check(repeats >= 19 * 4, `25 turns of an interval without a delay took only ${repeats} ms`);

	const sharedMemory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
	const sharedTag = Object.prototype.toString.call(sharedMemory.buffer);
	host.log('info', `shared WebAssembly memory buffer: ${sharedTag}`);
	// A JavaScriptCore build without shared memory makes an unshared buffer, which copies.
	if (sharedTag === '[object SharedArrayBuffer]') {
		expectThrow(
			() => host.postToWorker(worker.id, { buffer: sharedMemory.buffer }),
			Error,
			'shares no memory',
		);
		expectThrow(
			() => host.postToWorker(worker.id, new Int32Array(sharedMemory.buffer)),
			Error,
			'shares no memory',
		);
	}
	expectThrow(() => host.postToWorker(worker.id, [sharedMemory]), Error, 'WebAssembly object');
	expectThrow(
		() =>
			host.postToWorker(
				worker.id,
				new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])),
			),
		Error,
		'WebAssembly object',
	);

	globalThis.__null3dTestInlineWorkers = true;
	try {
		const inlineWorker = startWorkerState('inline-main-worker');
		const inlineReady = await inlineWorker.waitMessage(
			(data) => data && data.kind === 'ready',
			'inline worker ready',
		);
		check(inlineReady.name === 'inline-main-worker', `inline worker name is ${inlineReady.name}`);
		host.postToWorker(inlineWorker.id, { kind: 'echo', value: { inline: true } });
		const inlineEcho = await inlineWorker.waitMessage(
			(data) => data && data.kind === 'echo',
			'inline worker echo',
		);
		check(
			inlineEcho.value && inlineEcho.value.inline === true,
			`the inline worker echo differs: ${JSON.stringify(inlineEcho)}`,
		);
		host.postToWorker(inlineWorker.id, { kind: 'timer' });
		const inlineTimer = await inlineWorker.waitMessage(
			(data) => data && data.kind === 'timer',
			'inline worker timer',
		);
		check(
			inlineTimer.order.join(',') === 'micro,promise,timeout',
			`inline worker timer order was ${inlineTimer.order.join(',')}`,
		);
		host.postToWorker(inlineWorker.id, { kind: 'decode' });
		const inlineDecode = await inlineWorker.waitMessage(
			(data) => data && (data.kind === 'decode' || data.kind === 'decode-error'),
			'inline worker decode',
		);
		check(
			inlineDecode.kind === 'decode' &&
				inlineDecode.width === 8 &&
				inlineDecode.height === 4 &&
				inlineDecode.pixels.join(',') === '9,8,7,6',
			`inline worker decode differs: ${JSON.stringify(inlineDecode)}`,
		);
		host.postToWorker(inlineWorker.id, { kind: 'frame' });
		const inlineFrameRequested = await inlineWorker.waitMessage(
			(data) => data && data.kind === 'frame-requested',
			'inline worker frame requested',
		);
		check(
			typeof inlineFrameRequested.id === 'number' && inlineFrameRequested.id > 0,
			'inline worker frame id differs',
		);
		const inlineFrame = await inlineWorker.waitMessage(
			(data) => data && data.kind === 'frame',
			'inline worker frame',
		);
		check(
			inlineFrame.type === 'number' && Number.isFinite(inlineFrame.time),
			'inline worker frame time differs',
		);
		host.terminateWorker(inlineWorker.id);
	} finally {
		globalThis.__null3dTestInlineWorkers = false;
	}

	const stressWorkers = [];
	for (let i = 0; i < 3; i++) stressWorkers.push(startWorkerState(`decoder-stress-${i}`));
	await Promise.all(
		stressWorkers.map((state) =>
			state.waitMessage((data) => data && data.kind === 'ready', 'stress worker ready'),
		),
	);
	stressWorkers.forEach((state, i) => {
		host.postToWorker(state.id, {
			kind: 'decoder-stress',
			id: i,
			rounds: 2,
			source: encodedMeshopt.slice(),
			count: 25,
			stride: 12,
			ktx: ktxFile.slice(0),
		});
	});
	for (let round = 0; round < 3; round++) {
		const mainDecoded = host.meshoptDecode(encodedMeshopt, 25, 12, 'ATTRIBUTES', 'NONE');
		check(
			fnv32(new Uint8Array(mainDecoded)) === 'e53ec58b',
			'main meshoptDecode failed during worker stress',
		);
		const mainKtx = host.ktx2Transcode(ktxFile, {
			format: 'cTFRGBA32',
			levels: 1,
			layers: 1,
			maxSize: 4096,
		});
		check(
			fnv32(new Uint8Array(mainKtx)) === 'a6012dc5',
			'main ktx2Transcode failed during worker stress',
		);
	}
	const stressResults = await Promise.all(
		stressWorkers.map((state) =>
			state.waitMessage((data) => data && data.kind === 'decoder-stress', 'worker stress result'),
		),
	);
	for (const result of stressResults) {
		check(
			result.meshoptLength === 300 &&
				result.meshoptFnv === 'e53ec58b' &&
				result.ktxLength === 16384 &&
				result.ktxFnv === 'a6012dc5',
			`worker decoder stress result differs: ${JSON.stringify(result)}`,
		);
	}
	for (const state of stressWorkers) host.terminateWorker(state.id);

	const broadcastName = 'bc-shared-channel';
	const mainA = [];
	const mainB = [];
	const channelA = host.broadcastOpen(broadcastName, (data) => mainA.push(data));
	const channelB = host.broadcastOpen(broadcastName, (data) => mainB.push(data));
	check(
		Number.isInteger(channelA) && Number.isInteger(channelB) && channelA !== channelB,
		'broadcastOpen returned bad channel ids',
	);
	expectThrow(() => host.broadcastOpen(42, () => {}), TypeError, 'name');
	expectThrow(() => host.broadcastOpen('bad-handler', 42), TypeError, 'function');
	host.broadcastPost(channelA, { value: 1, nested: { count: 2 } });
	await waitFor(() => mainB.length === 1, 'same-context broadcast delivery');
	check(mainA.length === 0, 'broadcast delivered a message to its sender');
	check(mainB[0].value === 1 && mainB[0].nested.count === 2, 'broadcast payload differs');
	const senderSnapshot = { value: 'before' };
	host.broadcastPost(channelA, senderSnapshot);
	senderSnapshot.value = 'after';
	await waitFor(() => mainB.length === 2, 'broadcast snapshot delivery');
	check(mainB[1].value === 'before', 'broadcast did not snapshot the sender value');
	expectThrow(() => host.broadcastPost(channelA, { fn: () => 1 }), Error, 'function');

	host.postToWorker(worker.id, { kind: 'broadcast-open', name: broadcastName });
	const opened = await worker.waitMessage(
		(data) => data && data.kind === 'broadcast-opened',
		'worker broadcast open',
	);
	check(Number.isInteger(opened.id), 'worker broadcastOpen returned no id');
	host.broadcastPost(channelA, { from: 'main' });
	await waitFor(() => mainB.length === 3, 'main broadcast after worker open');
	const workerMainDelivery = await worker.waitMessage(
		(data) =>
			data && data.kind === 'broadcast-delivery' && data.value && data.value.from === 'main',
		'worker broadcast delivery',
	);
	check(workerMainDelivery.value.from === 'main', 'worker broadcast payload differs');
	check(mainA.length === 0, 'main sender received its own broadcast');

	host.postToWorker(worker.id, { kind: 'broadcast-post', value: { from: 'worker' } });
	await waitFor(
		() => mainA.length === 1 && mainB.length === 4,
		'worker broadcast delivery to main',
	);
	check(
		mainA[0].from === 'worker' && mainB[3].from === 'worker',
		'worker broadcast payload differs',
	);
	check(mainA[0] !== mainB[3], 'broadcast receivers shared the same cloned object');
	mainA[0].from = 'changed';
	check(mainB[3].from === 'worker', 'mutating one broadcast copy changed another');
	await delay(20);
	const workerSelfDeliveries = worker.messages.filter(
		(data) =>
			data && data.kind === 'broadcast-delivery' && data.value && data.value.from === 'worker',
	);
	check(workerSelfDeliveries.length === 0, 'worker received its own broadcast');

	host.broadcastClose(channelA);
	host.broadcastPost(channelB, { from: 'after-close' });
	await worker.waitMessage(
		(data) =>
			data && data.kind === 'broadcast-delivery' && data.value && data.value.from === 'after-close',
		'worker broadcast after close',
	);
	await delay(20);
	check(mainA.length === 1, 'a closed broadcast channel received a message');
	check(mainB.length === 4, 'the sender received its own broadcast after close');
	expectThrow(() => host.broadcastPost(channelA, { value: 1 }), Error, 'not active');
	host.broadcastClose(channelB);
	host.broadcastClose(channelB);
	host.postToWorker(worker.id, { kind: 'broadcast-close' });
	await worker.waitMessage(
		(data) => data && data.kind === 'broadcast-closed',
		'worker broadcast close',
	);

	const shared = { shared: true };
	const cycle = { name: 'cycle' };
	cycle.self = cycle;
	const cloneBuffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
	const cloneData = new DataView(cloneBuffer, 4, 4);
	const cloneTyped = new Int32Array(cloneBuffer, 4, 1);
	const cloneValue = {
		undef: undefined,
		nil: null,
		yes: true,
		no: false,
		zero: -0,
		nan: NaN,
		inf: Infinity,
		ninf: -Infinity,
		big: 12345678901234567890n,
		text: 'héllo 😀 \ud800',
		// biome-ignore lint/suspicious/noSparseArray: the test checks that structured clone keeps holes
		list: [1, , 3],
		map: new Map([
			['a', 1],
			[shared, 2],
		]),
		set: new Set([shared, 'x']),
		date: new Date(123456789),
		regex: /ab+c/gi,
		error: new TypeError('boom'),
		boxedNumber: new Number(7.5),
		boxedString: new String('boxed'),
		boxedBoolean: new Boolean(false),
		boxedBigInt: Object(99n),
		arrayExtra: (() => {
			// biome-ignore lint/suspicious/noSparseArray: the test checks that extra properties and holes are kept
			const array = [1, , 3];
			array.extra = 'kept';
			array.label = 5;
			return array;
		})(),
		errorWithCause: (() => {
			const error = new Error('outer');
			Object.defineProperty(error, 'cause', {
				value: new Error('inner'),
				enumerable: false,
				writable: true,
				configurable: true,
			});
			return error;
		})(),
		buffer: cloneBuffer,
		dataView: cloneData,
		typed: cloneTyped,
		float16: typeof Float16Array === 'function' ? new Float16Array([1.5, 2.5, 3.5]) : undefined,
		cycle,
		first: shared,
		second: shared,
		sparse: { a: undefined },
	};
	class Picture {
		constructor(text) {
			this.pixels = text;
			this.closed = false;
		}
		messageFields() {
			if (this.closed) throw new Error('closed ImageBitmap');
			return this;
		}
	}
	class Bytes {
		constructor(...parts) {
			this.parts = parts;
			this.read = () => {};
		}
		messageFields() {
			return { parts: [this.text()] };
		}
		text() {
			return this.parts.join('');
		}
	}
	class MoveOnly {}
	class Port extends MoveOnly {}
	host.setMessageClasses([Picture, Bytes], MoveOnly);
	const picture = new Picture('pixels');
	const protoField = (value) =>
		Object.defineProperty({ kept: 1 }, '__proto__', {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	host.postToWorker(worker.id, {
		kind: 'echo',
		value: {
			pictures: [picture, picture],
			proto: protoField(picture),
			bytes: new Bytes('ro', 'ck'),
		},
	});
	const pictureEcho = await worker.waitMessage(
		(data) => data && data.kind === 'echo' && data.value && data.value.pictures !== undefined,
		'picture echo',
	);
	const [firstPicture, secondPicture] = pictureEcho.value.pictures;
	check(
		firstPicture instanceof Picture && firstPicture.pixels === 'pixels' && !firstPicture.closed,
		'a picture did not arrive as a picture',
	);
	check(firstPicture === secondPicture, 'a picture that is sent twice arrived as two');
	check(firstPicture !== picture, 'a picture was not copied');
	const { bytes } = pictureEcho.value;
	check(
		bytes instanceof Bytes && bytes.parts.length === 1 && bytes.text() === 'rock',
		'an object that names its own fields for a message changed',
	);
	check(
		Object.getPrototypeOf(pictureEcho.value.proto) === Object.prototype &&
			Object.getOwnPropertyDescriptor(pictureEcho.value.proto, '__proto__')?.value === firstPicture,
		'a field named __proto__ was lost',
	);
	picture.closed = true;
	for (const [value, part] of [
		[picture, 'closed ImageBitmap'],
		[{ port: new Port() }, 'a MessagePort must be listed'],
	]) {
		let refusal = '';
		try {
			host.postToWorker(worker.id, { kind: 'echo', value });
		} catch (error) {
			refusal = String(error);
		}
		check(refusal.includes(part), `a message with ${part} gave "${refusal}"`);
	}

	host.postToWorker(worker.id, { kind: 'echo', value: cloneValue });
	const echo = await worker.waitMessage(
		(data) => data && data.kind === 'echo' && data.value && data.value.big !== undefined,
		'echo message',
	);
	const cloned = echo.value;
	check(cloned.undef === undefined && cloned.nil === null, 'undefined or null changed');
	check(cloned.yes === true && cloned.no === false, 'booleans changed');
	check(Object.is(cloned.zero, -0), '-0 changed');
	check(Number.isNaN(cloned.nan), 'NaN changed');
	check(cloned.inf === Infinity && cloned.ninf === -Infinity, 'infinities changed');
	check(cloned.big === 12345678901234567890n, `BigInt changed to ${cloned.big}`);
	check(cloned.text === 'héllo 😀 \ud800', `text changed to ${JSON.stringify(cloned.text)}`);
	check(
		Array.isArray(cloned.list) &&
			cloned.list.length === 3 &&
			cloned.list[0] === 1 &&
			!(1 in cloned.list) &&
			cloned.list[2] === 3,
		'array holes or values changed',
	);
	check(cloned.map instanceof Map && cloned.map.get('a') === 1, 'Map changed');
	check(cloned.map.get(cloned.first) === 2, 'Map key identity was not kept');
	check(
		cloned.set instanceof Set && cloned.set.has('x') && cloned.set.has(cloned.first),
		'Set changed',
	);
	check(cloned.date instanceof Date && cloned.date.getTime() === 123456789, 'Date changed');
	check(
		cloned.regex instanceof RegExp && cloned.regex.source === 'ab+c' && cloned.regex.flags === 'gi',
		'RegExp changed',
	);
	check(cloned.error instanceof TypeError && cloned.error.message === 'boom', 'Error changed');
	check(
		cloned.boxedNumber instanceof Number && cloned.boxedNumber.valueOf() === 7.5,
		'boxed Number changed',
	);
	check(
		cloned.boxedString instanceof String && cloned.boxedString.valueOf() === 'boxed',
		'boxed String changed',
	);
	check(
		cloned.boxedBoolean instanceof Boolean && cloned.boxedBoolean.valueOf() === false,
		'boxed Boolean changed',
	);
	check(
		Object.prototype.toString.call(cloned.boxedBigInt) === '[object BigInt]' &&
			cloned.boxedBigInt.valueOf() === 99n,
		'boxed BigInt changed',
	);
	check(
		Array.isArray(cloned.arrayExtra) &&
			cloned.arrayExtra.length === 3 &&
			cloned.arrayExtra[0] === 1 &&
			!(1 in cloned.arrayExtra) &&
			cloned.arrayExtra[2] === 3 &&
			cloned.arrayExtra.extra === 'kept' &&
			cloned.arrayExtra.label === 5,
		'array extra properties or holes changed',
	);
	check(
		cloned.errorWithCause instanceof Error &&
			cloned.errorWithCause.message === 'outer' &&
			cloned.errorWithCause.cause instanceof Error &&
			cloned.errorWithCause.cause.message === 'inner',
		'Error cause changed',
	);
	check(
		cloned.buffer instanceof ArrayBuffer && cloned.buffer !== cloneBuffer,
		'buffer was not copied',
	);
	check(
		Array.from(new Uint8Array(cloned.buffer)).join(',') === '1,2,3,4,5,6,7,8',
		'buffer bytes changed',
	);
	check(
		new Uint8Array(cloneBuffer).join(',') === '1,2,3,4,5,6,7,8',
		'original buffer was detached',
	);
	check(
		cloned.dataView instanceof DataView &&
			cloned.dataView.byteOffset === 4 &&
			cloned.dataView.byteLength === 4 &&
			cloned.dataView.buffer === cloned.buffer,
		'DataView identity or bounds changed',
	);
	check(
		cloned.typed instanceof Int32Array &&
			cloned.typed.byteOffset === 4 &&
			cloned.typed.length === 1 &&
			cloned.typed.buffer === cloned.buffer,
		'typed array identity or bounds changed',
	);
	if (typeof Float16Array === 'function') {
		check(
			cloned.float16 instanceof Float16Array &&
				cloned.float16.length === 3 &&
				cloned.float16[0] === 1.5 &&
				cloned.float16[2] === 3.5,
			'Float16Array changed',
		);
	}
	check(cloned.cycle.self === cloned.cycle, 'cycle was not kept');
	check(cloned.first === cloned.second, 'shared reference was not kept');
	check(
		cloned.sparse && 'a' in cloned.sparse && cloned.sparse.a === undefined,
		'sparse object changed',
	);

	const transferBuffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
	const transferView = new Uint8Array(transferBuffer, 2, 4);
	host.postToWorker(worker.id, { kind: 'transfer', value: transferBuffer, view: transferView }, [
		transferBuffer,
	]);
	check(transferBuffer.byteLength === 0, 'postToWorker did not detach the transferred buffer');
	check(transferView.byteLength === 0, 'postToWorker did not detach a view of the buffer');
	const transferReply = await worker.waitMessage(
		(data) => data && data.kind === 'transfer-reply',
		'transfer reply',
	);
	check(transferReply.before.join(',') === '1,2,3,4,5,6,7,8', 'worker read wrong bytes');
	check(
		transferReply.sharedBefore === 4 && transferReply.isViewBuffer === true,
		'worker view changed',
	);
	check(
		transferReply.buffer instanceof ArrayBuffer &&
			transferReply.buffer.byteLength === 8 &&
			transferReply.view instanceof Uint8Array &&
			transferReply.view.buffer === transferReply.buffer &&
			transferReply.view.byteOffset === 2 &&
			transferReply.view.length === 4,
		'transferred reply buffer or view changed',
	);
	check(Array.from(transferReply.view).join(',') === '3,4,5,6', 'transferred reply bytes changed');
	const transferDetached = await worker.waitMessage(
		(data) => data && data.kind === 'transfer-detached',
		'transfer detached message',
	);
	check(
		transferDetached.bufferLength === 0 && transferDetached.viewLength === 0,
		'worker did not detach its transferred buffer',
	);

	host.postToWorker(worker.id, { kind: 'undetached' });
	const undetached = await worker.waitMessage(
		(data) => data && data.kind === 'undetached',
		'undetached reply',
	);
	check(
		undetached.before.join(',') === '7,8,9' &&
			Array.from(new Uint8Array(undetached.buffer)).join(',') === '7,8,9' &&
			undetached.view.buffer === undetached.buffer,
		'worker to main transfer changed bytes',
	);
	const undetachedDetached = await worker.waitMessage(
		(data) => data && data.kind === 'undetached-detached',
		'undetached detached message',
	);
	check(
		undetachedDetached.bufferLength === 0 && undetachedDetached.viewLength === 0,
		'worker did not detach its own transferred buffer',
	);

	const duplicateBuffer = new ArrayBuffer(4);
	expectThrow(
		() =>
			host.postToWorker(worker.id, { value: duplicateBuffer }, [duplicateBuffer, duplicateBuffer]),
		Error,
		'more than once',
	);
	check(duplicateBuffer.byteLength === 4, 'a duplicate transfer detached the buffer');
	expectThrow(() => host.postToWorker(worker.id, { value: 1 }, [new Uint8Array(4)]), TypeError);
	expectThrow(() => host.postToWorker(worker.id, { fn: () => 1 }), Error, 'function');
	expectThrow(
		() => host.postToWorker(worker.id, { promise: Promise.resolve(1) }),
		Error,
		'Promise',
	);
	expectThrow(
		() => host.postToWorker(worker.id, { symbol: Object(Symbol('boxed')) }),
		Error,
		'Symbol',
	);

	const mutatedValue = {
		boxed: new Number(4),
		list: (() => {
			const array = [1, 2];
			array.extra = 'kept';
			return array;
		})(),
		map: new Map([['k', 1]]),
		set: new Set([2]),
		date: new Date(42),
		regex: /x/g,
		text: 'ok',
	};
	const savedObjectKeys = Object.keys;
	const savedHasOwn = Object.prototype.hasOwnProperty;
	const savedArrayFrom = Array.from;
	const savedMap = globalThis.Map;
	const savedSet = globalThis.Set;
	const savedDate = globalThis.Date;
	const savedRegExp = globalThis.RegExp;
	const savedSlice = ArrayBuffer.prototype.slice;
	const savedTransfer = ArrayBuffer.prototype.transfer;
	let mutateFailed = null;
	try {
		Object.keys = () => {
			throw new Error('patched Object.keys');
		};
		Object.prototype.hasOwnProperty = () => {
			throw new Error('patched hasOwnProperty');
		};
		Array.from = () => {
			throw new Error('patched Array.from');
		};
		globalThis.Map = function PatchedMap() {
			throw new Error('patched Map');
		};
		globalThis.Set = function PatchedSet() {
			throw new Error('patched Set');
		};
		globalThis.Date = function PatchedDate() {
			throw new Error('patched Date');
		};
		globalThis.RegExp = function PatchedRegExp() {
			throw new Error('patched RegExp');
		};
		ArrayBuffer.prototype.slice = function patchedSlice() {
			throw new Error('patched ArrayBuffer.slice');
		};
		if (savedTransfer) {
			ArrayBuffer.prototype.transfer = function patchedTransfer() {
				throw new Error('patched ArrayBuffer.transfer');
			};
		}
		host.postToWorker(worker.id, { kind: 'echo', value: mutatedValue });
	} catch (error) {
		mutateFailed = error;
	} finally {
		Object.keys = savedObjectKeys;
		Object.prototype.hasOwnProperty = savedHasOwn;
		Array.from = savedArrayFrom;
		globalThis.Map = savedMap;
		globalThis.Set = savedSet;
		globalThis.Date = savedDate;
		globalThis.RegExp = savedRegExp;
		ArrayBuffer.prototype.slice = savedSlice;
		if (savedTransfer) ArrayBuffer.prototype.transfer = savedTransfer;
	}
	check(mutateFailed === null, `structured clone used a patched global: ${mutateFailed}`);
	const mutatedEcho = await worker.waitMessage(
		(data) => data && data.kind === 'echo' && data.value && data.value.text === 'ok',
		'mutated-globals echo',
	);
	check(
		mutatedEcho.value.date instanceof Date &&
			mutatedEcho.value.date.getTime() === 42 &&
			mutatedEcho.value.map.get('k') === 1 &&
			mutatedEcho.value.set.has(2) &&
			mutatedEcho.value.regex.source === 'x' &&
			mutatedEcho.value.list.extra === 'kept',
		'the echo after patched globals differs',
	);

	const savedResolve = Promise.resolve;
	const thenDescriptor = Object.getOwnPropertyDescriptor(Promise.prototype, 'then');
	let microtaskAfterPatch = false;
	try {
		Promise.resolve = () => {
			throw new Error('patched Promise.resolve');
		};
		Object.defineProperty(Promise.prototype, 'then', {
			...thenDescriptor,
			value: () => {
				throw new Error('patched Promise.then');
			},
		});
		host.queueMicrotask(() => {
			microtaskAfterPatch = true;
		});
	} finally {
		Promise.resolve = savedResolve;
		if (thenDescriptor) Object.defineProperty(Promise.prototype, 'then', thenDescriptor);
	}
	await delay(20);
	check(microtaskAfterPatch, 'queueMicrotask used a patched Promise method');
	expectThrow(() => host.postToWorker(999999, { value: 1 }), Error, 'not running');

	const workerScriptBytes = new Uint8Array(host.readAsset('worker.js'));
	host.postToWorker(worker.id, { kind: 'asset' });
	const assetReply = await worker.waitMessage(
		(data) => data && data.kind === 'asset',
		'asset reply',
	);
	check(assetReply.length === workerScriptBytes.length, `worker read ${assetReply.length} bytes`);
	check(assetReply.missing.includes('missing-worker-asset'), 'worker missing asset error differs');
	check(
		assetReply.range.join(',') === Array.from(workerScriptBytes.slice(0, 16)).join(','),
		'worker asset range differs',
	);

	host.postToWorker(worker.id, { kind: 'text' });
	const textReply = await worker.waitMessage((data) => data && data.kind === 'text', 'text reply');
	check(textReply.decoded === 'worker ✓', `worker decoded ${textReply.decoded}`);
	check(
		textReply.encoded.join(',') === '119,111,114,107,101,114,32,226,156,147' &&
			textReply.fatalThrows === true,
		'worker text hooks differ',
	);

	host.postToWorker(worker.id, { kind: 'timer' });
	const timerReply = await worker.waitMessage(
		(data) => data && data.kind === 'timer',
		'timer reply',
	);
	check(
		timerReply.order.join(',') === 'micro,promise,timeout',
		`worker timer order was ${timerReply.order.join(',')}`,
	);

	host.postToWorker(worker.id, { kind: 'interval' });
	await worker.waitMessage(
		(data) => data && data.kind === 'interval' && data.count === 3,
		'interval reply',
	);
	await delay(25);
	const intervals = worker.messages.filter((data) => data && data.kind === 'interval');
	check(intervals.length === 3, `worker interval ran ${intervals.length} times`);

	host.postToWorker(worker.id, { kind: 'frame' });
	const frameRequested = await worker.waitMessage(
		(data) => data && data.kind === 'frame-requested',
		'worker frame requested',
	);
	check(typeof frameRequested.id === 'number' && frameRequested.id > 0, 'worker frame id differs');
	const workerFrame = await worker.waitMessage(
		(data) => data && data.kind === 'frame',
		'worker frame',
	);
	check(
		workerFrame.type === 'number' && Number.isFinite(workerFrame.time),
		'worker frame time differs',
	);

	host.postToWorker(worker.id, { kind: 'facts' });
	const factsReply = await worker.waitMessage(
		(data) => data && data.kind === 'facts',
		'facts reply',
	);
	check(
		factsReply.facts.userAgent === facts.userAgent &&
			factsReply.facts.hardwareConcurrency === facts.hardwareConcurrency &&
			factsReply.facts.devicePixelRatio === facts.devicePixelRatio &&
			factsReply.facts.screenWidth === facts.screenWidth &&
			factsReply.facts.screenHeight === facts.screenHeight &&
			factsReply.facts.locationHref === facts.locationHref &&
			factsReply.facts.crossOriginIsolated === facts.crossOriginIsolated &&
			factsReply.facts.pointerCoarse === facts.pointerCoarse &&
			factsReply.facts.prefersReducedMotion === facts.prefersReducedMotion &&
			factsReply.facts.colorScheme === facts.colorScheme,
		'worker device facts differ',
	);

	host.postToWorker(worker.id, { kind: 'throw' });
	await worker.waitError((message) => message.includes('worker handler failed'), 'worker error');
	host.postToWorker(worker.id, { kind: 'echo', value: 'after-error' });
	const afterError = await worker.waitMessage(
		(data) => data && data.kind === 'echo' && data.value === 'after-error',
		'worker echo after error',
	);
	check(afterError.value === 'after-error', 'worker did not answer after a handler error');

	const uncaughtWorker = startWorkerState('uncaught-mapped');
	await uncaughtWorker.waitMessage(
		(data) => data && data.kind === 'ready',
		'uncaught worker ready',
	);
	const workerMarker = 'uncaught worker log mapping test';
	const workerRawFrame = 'worker-uncaught@remap-worker.js:7:8';
	const workerMappedFrame = 'worker-uncaught@src/worker-fixture.ts:9:10';
	host.postToWorker(uncaughtWorker.id, {
		kind: 'uncaught-mapped',
		marker: workerMarker,
		rawFrame: workerRawFrame,
		mappedFrame: workerMappedFrame,
	});
	await uncaughtWorker.waitError(
		(message) => message.includes(workerMarker) && message.includes(workerRawFrame),
		'worker uncaught mapped error',
	);
	host.terminateWorker(uncaughtWorker.id);

	const delayed = startWorkerState('delayed');
	host.postToWorker(delayed.id, { kind: 'echo', value: 'early' });
	const earlyEcho = await delayed.waitMessage(
		(data) => data && data.kind === 'echo' && data.value === 'early',
		'queued early echo',
	);
	check(earlyEcho.value === 'early', 'queued message was lost');
	await delayed.waitMessage((data) => data && data.kind === 'ready', 'delayed ready');

	const failing = startWorkerState('fail');
	await failing.waitError(
		(message) => message.includes('worker setup failed'),
		'worker setup error',
	);
	expectThrow(() => host.postToWorker(failing.id, { value: 1 }), Error, 'not running');

	const endless = startWorkerState('endless-worker');
	await endless.waitMessage((data) => data && data.kind === 'ready', 'endless ready');
	host.postToWorker(endless.id, { kind: 'endless' });
	await endless.waitMessage(
		(data) => data && data.kind === 'endless' && data.count >= 2,
		'endless messages',
	);
	const messagesBeforeTerminate = endless.messages.length;
	host.terminateWorker(endless.id);
	await delay(80);
	check(
		endless.messages.length === messagesBeforeTerminate,
		'the terminated worker sent more messages',
	);
	expectThrow(() => host.postToWorker(endless.id, { value: 1 }), Error, 'not running');
	check(host.terminateWorker(999999) === undefined, 'terminateWorker returned a value');
	expectThrow(() => host.startWorker('x', () => {}, 42), TypeError);

	const decodeProbe = new Uint8Array([1, 2, 3, 4]).buffer;
	const decodeProbeResult = await host.decodeImage(decodeProbe, decodeOptions);
	check(decodeProbeResult.width === 8, 'the probe image did not decode');
	const utfProbe = new Uint8Array([65]).buffer;
	check(host.utf8Decode(utfProbe) === 'A', 'the probe UTF-8 text differs');
	const readProbe = host.readAsset('worker.js');
	const readProbeLength = readProbe.byteLength;
	host.postToWorker(worker.id, { kind: 'echo', value: decodeProbe });
	await worker.waitMessage(
		(data) =>
			data &&
			data.kind === 'echo' &&
			data.value instanceof ArrayBuffer &&
			data.value.byteLength === 4 &&
			new Uint8Array(data.value)[0] === 1,
		'echo of the decode buffer',
	);
	host.postToWorker(
		worker.id,
		{ kind: 'transfer', value: decodeProbe, view: new Uint8Array(decodeProbe) },
		[decodeProbe],
	);
	check(decodeProbe.byteLength === 0, 'decodeImage input became undetachable');
	host.postToWorker(worker.id, { kind: 'echo', value: utfProbe });
	host.postToWorker(
		worker.id,
		{ kind: 'transfer', value: utfProbe, view: new Uint8Array(utfProbe) },
		[utfProbe],
	);
	check(utfProbe.byteLength === 0, 'utf8Decode input became undetachable');
	host.postToWorker(worker.id, { kind: 'echo', value: readProbe });
	await worker.waitMessage(
		(data) =>
			data &&
			data.kind === 'echo' &&
			data.value instanceof ArrayBuffer &&
			data.value.byteLength === readProbeLength,
		'echo of the asset buffer',
	);
	host.postToWorker(
		worker.id,
		{ kind: 'transfer', value: readProbe, view: new Uint8Array(readProbe) },
		[readProbe],
	);
	check(readProbe.byteLength === 0, 'readAsset buffer became undetachable');

	host.terminateWorker(worker.id);
	host.terminateWorker(delayed.id);
	host.terminateWorker(failing.id);
	expectThrow(() => host.postToWorker(worker.id, { value: 1 }), Error, 'not running');
	await runWebGpuTests();
}

async function runGpuReplayTests(hooks, device) {
	const replay = hooks.gpuReplay;
	check(replay !== null && typeof replay === 'object', 'the gpu replay hook is missing');
	check(replay.abi === 1, 'the gpu replay ABI differs');
	check(typeof replay.create === 'function', 'gpuReplay.create is not a function');
	expectThrow(() => replay.create(), TypeError, 'needs a device');
	expectThrow(() => replay.create({}, null, 'rgba8unorm'), TypeError);
	expectThrow(
		() => replay.create(device, null, 'not-a-format'),
		TypeError,
		'unknown canvas format',
	);

	const OP_CREATE_BUFFER = 1;
	const OP_WRITE_BUFFER = 2;
	const OP_DESTROY_BUFFER = 3;
	const OP_CREATE_TEXTURE = 4;
	const OP_DESTROY_TEXTURE = 5;
	const OP_CREATE_RENDER_PIPELINE = 7;
	const OP_CREATE_COMPUTE_PIPELINE = 8;
	const OP_CREATE_BIND_GROUP = 9;
	const OP_UPLOAD_IMAGE = 14;
	const OP_GENERATE_MIPMAPS = 15;
	const OP_SKY_MAP_STEP = 55;
	const OP_PROBE_FILTER = 56;
	const OP_COPY_INTO_IMAGE = 59;
	const OP_BEGIN_RENDER_PASS = 16;
	const OP_SET_PIPELINE = 17;
	const OP_SET_BIND_GROUP = 18;
	const OP_DRAW = 21;
	const OP_END_RENDER_PASS = 25;
	const OP_BEGIN_COMPUTE_PASS = 40;
	const OP_SET_COMPUTE_PIPELINE = 41;
	const OP_DISPATCH = 42;
	const OP_END_COMPUTE_PASS = 44;
	const OP_COPY_BUFFER_TO_BUFFER = 48;
	const OP_COPY_TEXTURE_TO_BUFFER = 50;
	const OP_DESTROY_PIPELINE = 52;
	const OP_READ_BUFFER = 53;
	const OP_SUBMIT = 63;

	const add = (words, op, operands) => words.push(((operands.length + 1) << 8) | op, ...operands);
	const waitFor = async (condition, message) => {
		const deadline = hooks.now() + 5000;
		while (!condition() && hooks.now() < deadline) {
			await new Promise((resolve) => hooks.setTimeout(resolve, 5));
		}
		check(condition(), message);
	};

	// A memory copy and a readback through a session with no callbacks.
	const basic = replay.create(device, null, 'rgba8unorm');
	basic.setCallbacks({});
	const memory = new ArrayBuffer(4096);
	new Uint32Array(memory, 0, 1)[0] = 41;
	const controlBuffer = new ArrayBuffer(32);
	const slots = new Int32Array(controlBuffer);
	const words = [];
	add(words, OP_CREATE_BUFFER, [1, 4, 0x80 | 0x04 | 0x08]);
	add(words, OP_WRITE_BUFFER, [1, 0, 0, 4]);
	add(words, OP_CREATE_BUFFER, [2, 4, 0x08 | 0x01]);
	add(words, OP_COPY_BUFFER_TO_BUFFER, [1, 0, 2, 0, 4]);
	add(words, OP_READ_BUFFER, [2, 0, 4, 16, 0]);
	add(words, OP_SUBMIT, []);
	basic.execute(Uint32Array.from(words), 0, words.length, memory, controlBuffer, true, false);
	await waitFor(() => slots[0] === 1, 'the replay readback did not raise its control slot');
	check(new Uint32Array(memory, 16, 1)[0] === 41, 'the replay copied the wrong buffer bytes');
	const copied = basic.buffer(2);
	check(copied !== null && copied.size === 4, 'the replay session buffer lookup differs');
	check(basic.texture(2) === null, 'a buffer id resolved as a texture');
	const basicStats = basic.stats();
	check(
		basicStats.uploadBytes === 4 &&
			basicStats.objects === 2 &&
			basicStats.bufferBytes === 8 &&
			basicStats.submits === 1,
		'the replay session stats differ',
	);
	const reusedStats = {};
	basic.statsInto(reusedStats);
	check(
		reusedStats.uploadBytes === 4 &&
			reusedStats.objects === 2 &&
			reusedStats.bufferBytes === 8 &&
			reusedStats.submits === 1,
		'the replay session did not write its statistics into the given object',
	);
	expectThrow(
		() => basic.statsInto(null),
		TypeError,
		'expected an object for the replay statistics',
	);
	basic.resetStats();
	const resetStats = basic.stats();
	check(
		resetStats.uploadBytes === 0 && resetStats.objects === 0 && resetStats.bufferBytes === 8,
		'resetting replay statistics cleared the live memory or kept the counters',
	);
	basic.statsInto(reusedStats);
	check(
		reusedStats.uploadBytes === 0 && reusedStats.bufferBytes === 8,
		'the replay session did not update the reused statistics object',
	);
	const destroyed = [];
	add(destroyed, OP_DESTROY_BUFFER, [1]);
	add(destroyed, OP_DESTROY_BUFFER, [2]);
	basic.execute(
		Uint32Array.from(destroyed),
		0,
		destroyed.length,
		memory,
		controlBuffer,
		true,
		false,
	);
	check(basic.buffer(2) === null, 'a destroyed replay buffer still resolves');
	check(basic.stats().bufferBytes === 0, 'destroying replay buffers did not free their bytes');
	basic.destroy();
	expectThrow(() => basic.stats(), Error, 'destroyed');

	// Callbacks for layouts, pipelines, images and generators.
	const session = replay.create(device, null, 'rgba8unorm');
	const layout = device.createBindGroupLayout({
		label: 'replay layout',
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.COMPUTE,
				buffer: { type: 'storage' },
			},
		],
	});
	const module = device.createShaderModule({
		label: 'replay shader',
		code: `
@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
	let x = f32((index << 1u) & 2u) * 2.0 - 1.0;
	let y = f32(index & 2u) * 2.0 - 1.0;
	return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment
fn fs_main() -> @location(0) vec4<f32> {
	return vec4<f32>(1.0, 0.0, 0.0, 1.0);
}`,
	});
	const pipeline = device.createRenderPipeline({
		label: 'replay pipeline',
		layout: 'auto',
		vertex: { module, entryPoint: 'vs_main' },
		fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm' }] },
	});
	const copyModule = device.createShaderModule({
		label: 'replay copy sampler',
		code: `
@group(0) @binding(0) var src: texture_2d_array<f32>;
@group(0) @binding(1) var samp: sampler;
@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
	let x = f32((index << 1u) & 2u) * 2.0 - 1.0;
	let y = f32(index & 2u) * 2.0 - 1.0;
	return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment
fn fs() -> @location(0) vec4<f32> {
	return textureSampleLevel(src, samp, vec2<f32>(0.5, 0.5), 0, 0.0);
}`,
	});
	const copyPipeline = device.createRenderPipeline({
		label: 'replay copy sampler pipeline',
		layout: 'auto',
		vertex: { module: copyModule, entryPoint: 'vs' },
		fragment: { module: copyModule, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
	});
	const seen = {
		layouts: [],
		pipelines: [],
		generators: [],
		images: [],
		releasedImages: [],
	};
	session.setCallbacks({
		layoutResolver(id) {
			seen.layouts.push(id);
			if (id !== 7) return `unknown layout ${id}`;
			session.registerLayout(id, layout);
			return true;
		},
		pipeline(op, operands) {
			seen.pipelines.push([op, operands[0]]);
			if (op === OP_CREATE_RENDER_PIPELINE) {
				const id = operands[0];
				session.setRenderPipeline(id, id === 3 ? pipeline : null, false);
			}
		},
		generator(op, operands) {
			seen.generators.push([op, operands.slice()]);
		},
		generatorSetup(op) {
			if (op === OP_COPY_INTO_IMAGE) {
				session.setGeneratorPipeline(1, 'rgba8unorm', copyPipeline);
				session.setGeneratorPipeline(0, 'rgba8unorm', copyPipeline);
				return true;
			}
			return false;
		},
		imageResolver(id) {
			seen.images.push(id);
			if (id !== 90) return `missing image ${id}`;
			session.setImage(
				id,
				2,
				2,
				3,
				new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
			);
			return true;
		},
		imageRelease(id) {
			seen.releasedImages.push(id);
		},
	});
	const list = [];
	add(list, OP_CREATE_BUFFER, [1, 16, 0x80 | 0x08]);
	add(list, OP_CREATE_BIND_GROUP, [5, 7, 1, 0, 0, 1, 0, 0]);
	add(list, OP_CREATE_TEXTURE, [20, 2, 2, 1, 2, 0x02 | 0x01, 1, 1, 0]);
	add(list, OP_UPLOAD_IMAGE, [20, 0, 0, 0, 0, 2, 2, 90, 2, 0, 0]);
	add(list, OP_CREATE_BUFFER, [6, 2048, 0x08 | 0x01]);
	add(list, OP_CREATE_BUFFER, [7, 512, 0x08 | 0x01]);
	add(list, OP_CREATE_TEXTURE, [10, 8, 8, 1, 2, 0x10 | 0x04 | 0x01, 1, 1, 1]);
	add(list, OP_CREATE_TEXTURE, [30, 1, 1, 1, 2, 0x02 | 0x01, 1, 1, 0]);
	add(list, OP_CREATE_RENDER_PIPELINE, [3, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
	add(list, OP_CREATE_RENDER_PIPELINE, [4, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
	add(
		list,
		OP_BEGIN_RENDER_PASS,
		[10, 0xffffffff, 0xffffffff, 0, 0, 0, 0x3f800000, 0x3f800000, 5, 0, 0],
	);
	add(list, OP_SET_PIPELINE, [3]);
	add(list, OP_DRAW, [3, 1, 0, 0]);
	add(list, OP_SET_PIPELINE, [4]);
	add(list, OP_DRAW, [3, 1, 0, 0]);
	add(list, OP_END_RENDER_PASS, []);
	add(list, OP_COPY_TEXTURE_TO_BUFFER, [10, 0, 0, 0, 0, 6, 0, 256, 8, 8, 8]);
	add(list, OP_READ_BUFFER, [6, 0, 4, 1024, 1]);
	add(list, OP_COPY_TEXTURE_TO_BUFFER, [20, 0, 0, 0, 0, 7, 0, 256, 2, 2, 2]);
	add(list, OP_READ_BUFFER, [7, 0, 8, 128, 2]);
	add(list, OP_GENERATE_MIPMAPS, [20, 0]);
	add(list, OP_DESTROY_TEXTURE, [30]);
	add(list, OP_DESTROY_PIPELINE, [4]);
	add(list, OP_CREATE_BUFFER, [8, 2048, 0x08 | 0x01]);
	add(list, OP_CREATE_BUFFER, [9, 2048, 0x08 | 0x01]);
	add(list, OP_CREATE_TEXTURE, [31, 8, 8, 1, 2, 0x15, 1, 2, 1]);
	add(list, OP_COPY_INTO_IMAGE, [10, 0, 31, 0, 8, 2]);
	add(list, OP_COPY_TEXTURE_TO_BUFFER, [31, 0, 0, 0, 0, 8, 0, 256, 8, 8, 8]);
	add(list, OP_COPY_TEXTURE_TO_BUFFER, [31, 1, 0, 0, 0, 9, 0, 256, 4, 4, 4]);
	add(list, OP_READ_BUFFER, [8, 0, 4, 2048, 3]);
	add(list, OP_READ_BUFFER, [9, 0, 4, 2056, 4]);
	add(list, OP_SUBMIT, []);
	const callbackMemory = new ArrayBuffer(4096);
	const callbackControl = new ArrayBuffer(32);
	const callbackSlots = new Int32Array(callbackControl);
	session.execute(
		Uint32Array.from(list),
		0,
		list.length,
		callbackMemory,
		callbackControl,
		true,
		false,
	);
	await waitFor(
		() =>
			callbackSlots[1] === 1 &&
			callbackSlots[2] === 1 &&
			callbackSlots[3] === 1 &&
			callbackSlots[4] === 1,
		'the replay callback test readbacks did not finish',
	);
	check(seen.layouts.includes(7), 'the layout resolver was not called');
	check(seen.images.includes(90), 'the image resolver was not called');
	check(
		seen.releasedImages.length === 1 && seen.releasedImages[0] === 90,
		'the image release callback did not hear the released image',
	);
	check(
		seen.generators.some(
			(entry) => entry[0] === OP_GENERATE_MIPMAPS && entry[1][0] === 20 && entry[1][1] === 0,
		),
		'the generator callback did not hear the mipmap command',
	);
	check(
		seen.generators.some((entry) => entry[0] === 60 && entry[1].length === 1 && entry[1][0] === 30),
		'the generator callback did not hear the texture release',
	);
	check(
		seen.pipelines.some((entry) => entry[0] === OP_CREATE_RENDER_PIPELINE && entry[1] === 3) &&
			seen.pipelines.some((entry) => entry[0] === OP_DESTROY_PIPELINE && entry[1] === 4),
		'the pipeline callback did not hear the create and destroy commands',
	);
	const red = new Uint8Array(callbackMemory, 1024, 4);
	check(
		red[0] === 255 && red[1] === 0 && red[2] === 0 && red[3] === 255,
		'the replay render pass did not draw the pipeline fragment',
	);
	const uploaded = new Uint8Array(callbackMemory, 128, 8);
	check(
		uploaded[0] === 3 &&
			uploaded[1] === 2 &&
			uploaded[2] === 1 &&
			uploaded[3] === 4 &&
			uploaded[4] === 7 &&
			uploaded[5] === 6 &&
			uploaded[6] === 5 &&
			uploaded[7] === 8,
		'the replay image upload did not convert BGRA pixels to RGBA',
	);
	const copiedBase = new Uint8Array(callbackMemory, 2048, 4);
	const copiedMip = new Uint8Array(callbackMemory, 2056, 4);
	check(
		copiedBase[0] === 255 && copiedBase[1] === 0 && copiedBase[2] === 0 && copiedBase[3] === 255,
		`copy-into-image base colour was ${[...copiedBase]}`,
	);
	check(
		copiedMip[0] === 255 && copiedMip[1] === 0 && copiedMip[2] === 0 && copiedMip[3] === 255,
		`copy-into-image mip colour was ${[...copiedMip]}`,
	);
	const callbackStats = session.stats();
	check(
		callbackStats.drawCalls === 1 &&
			callbackStats.skippedDraws === 1 &&
			callbackStats.uploadBytes === 16,
		'the replay callback test counters differ',
	);
	session.destroy();

	// A setup callback that declines its command keeps the generator on the JS callback path.
	const fallbackSeen = { setups: [], generators: [] };
	const fallbackSession = replay.create(device, null, 'rgba8unorm');
	fallbackSession.setCallbacks({
		generatorSetup(op, operands) {
			fallbackSeen.setups.push([op, operands.slice()]);
			return false;
		},
		generator(op, operands) {
			fallbackSeen.generators.push([op, operands.slice()]);
		},
	});
	const fallbackList = [];
	add(fallbackList, OP_CREATE_TEXTURE, [31, 2, 2, 1, 2, 0x02 | 0x01, 1, 1, 0]);
	add(fallbackList, OP_GENERATE_MIPMAPS, [31, 0]);
	add(fallbackList, OP_SUBMIT, []);
	fallbackSession.execute(
		Uint32Array.from(fallbackList),
		0,
		fallbackList.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		fallbackSeen.setups.length === 1 &&
			fallbackSeen.setups[0][0] === OP_GENERATE_MIPMAPS &&
			fallbackSeen.setups[0][1][0] === 31,
		'the setup callback did not hear the mipmap command',
	);
	check(
		fallbackSeen.generators.some((entry) => entry[0] === OP_GENERATE_MIPMAPS),
		'a generator setup fallback did not reach the generator callback',
	);
	check(
		fallbackSession.generatorSetupCalls() === 1,
		'the setup call counter did not count the fallback setup',
	);
	const fallbackHandles = fallbackSession.generatorHandles();
	check(
		fallbackHandles.skyMaps === 0 &&
			fallbackHandles.mipChains === 0 &&
			fallbackHandles.probeFilters === 0,
		'a fallback setup registered generator handles',
	);
	fallbackSession.destroy();

	// A setup callback that claims a command without registering its handle fails clearly.
	const missingSession = replay.create(device, null, 'rgba8unorm');
	missingSession.setCallbacks({
		generatorSetup() {
			return true;
		},
		generator() {},
	});
	const missingList = [];
	add(missingList, OP_CREATE_TEXTURE, [32, 2, 2, 1, 2, 0x02 | 0x01, 1, 1, 0]);
	add(missingList, OP_GENERATE_MIPMAPS, [32, 0]);
	add(missingList, OP_SUBMIT, []);
	expectThrows(
		() =>
			missingSession.execute(
				Uint32Array.from(missingList),
				0,
				missingList.length,
				new ArrayBuffer(0),
				new ArrayBuffer(32),
				true,
				false,
			),
		'not registered',
	);
	check(
		missingSession.generatorSetupCalls() === 1,
		'the missing-handle setup was not counted once',
	);
	missingSession.destroy();

	// A probe filter whose setup declines reaches the generator callback; an empty setup fails.
	const probeSeen = { setup: 0, generator: 0 };
	const probeSession = replay.create(device, null, 'rgba8unorm');
	probeSession.setCallbacks({
		generatorSetup(op) {
			if (op === OP_PROBE_FILTER) {
				probeSeen.setup++;
				return false;
			}
			return true;
		},
		generator(op) {
			if (op === OP_PROBE_FILTER) probeSeen.generator++;
		},
	});
	const probeList = [];
	add(probeList, OP_PROBE_FILTER, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	add(probeList, OP_SUBMIT, []);
	probeSession.execute(
		Uint32Array.from(probeList),
		0,
		probeList.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		probeSeen.setup === 1 && probeSeen.generator === 1,
		'a probe filter setup fallback did not reach the generator callback',
	);
	probeSession.destroy();
	const emptyProbeSession = replay.create(device, null, 'rgba8unorm');
	emptyProbeSession.setCallbacks({
		generatorSetup() {
			return true;
		},
		generator() {},
	});
	expectThrows(
		() =>
			emptyProbeSession.execute(
				Uint32Array.from(probeList),
				0,
				probeList.length,
				new ArrayBuffer(0),
				new ArrayBuffer(32),
				true,
				false,
			),
		'registered no draws',
	);
	emptyProbeSession.destroy();
	const skyFallbackSeen = { setups: 0, generators: 0 };
	const skyFallbackSession = replay.create(device, null, 'rgba8unorm');
	skyFallbackSession.setCallbacks({
		generatorSetup(op) {
			if (op === OP_SKY_MAP_STEP) {
				skyFallbackSeen.setups++;
				return false;
			}
			return true;
		},
		generator(op) {
			if (op === OP_SKY_MAP_STEP) skyFallbackSeen.generators++;
		},
	});
	const skyFallbackList = [];
	const skyLayer = new Array(31).fill(0);
	skyLayer[0] = 73;
	skyLayer[20] = 5;
	add(skyFallbackList, OP_SKY_MAP_STEP, skyLayer);
	const skyCapture = new Array(31).fill(0);
	skyCapture[0] = 73;
	skyCapture[28] = 9;
	add(skyFallbackList, OP_SKY_MAP_STEP, skyCapture);
	add(skyFallbackList, OP_SUBMIT, []);
	skyFallbackSession.execute(
		Uint32Array.from(skyFallbackList),
		0,
		skyFallbackList.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		skyFallbackSeen.setups === 2 && skyFallbackSeen.generators === 2,
		'a sky layer or light capture setup fallback did not reach the generator callback',
	);
	skyFallbackSession.destroy();

	// A native generator session holds handles until destroy; a reopened session starts at zero.
	const samplerShader = device.createShaderModule({
		label: 'generator sampler',
		code: `
@group(0) @binding(0) var src: texture_2d_array<f32>;
@group(0) @binding(1) var samp: sampler;
@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
	let x = f32((index << 1u) & 2u) * 2.0 - 1.0;
	let y = f32(index & 2u) * 2.0 - 1.0;
	return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment
fn fs(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
	let size = textureDimensions(src);
	let uv = vec2<f32>(position.x / f32(size.x), position.y / f32(size.y));
	return textureSample(src, samp, uv, 0);
}`,
	});
	const samplerPipeline = device.createRenderPipeline({
		label: 'generator sampler pipeline',
		layout: 'auto',
		vertex: { module: samplerShader, entryPoint: 'vs' },
		fragment: { module: samplerShader, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
	});
	const handleSession = replay.create(device, null, 'rgba8unorm');
	handleSession.setCallbacks({
		generatorSetup(op) {
			if (op === OP_GENERATE_MIPMAPS) {
				handleSession.setGeneratorPipeline(0, 'rgba8unorm', samplerPipeline);
				return true;
			}
			return false;
		},
		generator() {},
	});
	const handleWords = [];
	add(handleWords, OP_CREATE_TEXTURE, [70, 4, 4, 1, 2, 0x15, 1, 2, 1]);
	add(handleWords, OP_GENERATE_MIPMAPS, [70, 0]);
	add(handleWords, OP_SUBMIT, []);
	handleSession.execute(
		Uint32Array.from(handleWords),
		0,
		handleWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		handleSession.generatorSetupCalls() === 1 && handleSession.generatorHandles().mipChains === 1,
		'a native mip command did not hold one handle after one setup',
	);
	handleSession.destroy();
	const reopenedHandleSession = replay.create(device, null, 'rgba8unorm');
	const reopenedHandles = reopenedHandleSession.generatorHandles();
	check(
		reopenedHandleSession.generatorSetupCalls() === 0 &&
			reopenedHandles.skyMaps === 0 &&
			reopenedHandles.mipChains === 0 &&
			reopenedHandles.probeFilters === 0,
		'a reopened session did not start with zero handles and setup calls',
	);
	reopenedHandleSession.destroy();

	// Repeating a probe filter reuses its draws; changing an operand registers them again.
	const variantWords = [];
	add(variantWords, OP_CREATE_TEXTURE, [71, 4, 4, 1, 2, 0x11, 1, 1, 0]);
	add(variantWords, OP_SUBMIT, []);
	const variantSession = replay.create(device, null, 'rgba8unorm');
	variantSession.execute(
		Uint32Array.from(variantWords),
		0,
		variantWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	const variantView = variantSession.texture(71).createView();
	const variantGroup = device.createBindGroup({
		layout: pipeline.getBindGroupLayout(0),
		entries: [],
	});
	let variantSetups = 0;
	variantSession.setCallbacks({
		generatorSetup(op) {
			if (op === OP_PROBE_FILTER) {
				variantSetups++;
				variantSession.setProbeFilter([
					{ view: variantView, pipeline, group: variantGroup, offset: 0 },
				]);
				return true;
			}
			return false;
		},
		generator() {},
	});
	const runProbe = (last) => {
		const words = [];
		add(words, OP_PROBE_FILTER, [71, 0, 0, 0, 0, 0, 0, 0, 0, last]);
		add(words, OP_SUBMIT, []);
		variantSession.execute(
			Uint32Array.from(words),
			0,
			words.length,
			new ArrayBuffer(0),
			new ArrayBuffer(32),
			true,
			false,
		);
	};
	runProbe(0);
	check(variantSetups === 1, `first probe setup count ${variantSetups}`);
	runProbe(0);
	check(variantSetups === 1, `a repeated probe command ran setup again (${variantSetups})`);
	runProbe(1);
	check(variantSetups === 2, `a changed probe command did not run setup again (${variantSetups})`);
	check(
		variantSession.generatorSetupCalls() === 2 &&
			variantSession.generatorHandles().probeFilters === 2,
		'the setup counter or probe cache size differs for the repeated and changed commands',
	);
	variantSession.destroy();

	// Identical sky-map commands reuse the registered map; changing an operand registers it again.
	const skyShader = device.createShaderModule({
		label: 'sky counter shader',
		code: `
@vertex
fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
	let x = f32((index << 1u) & 2u) * 2.0 - 1.0;
	let y = f32(index & 2u) * 2.0 - 1.0;
	return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment
fn fs() -> @location(0) vec4<f32> {
	return vec4<f32>(1.0, 0.0, 0.0, 1.0);
}`,
	});
	const skyPipeline = device.createRenderPipeline({
		label: 'sky counter pipeline',
		layout: 'auto',
		vertex: { module: skyShader, entryPoint: 'vs' },
		fragment: { module: skyShader, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
	});
	const skyGroup = device.createBindGroup({
		layout: skyPipeline.getBindGroupLayout(0),
		entries: [],
	});
	const skyDummyTexture = device.createTexture({
		size: [1, 1, 1],
		format: 'rgba8unorm',
		usage:
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST |
			GPUTextureUsage.RENDER_ATTACHMENT,
	});
	const skyDummyBuffer = device.createBuffer({
		size: 4096,
		usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
	});
	const skyBundle = (panoramaId) => ({
		panoramaId,
		noiseId: 0,
		layerId: 0,
		lightId: 0,
		cloudSteps: 0,
		chain: skyDummyTexture,
		fresh: skyDummyTexture,
		staging: skyDummyTexture,
		captureTarget: undefined,
		strip: skyDummyBuffer,
		finished: skyDummyBuffer,
		uniforms: skyDummyBuffer,
		sky: skyDummyBuffer,
		layerValues: skyDummyBuffer,
		captureStep: skyDummyBuffer,
		pipelines: {
			sky: skyPipeline,
			panorama: skyPipeline,
			blend: skyPipeline,
			prefilter: skyPipeline,
			layerSky: undefined,
			layerPanorama: undefined,
			feedback: undefined,
			cloudSky: undefined,
			cloudPanorama: undefined,
		},
		groups: {
			sky: skyGroup,
			chain: skyGroup,
			blend: skyGroup,
			layerSky: undefined,
			layerPanorama: undefined,
			panorama: undefined,
			cloudSky: undefined,
			cloudPanorama: undefined,
			noise: undefined,
			capture: undefined,
		},
	});
	const skyTargetWords = [];
	add(skyTargetWords, OP_CREATE_TEXTURE, [73, 1, 1, 6, 2, 0x02, 1, 1, 0]);
	add(skyTargetWords, OP_SUBMIT, []);
	const skyVariantSession = replay.create(device, null, 'rgba8unorm');
	skyVariantSession.execute(
		Uint32Array.from(skyTargetWords),
		0,
		skyTargetWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	let skyVariantSetups = 0;
	skyVariantSession.setCallbacks({
		generatorSetup(op, operands) {
			if (op === OP_SKY_MAP_STEP) {
				skyVariantSetups++;
				skyVariantSession.setSkyMap(73, skyBundle(operands[3]));
				return true;
			}
			return false;
		},
		generator() {},
	});
	const runSky = (panorama) => {
		const words = [];
		const operands = new Array(31).fill(0);
		operands[0] = 73;
		operands[2] = 6;
		operands[3] = panorama;
		add(words, OP_SKY_MAP_STEP, operands);
		add(words, OP_SUBMIT, []);
		skyVariantSession.execute(
			Uint32Array.from(words),
			0,
			words.length,
			new ArrayBuffer(0),
			new ArrayBuffer(32),
			true,
			false,
		);
	};
	runSky(0);
	check(skyVariantSetups === 1, `first sky map setup count ${skyVariantSetups}`);
	runSky(0);
	check(skyVariantSetups === 1, `a repeated sky map command ran setup again (${skyVariantSetups})`);
	runSky(1);
	check(
		skyVariantSetups === 2,
		`a changed sky map command did not run setup again (${skyVariantSetups})`,
	);
	check(
		skyVariantSession.generatorSetupCalls() === 2 &&
			skyVariantSession.generatorHandles().skyMaps === 1,
		'the setup counter or sky map handle differs for the repeated and changed commands',
	);
	skyVariantSession.destroy();

	// Each native session starts with no handles, reaches all three setups, and leaves none behind.
	const steadyCounts = { setups: 3, skyMaps: 1, mipChains: 1, probeFilters: 1 };
	const runHandleSession = () => {
		const session = replay.create(device, null, 'rgba8unorm');
		const start = session.generatorHandles();
		check(
			session.generatorSetupCalls() === 0 &&
				start.skyMaps === 0 &&
				start.mipChains === 0 &&
				start.probeFilters === 0,
			'a new generator session did not start with zero handles and setup calls',
		);
		const createWords = [];
		add(createWords, OP_CREATE_TEXTURE, [70, 4, 4, 1, 2, 0x15, 1, 2, 1]);
		add(createWords, OP_CREATE_TEXTURE, [71, 4, 4, 1, 2, 0x11, 1, 1, 0]);
		add(createWords, OP_CREATE_TEXTURE, [72, 1, 1, 6, 2, 0x02, 1, 1, 0]);
		add(createWords, OP_SUBMIT, []);
		session.execute(
			Uint32Array.from(createWords),
			0,
			createWords.length,
			new ArrayBuffer(0),
			new ArrayBuffer(32),
			true,
			false,
		);
		const probeView = session.texture(71).createView();
		let setups = 0;
		session.setCallbacks({
			generatorSetup(op, operands) {
				if (op === OP_GENERATE_MIPMAPS) {
					setups++;
					session.setGeneratorPipeline(0, 'rgba8unorm', skyPipeline);
					return true;
				}
				if (op === OP_PROBE_FILTER) {
					setups++;
					session.setProbeFilter([
						{ view: probeView, pipeline: skyPipeline, group: skyGroup, offset: 0 },
					]);
					return true;
				}
				if (op === OP_SKY_MAP_STEP) {
					setups++;
					session.setSkyMap(72, skyBundle(operands[3]));
					return true;
				}
				return false;
			},
			generator() {},
		});
		const words = [];
		add(words, OP_GENERATE_MIPMAPS, [70, 0]);
		add(words, OP_PROBE_FILTER, [71, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
		const skyOperands = new Array(31).fill(0);
		skyOperands[0] = 72;
		skyOperands[2] = 6;
		add(words, OP_SKY_MAP_STEP, skyOperands);
		add(words, OP_SUBMIT, []);
		session.execute(
			Uint32Array.from(words),
			0,
			words.length,
			new ArrayBuffer(0),
			new ArrayBuffer(32),
			true,
			false,
		);
		const counts = session.generatorHandles();
		const result = {
			setups,
			calls: session.generatorSetupCalls(),
			skyMaps: counts.skyMaps,
			mipChains: counts.mipChains,
			probeFilters: counts.probeFilters,
		};
		session.destroy();
		return result;
	};
	for (let round = 1; round <= 3; round++) {
		const result = runHandleSession();
		check(
			result.setups === steadyCounts.setups &&
				result.calls === steadyCounts.setups &&
				result.skyMaps === steadyCounts.skyMaps &&
				result.mipChains === steadyCounts.mipChains &&
				result.probeFilters === steadyCounts.probeFilters,
			`generator handle round ${round} differs: ${JSON.stringify(result)}`,
		);
	}

	// The native probe filter draws its registered pipeline into the target view.
	const probeOutLayout = device.createBindGroupLayout({
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: 'uniform', hasDynamicOffset: true },
			},
		],
	});
	const probeOutPipeline = device.createRenderPipeline({
		label: 'probe output pipeline',
		layout: device.createPipelineLayout({ bindGroupLayouts: [probeOutLayout] }),
		vertex: { module, entryPoint: 'vs_main' },
		fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm' }] },
	});
	const probeOutUniform = device.createBuffer({
		size: 256,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	const probeOutGroup = device.createBindGroup({
		layout: probeOutLayout,
		entries: [{ binding: 0, resource: { buffer: probeOutUniform, size: 256 } }],
	});
	const probeOutSession = replay.create(device, null, 'rgba8unorm');
	const probeCreateWords = [];
	add(probeCreateWords, OP_CREATE_TEXTURE, [74, 8, 8, 1, 2, 0x11, 1, 1, 0]);
	add(probeCreateWords, OP_CREATE_BUFFER, [10, 2048, 0x08 | 0x01]);
	add(probeCreateWords, OP_SUBMIT, []);
	probeOutSession.execute(
		Uint32Array.from(probeCreateWords),
		0,
		probeCreateWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	const probeOutView = probeOutSession.texture(74).createView();
	probeOutSession.setCallbacks({
		generatorSetup(op) {
			if (op === OP_PROBE_FILTER) {
				probeOutSession.setProbeFilter([
					{ view: probeOutView, pipeline: probeOutPipeline, group: probeOutGroup, offset: 0 },
				]);
				return true;
			}
			return false;
		},
		generator() {},
	});
	const probeOutWords = [];
	add(probeOutWords, OP_PROBE_FILTER, [74, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	add(probeOutWords, OP_COPY_TEXTURE_TO_BUFFER, [74, 0, 0, 0, 0, 10, 0, 256, 8, 8, 8]);
	add(probeOutWords, OP_READ_BUFFER, [10, 0, 4, 1024, 1]);
	add(probeOutWords, OP_SUBMIT, []);
	const probeOutMemory = new ArrayBuffer(2048);
	const probeOutControl = new ArrayBuffer(32);
	device.pushErrorScope('validation');
	probeOutSession.execute(
		Uint32Array.from(probeOutWords),
		0,
		probeOutWords.length,
		probeOutMemory,
		probeOutControl,
		true,
		false,
	);
	const probeOutError = await device.popErrorScope();
	check(
		probeOutError === null,
		`probe output validation error: ${probeOutError ? probeOutError.message : ''}`,
	);
	await waitFor(
		() => new Int32Array(probeOutControl)[1] === 1,
		'the native probe filter readback did not finish',
	);
	const probePixel = new Uint8Array(probeOutMemory, 1024, 4);
	check(
		probePixel[0] === 255 && probePixel[1] === 0 && probePixel[2] === 0 && probePixel[3] === 255,
		`native probe filter colour was ${[...probePixel]}`,
	);
	probeOutSession.destroy();

	// A new image on the same id drops the decoded copy so the resolver runs again.
	const imageCacheSession = replay.create(device, null, 'rgba8unorm');
	let resolvedImages = 0;
	imageCacheSession.setCallbacks({
		generator: () => true,
		imageResolver(id) {
			if (id !== 91) return `missing image ${id}`;
			resolvedImages++;
			imageCacheSession.setImage(id, 1, 1, 2, new Uint8Array([1, 2, 3, 4]));
			return true;
		},
	});
	const imageCreateWords = [];
	add(imageCreateWords, OP_CREATE_TEXTURE, [21, 1, 1, 1, 2, 0x02, 1, 1, 0]);
	const imageUploadWords = [];
	add(imageUploadWords, OP_UPLOAD_IMAGE, [21, 0, 0, 0, 0, 1, 1, 91, 0, 0, 0]);
	const imageFirstWords = [...imageCreateWords, ...imageUploadWords];
	imageCacheSession.execute(
		Uint32Array.from(imageFirstWords),
		0,
		imageFirstWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(resolvedImages === 1, 'the image resolver did not run on the first upload');
	imageCacheSession.execute(
		Uint32Array.from(imageUploadWords),
		0,
		imageUploadWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(resolvedImages === 1, 'a cached image was resolved again without a replacement');
	imageCacheSession.clearImage(91);
	imageCacheSession.execute(
		Uint32Array.from(imageUploadWords),
		0,
		imageUploadWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(resolvedImages === 2, 'clearing an image did not make the resolver run again');
	imageCacheSession.destroy();

	// Image dimensions overflow is refused before the pixel buffer is counted.
	const overflow = replay.create(device, null, 'rgba8unorm');
	overflow.setCallbacks({});
	expectThrow(
		() => overflow.setImage(1, 0xffffffff, 0xffffffff, 2, new Uint8Array(4)),
		TypeError,
		'too large',
	);
	overflow.destroy();

	// Capture target receives passes that name canvas target zero.
	const captureSession = replay.create(device, null, 'rgba8unorm');
	captureSession.setCallbacks({});
	const captureTexture = device.createTexture({
		size: [4, 4],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	expectThrow(() => captureSession.setCaptureTarget({}), TypeError);
	captureSession.setCaptureTarget(captureTexture);
	const captureWords = [];
	add(
		captureWords,
		OP_BEGIN_RENDER_PASS,
		[0, 0xffffffff, 0xffffffff, 0, 0, 0x3f800000, 0x3f800000, 0x3f800000, 5, 0, 0],
	);
	add(captureWords, OP_END_RENDER_PASS, []);
	add(captureWords, OP_SUBMIT, []);
	captureSession.execute(
		Uint32Array.from(captureWords),
		0,
		captureWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	captureSession.clearCaptureTarget();
	const captureReadback = device.createBuffer({
		size: 4 * 256,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const captureEncoder = device.createCommandEncoder();
	captureEncoder.copyTextureToBuffer(
		{ texture: captureTexture },
		{ buffer: captureReadback, bytesPerRow: 256, rowsPerImage: 4 },
		{ width: 4, height: 4 },
	);
	device.queue.submit([captureEncoder.finish()]);
	await captureReadback.mapAsync(GPUMapMode.READ);
	const captureBytes = new Uint8Array(captureReadback.getMappedRange());
	check(
		captureBytes[0] === 0 &&
			captureBytes[1] === 0 &&
			captureBytes[2] === 255 &&
			captureBytes[3] === 255,
		'the capture target did not receive the render pass clear',
	);
	captureReadback.unmap();
	captureReadback.destroy();
	captureTexture.destroy();
	captureSession.destroy();

	// A multisampled target that resolved into the canvas earlier draws into a stand-in during
	// capture, so its resolve reaches the capture target on drivers that need the stand-in.
	const canvasContext = hooks.createCanvasContext();
	canvasContext.resize(4, 4);
	canvasContext.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' });
	const standInSession = replay.create(device, canvasContext, 'rgba8unorm');
	standInSession.setCallbacks({});
	const standInSessionWords = [];
	add(standInSessionWords, OP_CREATE_TEXTURE, [60, 4, 4, 1, 2, 0x10, 4, 1, 0]);
	add(
		standInSessionWords,
		OP_BEGIN_RENDER_PASS,
		[60, 0, 0xffffffff, 0, 0, 0x3f800000, 0x3f800000, 0x3f800000, 5, 0, 0],
	);
	add(standInSessionWords, OP_END_RENDER_PASS, []);
	add(standInSessionWords, OP_SUBMIT, []);
	const standInPassWords = [];
	add(
		standInPassWords,
		OP_BEGIN_RENDER_PASS,
		[60, 0, 0xffffffff, 0, 0, 0x3f800000, 0x3f800000, 0x3f800000, 5, 0, 0],
	);
	add(standInPassWords, OP_END_RENDER_PASS, []);
	add(standInPassWords, OP_SUBMIT, []);
	standInSession.execute(
		Uint32Array.from(standInSessionWords),
		0,
		standInSessionWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	const standInCapture = device.createTexture({
		size: [4, 4],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	standInSession.setCaptureTarget(standInCapture);
	standInSession.execute(
		Uint32Array.from(standInPassWords),
		0,
		standInPassWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	standInSession.clearCaptureTarget();
	const standInReadback = device.createBuffer({
		size: 4 * 256,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const standInEncoder = device.createCommandEncoder();
	standInEncoder.copyTextureToBuffer(
		{ texture: standInCapture },
		{ buffer: standInReadback, bytesPerRow: 256, rowsPerImage: 4 },
		{ width: 4, height: 4 },
	);
	device.queue.submit([standInEncoder.finish()]);
	await standInReadback.mapAsync(GPUMapMode.READ);
	const standInBytes = new Uint8Array(standInReadback.getMappedRange());
	check(
		standInBytes[0] === 0 &&
			standInBytes[1] === 0 &&
			standInBytes[2] === 255 &&
			standInBytes[3] === 255,
		'the resolve stand-in did not reach the capture target',
	);
	standInReadback.unmap();
	standInReadback.destroy();
	standInCapture.destroy();
	standInSession.destroy();
	canvasContext.unconfigure();

	// Bytes of a texture replaced before its work finishes stay in the memory total until it frees.
	const retireSession = replay.create(device, null, 'rgba8unorm');
	retireSession.setCallbacks({ generator: () => true });
	const retireWords = [];
	add(retireWords, OP_CREATE_TEXTURE, [70, 4, 4, 1, 2, 0x02 | 0x01, 1, 1, 0]);
	add(retireWords, OP_DESTROY_TEXTURE, [70]);
	retireSession.execute(
		Uint32Array.from(retireWords),
		0,
		retireWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		retireSession.stats().textureBytes > 0,
		'retired texture bytes left the total before the submit',
	);
	const retireSubmit = [];
	add(retireSubmit, OP_SUBMIT, []);
	retireSession.execute(
		Uint32Array.from(retireSubmit),
		0,
		retireSubmit.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	await waitFor(
		() => retireSession.stats().textureBytes === 0,
		'retired texture bytes did not leave the total after the GPU finished',
	);
	retireSession.destroy();

	// A texture id gets a new token each time a texture takes it, so wrappers refresh on replacement.
	const tokenSession = replay.create(device, null, 'rgba8unorm');
	tokenSession.setCallbacks({ generator: () => true });
	check(tokenSession.textureToken(80) === 0, 'a missing texture reported a token');
	const makeTokenTexture = [];
	add(makeTokenTexture, OP_CREATE_TEXTURE, [80, 1, 1, 1, 2, 0x02 | 0x01, 1, 1, 0]);
	tokenSession.execute(
		Uint32Array.from(makeTokenTexture),
		0,
		makeTokenTexture.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	const firstToken = tokenSession.textureToken(80);
	check(firstToken > 0, 'a created texture had no token');
	const replaceTokenTexture = [makeTokenTexture[0], ...makeTokenTexture.slice(1)];
	tokenSession.execute(
		Uint32Array.from(replaceTokenTexture),
		0,
		replaceTokenTexture.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		tokenSession.textureToken(80) > firstToken,
		'replacing a texture id did not give it a new token',
	);
	const destroyTokenTexture = [];
	add(destroyTokenTexture, OP_DESTROY_TEXTURE, [80]);
	tokenSession.execute(
		Uint32Array.from(destroyTokenTexture),
		0,
		destroyTokenTexture.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(tokenSession.textureToken(80) === 0, 'a destroyed texture kept its token');
	tokenSession.destroy();

	// Compute pipeline slots dispatch when ready and skip while pending.
	const computeSession = replay.create(device, null, 'rgba8unorm');
	const computeModule = device.createShaderModule({
		label: 'replay compute shader',
		code: `
@group(0) @binding(0) var<storage, read_write> values: array<u32>;
@compute @workgroup_size(1, 1, 1)
fn main() {
	values[0] = values[0] + 1u;
}`,
	});
	const computePipeline = device.createComputePipeline({
		label: 'replay compute pipeline',
		layout: 'auto',
		compute: { module: computeModule, entryPoint: 'main' },
	});
	computeSession.setCallbacks({
		layoutResolver(id) {
			if (id !== 7) return `missing layout ${id}`;
			computeSession.registerLayout(id, computePipeline.getBindGroupLayout(0));
			return true;
		},
		pipeline(op, operands) {
			if (op !== OP_CREATE_COMPUTE_PIPELINE) return;
			const id = operands[0];
			computeSession.setComputePipeline(id, id === 50 ? computePipeline : null);
		},
	});
	const computeMemory = new ArrayBuffer(256);
	new Uint32Array(computeMemory, 0, 1)[0] = 41;
	const computeControl = new ArrayBuffer(32);
	const computeSlots = new Int32Array(computeControl);
	const computeWords = [];
	add(computeWords, OP_CREATE_BUFFER, [40, 16, 0x80 | 0x04 | 0x08]);
	add(computeWords, OP_WRITE_BUFFER, [40, 0, 0, 4]);
	add(computeWords, OP_CREATE_BIND_GROUP, [41, 7, 1, 0, 0, 40, 0, 0]);
	add(computeWords, OP_CREATE_BUFFER, [42, 16, 0x08 | 0x01]);
	add(computeWords, OP_CREATE_COMPUTE_PIPELINE, [50, 0, 0]);
	add(computeWords, OP_CREATE_COMPUTE_PIPELINE, [51, 0, 0]);
	add(computeWords, OP_BEGIN_COMPUTE_PASS, [0, 0]);
	add(computeWords, OP_SET_COMPUTE_PIPELINE, [50]);
	add(computeWords, OP_SET_BIND_GROUP, [0, 41, 0]);
	add(computeWords, OP_DISPATCH, [1, 1, 1]);
	add(computeWords, OP_SET_COMPUTE_PIPELINE, [51]);
	add(computeWords, OP_DISPATCH, [1, 1, 1]);
	add(computeWords, OP_END_COMPUTE_PASS, []);
	add(computeWords, OP_COPY_BUFFER_TO_BUFFER, [40, 0, 42, 0, 4]);
	add(computeWords, OP_READ_BUFFER, [42, 0, 4, 64, 4]);
	add(computeWords, OP_SUBMIT, []);
	computeSession.execute(
		Uint32Array.from(computeWords),
		0,
		computeWords.length,
		computeMemory,
		computeControl,
		true,
		false,
	);
	await waitFor(() => computeSlots[4] === 1, 'the compute replay readback did not finish');
	check(
		new Uint32Array(computeMemory, 64, 1)[0] === 42,
		'the ready compute pipeline did not dispatch',
	);
	check(
		computeSession.stats().dispatches === 1,
		'the pending compute pipeline did not skip its dispatch',
	);
	computeSession.destroy();

	// Resolver and generator failures reach the caller with their messages.
	const failing = replay.create(device, null, 'rgba8unorm');
	failing.setCallbacks({
		layoutResolver(id) {
			return `missing layout ${id}`;
		},
		imageResolver(id) {
			return `missing image ${id}`;
		},
		generator(op) {
			if (op === 60) return 'release refused';
		},
	});
	const layoutFail = [];
	add(layoutFail, OP_CREATE_BIND_GROUP, [5, 77, 0]);
	expectThrow(
		() =>
			failing.execute(
				Uint32Array.from(layoutFail),
				0,
				layoutFail.length,
				new ArrayBuffer(0),
				new ArrayBuffer(32),
				true,
				false,
			),
		Error,
		'missing layout 77',
	);
	const imageFail = [];
	add(imageFail, OP_CREATE_TEXTURE, [11, 1, 1, 1, 2, 0x02, 1, 1, 0]);
	add(imageFail, OP_UPLOAD_IMAGE, [11, 0, 0, 0, 0, 1, 1, 88, 0, 0, 0]);
	expectThrow(
		() =>
			failing.execute(
				Uint32Array.from(imageFail),
				0,
				imageFail.length,
				new ArrayBuffer(0),
				new ArrayBuffer(32),
				true,
				false,
			),
		Error,
		'missing image 88',
	);
	const releaseFail = [];
	add(releaseFail, OP_CREATE_TEXTURE, [12, 1, 1, 1, 2, 0x02, 1, 1, 0]);
	add(releaseFail, OP_DESTROY_TEXTURE, [12]);
	expectThrow(
		() =>
			failing.execute(
				Uint32Array.from(releaseFail),
				0,
				releaseFail.length,
				new ArrayBuffer(0),
				new ArrayBuffer(32),
				true,
				false,
			),
		Error,
		'release refused',
	);
	failing.destroy();

	// A callback read before a later failing getter stays protected, and replacement takes effect.
	const callbackSession = replay.create(device, null, 'rgba8unorm');
	let firstPipelineCalls = 0;
	let secondPipelineCalls = 0;
	const failingCallbacks = {
		get pipeline() {
			return () => {
				firstPipelineCalls++;
			};
		},
		get generator() {
			const pressure = [];
			for (let index = 0; index < 20000; index++) pressure.push([index, index + 1]);
			throw new Error('generator getter failed');
		},
	};
	expectThrow(
		() => callbackSession.setCallbacks(failingCallbacks),
		Error,
		'generator getter failed',
	);
	const callbackWords = [];
	add(callbackWords, OP_CREATE_RENDER_PIPELINE, [3, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
	callbackSession.execute(
		Uint32Array.from(callbackWords),
		0,
		callbackWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(firstPipelineCalls === 1, 'a callback read before a failing getter was not kept');
	callbackSession.setCallbacks({
		pipeline() {
			secondPipelineCalls++;
		},
	});
	callbackSession.execute(
		Uint32Array.from(callbackWords),
		0,
		callbackWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(
		secondPipelineCalls === 1 && firstPipelineCalls === 1,
		'replacing replay callbacks did not replace the pipeline callback',
	);
	callbackSession.destroy();

	// Destroy during a callback is deferred until replay returns; reentrant execute is refused.
	const destroySession = replay.create(device, null, 'rgba8unorm');
	let destroyedInCallback = false;
	let statsAfterDestroy = '';
	destroySession.setCallbacks({
		pipeline() {
			destroySession.destroy();
			destroyedInCallback = true;
			try {
				destroySession.stats();
			} catch (error) {
				statsAfterDestroy = String(error);
			}
		},
	});
	destroySession.execute(
		Uint32Array.from(callbackWords),
		0,
		callbackWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(destroyedInCallback, 'the destroy callback did not run');
	check(
		statsAfterDestroy.includes('destroyed'),
		'a method allowed after destroy during a callback',
	);
	expectThrow(() => destroySession.stats(), Error, 'destroyed');

	const reentrant = replay.create(device, null, 'rgba8unorm');
	let reentrantError = '';
	let timerReentrantError = '';
	reentrant.setCallbacks({
		pipeline() {
			try {
				reentrant.execute(
					new Uint32Array(0),
					0,
					0,
					new ArrayBuffer(0),
					new ArrayBuffer(32),
					true,
					false,
				);
			} catch (error) {
				reentrantError = String(error);
			}
			try {
				reentrant.timerReady();
			} catch (error) {
				timerReentrantError = String(error);
			}
		},
	});
	reentrant.execute(
		Uint32Array.from(callbackWords),
		0,
		callbackWords.length,
		new ArrayBuffer(0),
		new ArrayBuffer(32),
		true,
		false,
	);
	check(reentrantError.includes('already executing'), 'a reentrant replay execute was accepted');
	check(
		timerReentrantError.includes('executing'),
		'a timer query was allowed during a reentrant callback',
	);
	reentrant.destroy();

	// Destroying a session with a pending readback releases it without delivering bytes.
	const pending = replay.create(device, null, 'rgba8unorm');
	pending.setCallbacks({});
	const pendingMemory = new ArrayBuffer(64);
	const pendingControl = new ArrayBuffer(32);
	const pendingSlots = new Int32Array(pendingControl);
	const pendingWords = [];
	add(pendingWords, OP_CREATE_BUFFER, [1, 4, 0x08 | 0x01]);
	add(pendingWords, OP_READ_BUFFER, [1, 0, 4, 16, 0]);
	add(pendingWords, OP_SUBMIT, []);
	pending.execute(
		Uint32Array.from(pendingWords),
		0,
		pendingWords.length,
		pendingMemory,
		pendingControl,
		true,
		false,
	);
	pending.destroy();
	await new Promise((resolve) => hooks.setTimeout(resolve, 50));
	check(pendingSlots[0] === 0, 'a destroyed replay session delivered a pending readback');

	// A device without timestamp-query refuses the replay timer with the feature message.
	const noTimer = replay.create(device, null, 'rgba8unorm');
	noTimer.setCallbacks({});
	expectThrow(() => noTimer.startTimer(), Error, 'timestamp');
	noTimer.destroy();

	// A full timer ring reports an untimed frame, and queued results keep their order until consumed.
	const timerAdapter = await hooks.gpu.requestAdapter({ featureLevel: 'compatibility' });
	check(timerAdapter !== null, 'no adapter for the replay timer test');
	if (timerAdapter.features.has('timestamp-query')) {
		const timerDevice = await timerAdapter.requestDevice({
			requiredFeatures: ['timestamp-query'],
		});
		const timerSession = replay.create(timerDevice, null, 'rgba8unorm');
		timerSession.setCallbacks({});
		timerSession.startTimer();
		const timerWords = [];
		add(timerWords, OP_BEGIN_COMPUTE_PASS, [0, 0]);
		add(timerWords, OP_END_COMPUTE_PASS, []);
		add(timerWords, OP_SUBMIT, []);
		const timerList = Uint32Array.from(timerWords);
		const timerMemory = new ArrayBuffer(64);
		const timerControl = new ArrayBuffer(32);
		const timerStarted = [];
		for (let index = 0; index < 5; index++) {
			const started = timerSession.beginTimerFrame(200 + index);
			timerStarted.push(started);
			if (!started) break;
			timerSession.execute(timerList, 0, timerList.length, timerMemory, timerControl, true, false);
		}
		check(
			timerStarted.length === 5 && timerStarted[0] === true && timerStarted[4] === false,
			'a full replay timer ring did not report an untimed frame',
		);
		await waitFor(
			() => timerSession.timerReadyCount() >= 2,
			'two queued replay timer results did not finish',
		);
		check(timerSession.timerReadyCount() >= 2, 'the replay timer did not queue two results');
		const results = [];
		while (timerSession.timerReady()) {
			results.push(timerSession.timerResult());
			timerSession.consumeTimer();
		}
		check(
			timerSession.timerReady() === false && timerSession.timerResult() === null,
			'consuming replay timer results left one behind',
		);
		check(
			results.length >= 2 && results[0].frame === 200 && results[1].frame === 201,
			'the queued replay timer results are out of order',
		);
		check(
			results.every(
				(result) =>
					result.passCount === 1 &&
					Array.isArray(result.times) &&
					result.times.length > 0 &&
					Array.isArray(result.passLabels) &&
					Array.isArray(result.passScopes),
			),
			'a replay timer result is missing its passes',
		);
		check(timerSession.beginTimerFrame(300) === true, 'the timer refused a free slot');
		timerSession.cancelTimerFrame();
		check(
			timerSession.beginTimerFrame(301) === true,
			'cancelling an open timer frame left it open',
		);
		timerSession.execute(timerList, 0, timerList.length, timerMemory, timerControl, true, false);
		timerSession.destroy();
		timerDevice.destroy();
	}
}

/** Timers that are always due must not hold back the news that the GPU has finished its work. */
async function finishesBehindBusyTimers(hooks, queue) {
	let busy = true;
	let turns = 0;
	const spin = () => {
		turns++;
		const end = hooks.now() + 3;
		while (hooks.now() < end) {
			// Busy for so long that another of these timers is due when this one ends.
		}
		if (busy) hooks.setTimeout(spin, 0);
	};
	for (let timer = 0; timer < 4; timer++) hooks.setTimeout(spin, 0);
	const finished = await Promise.race([
		queue.onSubmittedWorkDone().then(() => true),
		new Promise((resolve) => hooks.setTimeout(() => resolve(false), 3000)),
	]);
	busy = false;
	check(finished, `busy timers held back finished GPU work for ${turns} turns`);
}

async function runWebGpuTests() {
	const hooks = globalThis.__null3dHost;
	const gpu = hooks.gpu;
	check(gpu !== null && typeof gpu === 'object', 'the WebGPU hook object is missing');
	check(globalThis.navigator?.gpu === gpu, 'navigator.gpu is not the WebGPU hook object');
	check(typeof gpu.requestAdapter === 'function', 'requestAdapter is not a function');
	check(
		typeof gpu.getPreferredCanvasFormat === 'function',
		'getPreferredCanvasFormat is not a function',
	);
	check(gpu.wgslLanguageFeatures instanceof Set, 'wgslLanguageFeatures is not a Set');
	check(gpu.wgslLanguageFeatures.size === 0, 'wgslLanguageFeatures is not empty');
	check(gpu.getPreferredCanvasFormat() === 'rgba8unorm', 'preferred canvas format differs');
	check(GPUBufferUsage.MAP_READ === 1 && GPUBufferUsage.COPY_DST === 8, 'GPUBufferUsage differs');
	check(
		GPUTextureUsage.RENDER_ATTACHMENT === 16 && GPUTextureUsage.TRANSIENT_ATTACHMENT === 32,
		'GPUTextureUsage differs',
	);
	check(GPUShaderStage.FRAGMENT === 2, 'GPUShaderStage differs');
	check(GPUMapMode.READ === 1 && GPUMapMode.WRITE === 2, 'GPUMapMode differs');

	let badLevelRejected = false;
	const badLevel = await gpu.requestAdapter({ featureLevel: 'bogus' }).then(
		() => null,
		() => {
			badLevelRejected = true;
			return null;
		},
	);
	check(!badLevelRejected && badLevel === null, 'an unknown feature level did not resolve null');

	const defaultAdapter = await gpu.requestAdapter();
	check(defaultAdapter !== null && typeof defaultAdapter === 'object', 'no default adapter');
	const defaultDevice = await defaultAdapter.requestDevice();
	check(
		defaultDevice.features.has('core-features-and-limits'),
		'a default core device lacks core-features-and-limits',
	);
	// A device takes memoryless render targets without asking for a feature, and refuses one that
	// is also sampled.
	defaultDevice.pushErrorScope('validation');
	defaultDevice
		.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TRANSIENT_ATTACHMENT,
		})
		.destroy();
	const transientError = await defaultDevice.popErrorScope();
	check(
		transientError === null,
		`a memoryless render target was refused: ${transientError?.message}`,
	);
	defaultDevice.pushErrorScope('validation');
	defaultDevice
		.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm',
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TRANSIENT_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING,
		})
		.destroy();
	check(
		(await defaultDevice.popErrorScope()) !== null,
		'a memoryless render target that is also sampled was accepted',
	);
	defaultDevice.destroy();

	const adapter = await gpu.requestAdapter({
		featureLevel: 'compatibility',
		powerPreference: 'high-performance',
	});
	check(adapter !== null && typeof adapter === 'object', 'no WebGPU adapter');
	check(adapter.features instanceof Set, 'adapter.features is not a Set');
	check([...adapter.features].length > 0, 'the adapter reports no features');
	check(
		typeof adapter.limits.maxStorageBuffersInVertexStage === 'number' &&
			typeof adapter.limits.maxStorageBuffersInFragmentStage === 'number' &&
			typeof adapter.limits.maxStorageTexturesInVertexStage === 'number' &&
			typeof adapter.limits.maxStorageTexturesInFragmentStage === 'number',
		'the adapter lacks the compatibility stage limits',
	);
	check(
		[...adapter.features].every((name) => typeof name === 'string'),
		'adapter feature names are not strings',
	);
	check(adapter.limits.maxBufferSize > 0, 'adapter maxBufferSize is not positive');
	check(adapter.limits.maxTextureDimension2D > 0, 'adapter maxTextureDimension2D is not positive');
	check(adapter.limits.maxBindGroups >= 4, 'adapter maxBindGroups is below four');
	check(typeof adapter.info.vendor === 'string', 'adapter info vendor is not a string');
	check(typeof adapter.info.architecture === 'string', 'adapter info architecture is not a string');
	check(typeof adapter.info.device === 'string', 'adapter info device is not a string');
	check(typeof adapter.info.description === 'string', 'adapter info description is not a string');

	const badFeature = await adapter.requestDevice({ requiredFeatures: ['not-a-feature'] }).then(
		() => null,
		(error) => error,
	);
	check(
		badFeature instanceof TypeError,
		'an unknown required feature did not reject with TypeError',
	);

	const device = await adapter.requestDevice({
		requiredLimits: {
			maxBufferSize: 1024 * 1024,
			maxStorageBufferBindingSize: 1024 * 1024,
			maxStorageBuffersInFragmentStage: adapter.limits.maxStorageBuffersInFragmentStage,
		},
	});
	check(device !== null && typeof device === 'object', 'no WebGPU device');
	check(
		device.queue !== null && typeof device.queue.writeBuffer === 'function',
		'the queue is missing',
	);
	check(
		device.features instanceof Set && device.features.size === 0,
		'a compatibility device with no requested features has features',
	);
	check(device.limits.maxBufferSize >= 1024 * 1024, 'device maxBufferSize is too small');
	check(
		typeof device.limits.maxStorageBuffersInVertexStage === 'number' &&
			typeof device.limits.maxStorageBuffersInFragmentStage === 'number' &&
			typeof device.limits.maxStorageTexturesInVertexStage === 'number' &&
			typeof device.limits.maxStorageTexturesInFragmentStage === 'number',
		'the device lacks the compatibility stage limits',
	);

	const readBuffer = device.createBuffer({
		label: 'read buffer',
		size: 16,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	check(readBuffer.size === 16, 'buffer.size differs');
	check(readBuffer.label === 'read buffer', 'buffer.label differs');
	check(
		readBuffer.usage === (GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ),
		'buffer.usage differs',
	);
	let unmapped = false;
	try {
		readBuffer.getMappedRange();
	} catch {
		unmapped = true;
	}
	check(unmapped, 'getMappedRange worked before mapping');
	device.queue.writeBuffer(readBuffer, 0, new Uint32Array([7, 8, 9, 10]));
	await readBuffer.mapAsync(GPUMapMode.READ);
	const mapped = readBuffer.getMappedRange();
	check(mapped instanceof ArrayBuffer && mapped.byteLength === 16, 'mapped range size differs');
	const words = new Uint32Array(mapped);
	check(
		words[0] === 7 && words[1] === 8 && words[2] === 9 && words[3] === 10,
		'mapped words differ',
	);
	readBuffer.unmap();
	readBuffer.destroy();
	let workDoneSettled = false;
	const submittedWorkDone = device.queue.onSubmittedWorkDone().then((value) => {
		workDoneSettled = true;
		return value;
	});
	check(submittedWorkDone instanceof Promise, 'onSubmittedWorkDone did not return a Promise');
	check(!workDoneSettled, 'onSubmittedWorkDone settled synchronously');
	check(
		(await submittedWorkDone) === undefined,
		'onSubmittedWorkDone did not resolve with undefined',
	);
	{
		const orderedSource = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
		});
		const orderedTarget = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		device.queue.writeBuffer(orderedSource, 0, new Uint32Array([11, 22, 33, 44]));
		const orderedEncoder = device.createCommandEncoder();
		orderedEncoder.copyBufferToBuffer(orderedSource, 0, orderedTarget, 0, 16);
		device.queue.submit([orderedEncoder.finish()]);
		let orderedSettled = false;
		const orderedDone = device.queue.onSubmittedWorkDone().then(() => {
			orderedSettled = true;
			return 'done';
		});
		check(!orderedSettled, 'onSubmittedWorkDone settled before its completion microtask');
		check((await orderedDone) === 'done', 'onSubmittedWorkDone on submitted work did not resolve');
		await orderedTarget.mapAsync(GPUMapMode.READ);
		const orderedWords = new Uint32Array(orderedTarget.getMappedRange());
		check(
			orderedWords[0] === 11 &&
				orderedWords[1] === 22 &&
				orderedWords[2] === 33 &&
				orderedWords[3] === 44,
			'the submitted copy was not visible after onSubmittedWorkDone',
		);
		orderedTarget.unmap();
		orderedTarget.destroy();
		orderedSource.destroy();
	}
	let observedCompletions = 0;
	device.queue.observeWorkDone(() => {
		observedCompletions++;
	});
	device.queue.requestWorkDone();
	check(observedCompletions === 0, 'the native work-done callback settled synchronously');
	const waitObserved = async (expected, message) => {
		const deadline = hooks.now() + 4000;
		while (observedCompletions !== expected && hooks.now() < deadline) {
			await new Promise((resolve) => hooks.setTimeout(resolve, 5));
		}
		check(observedCompletions === expected, message);
	};
	await waitObserved(1, 'the observed native work-done callback did not fire');
	const observedEncoder = device.createCommandEncoder();
	device.queue.submit([observedEncoder.finish()]);
	device.queue.requestWorkDone();
	device.queue.requestWorkDone();
	await waitObserved(3, 'the native work-done callback did not fire once per request');
	const destroyedMap = await readBuffer.mapAsync(GPUMapMode.READ).then(
		() => null,
		(error) => error,
	);
	check(destroyedMap instanceof Error, 'mapping a destroyed buffer did not reject');

	const sliceBuffer = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	device.queue.writeBuffer(sliceBuffer, 4, new Uint32Array([10, 20, 30, 40]), 1, 2);
	await sliceBuffer.mapAsync(GPUMapMode.READ);
	const sliceWords = new Uint32Array(sliceBuffer.getMappedRange());
	check(
		sliceWords[0] === 0 && sliceWords[1] === 20 && sliceWords[2] === 30 && sliceWords[3] === 0,
		'typed-array element offsets were not applied',
	);
	sliceBuffer.unmap();
	sliceBuffer.destroy();

	const partial = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	device.queue.writeBuffer(partial, 0, new Uint32Array([1, 2, 3, 4]));
	await partial.mapAsync(GPUMapMode.READ, 8, 8);
	const partialWords = new Uint32Array(partial.getMappedRange(8, 8));
	check(partialWords[0] === 3 && partialWords[1] === 4, 'partial mapped range differs');
	partial.unmap();
	partial.destroy();

	const writeBuffer = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
	});
	await writeBuffer.mapAsync(GPUMapMode.WRITE);
	const writeRange = writeBuffer.getMappedRange();
	new Uint8Array(writeRange).set([9, 8, 7, 6, 5, 4, 3, 2]);
	let transferError = null;
	try {
		writeRange.transfer();
	} catch (error) {
		transferError = error;
	}
	check(
		transferError instanceof TypeError,
		'transferring a mapped write range did not throw TypeError',
	);
	if (typeof writeRange.transferToFixedLength === 'function') {
		let fixedTransferError = null;
		try {
			writeRange.transferToFixedLength();
		} catch (error) {
			fixedTransferError = error;
		}
		check(
			fixedTransferError instanceof TypeError,
			'moving a mapped write range did not throw TypeError',
		);
	}
	let overlapError = null;
	try {
		writeBuffer.getMappedRange();
	} catch (error) {
		overlapError = error;
	}
	check(overlapError?.name === 'OperationError', 'an overlapping mapped range was accepted');
	let alignmentError = null;
	try {
		writeBuffer.getMappedRange(4, 4);
	} catch (error) {
		alignmentError = error;
	}
	check(alignmentError?.name === 'OperationError', 'an unaligned mapped range was accepted');
	let sizeError = null;
	try {
		writeBuffer.getMappedRange(0, 2);
	} catch (error) {
		sizeError = error;
	}
	check(sizeError?.name === 'OperationError', 'a misaligned mapped range size was accepted');
	writeBuffer.unmap();
	check(writeRange.byteLength === 0, 'the write mapped range was not detached on unmap');
	const writeReadback = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const writeEncoder = device.createCommandEncoder();
	writeEncoder.copyBufferToBuffer(writeBuffer, 0, writeReadback, 0, 16);
	device.queue.submit([writeEncoder.finish()]);
	await writeReadback.mapAsync(GPUMapMode.READ);
	const writeBytes = new Uint8Array(writeReadback.getMappedRange());
	check(
		writeBytes[0] === 9 &&
			writeBytes[1] === 8 &&
			writeBytes[2] === 7 &&
			writeBytes[3] === 6 &&
			writeBytes[7] === 2,
		'the write mapping bytes were not stored on unmap',
	);
	writeReadback.unmap();
	writeReadback.destroy();

	const immediateRead = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
	});
	const immediateMap = immediateRead.mapAsync(GPUMapMode.READ);
	immediateRead.unmap();
	const immediateAborted = await immediateMap.then(
		() => null,
		(error) => error,
	);
	check(
		immediateAborted?.name === 'AbortError',
		'unmap right after mapAsync did not reject with AbortError',
	);
	immediateRead.destroy();

	const pendingSource = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
	});
	const pendingRead = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
	});
	const pendingEncoder = device.createCommandEncoder();
	pendingEncoder.copyBufferToBuffer(pendingSource, 0, pendingRead, 0, 16);
	device.queue.submit([pendingEncoder.finish()]);
	const pendingMap = pendingRead.mapAsync(GPUMapMode.READ);
	pendingRead.unmap();
	const abortedByUnmap = await pendingMap.then(
		() => null,
		(error) => error,
	);
	check(
		abortedByUnmap?.name === 'AbortError',
		'unmap while mapping did not reject with AbortError',
	);
	pendingSource.destroy();

	const pendingDestroySource = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
	});
	const pendingDestroy = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
	});
	const pendingDestroyEncoder = device.createCommandEncoder();
	pendingDestroyEncoder.copyBufferToBuffer(pendingDestroySource, 0, pendingDestroy, 0, 16);
	device.queue.submit([pendingDestroyEncoder.finish()]);
	const pendingDestroyMap = pendingDestroy.mapAsync(GPUMapMode.READ);
	pendingDestroy.destroy();
	const abortedByDestroy = await pendingDestroyMap.then(
		() => null,
		(error) => error,
	);
	check(
		abortedByDestroy?.name === 'AbortError',
		'destroy while mapping did not reject with AbortError',
	);
	pendingDestroySource.destroy();

	const readMapping = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(readMapping, 0, new Uint32Array([1, 2, 3, 4]));
	await readMapping.mapAsync(GPUMapMode.READ);
	const readRange = readMapping.getMappedRange();
	let readTransferError = null;
	try {
		readRange.transfer();
	} catch (error) {
		readTransferError = error;
	}
	check(
		readTransferError instanceof TypeError,
		'transferring a mapped read range did not throw TypeError',
	);
	new Uint8Array(readRange)[0] = 99;
	readMapping.unmap();
	check(readRange.byteLength === 0, 'the read mapped range was not detached on unmap');
	await readMapping.mapAsync(GPUMapMode.READ);
	const secondReadRange = readMapping.getMappedRange();
	check(new Uint8Array(secondReadRange)[0] === 1, 'writes to a read mapping changed the buffer');
	let outsideError = null;
	try {
		readMapping.getMappedRange(8, 16);
	} catch (error) {
		outsideError = error;
	}
	check(outsideError?.name === 'OperationError', 'a mapped range outside the mapping was accepted');
	readMapping.unmap();
	readMapping.destroy();

	const destroyMapped = device.createBuffer({
		size: 8,
		usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
		mappedAtCreation: true,
	});
	const destroyRange = destroyMapped.getMappedRange();
	destroyMapped.destroy();
	check(destroyRange.byteLength === 0, 'destroy did not detach the mapped range');

	const invalidMap = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
	});
	const badOffset = await invalidMap.mapAsync(GPUMapMode.READ, 4, 8).then(
		() => null,
		(error) => error,
	);
	check(badOffset?.name === 'OperationError', 'an unaligned map offset did not reject');
	const badUsage = await invalidMap.mapAsync(GPUMapMode.WRITE).then(
		() => null,
		(error) => error,
	);
	check(badUsage?.name === 'OperationError', 'mapping without MAP_WRITE did not reject');
	invalidMap.destroy();

	const staging = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
		mappedAtCreation: true,
	});
	const stagingRange = staging.getMappedRange();
	check(
		stagingRange instanceof ArrayBuffer && stagingRange.byteLength === 16,
		'staging range differs',
	);
	new Uint8Array(stagingRange).set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
	staging.unmap();
	check(stagingRange.byteLength === 0, 'mappedAtCreation range was not detached');
	staging.destroy();

	const texture = device.createTexture({
		label: 'test texture',
		size: [4, 2, 1],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	check(texture.width === 4 && texture.height === 2, 'texture size differs');
	check(texture.depthOrArrayLayers === 1, 'texture depthOrArrayLayers differs');
	check(texture.format === 'rgba8unorm', 'texture format differs');
	check(texture.mipLevelCount === 1 && texture.sampleCount === 1, 'texture counts differ');
	check(texture.dimension === '2d', 'texture dimension differs');
	const view = texture.createView({ label: 'test view', dimension: '2d' });
	check(view !== null && typeof view === 'object', 'texture.createView returned no view');
	texture.destroy();

	// A six-layer texture made with a cube binding dimension can bind a cube view in compat mode.
	const cubeLayout = device.createBindGroupLayout({
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: 'unfilterable-float', viewDimension: 'cube' },
			},
		],
	});
	device.pushErrorScope('validation');
	const cubeTexture = device.createTexture({
		label: 'cube binding texture',
		size: [2, 2, 6],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.TEXTURE_BINDING,
		textureBindingViewDimension: 'cube',
	});
	const cubeView = cubeTexture.createView({ dimension: 'cube' });
	const cubeGroup = device.createBindGroup({
		layout: cubeLayout,
		entries: [{ binding: 0, resource: cubeView }],
	});
	const cubeError = await device.popErrorScope();
	check(cubeGroup !== null && typeof cubeGroup === 'object', 'the cube bind group was not created');
	check(
		cubeError === null,
		`a cube texture binding view dimension was ignored: ${cubeError?.message}`,
	);
	cubeTexture.destroy();

	const shader = device.createShaderModule({
		label: 'test shader',
		code: `@vertex fn vs(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
			var points = array<vec2f, 3>(vec2f(0.0, 0.5), vec2f(-0.5, -0.5), vec2f(0.5, -0.5));
			return vec4f(points[index], 0.0, 1.0);
		}
		@fragment fn fs() -> @location(0) vec4f {
			return vec4f(1.0, 0.0, 0.0, 1.0);
		}`,
	});
	check(shader.label === 'test shader', 'shader.label differs');
	const pipeline = await device.createRenderPipelineAsync({
		label: 'test pipeline',
		layout: 'auto',
		vertex: { module: shader, entryPoint: 'vs' },
		fragment: { module: shader, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
		primitive: { topology: 'triangle-list', cullMode: 'none' },
	});
	check(pipeline.label === 'test pipeline', 'pipeline.label differs');
	const syncPipeline = device.createRenderPipeline({
		label: 'sync pipeline',
		layout: 'auto',
		vertex: { module: shader, entryPoint: 'vs' },
		fragment: { module: shader, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
	});
	check(syncPipeline.label === 'sync pipeline', 'sync pipeline.label differs');
	const badPipeline = await device
		.createRenderPipelineAsync({
			layout: 'auto',
			vertex: { module: shader, entryPoint: 'missing_vertex' },
			fragment: { module: shader, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
		})
		.then(
			() => null,
			(error) => error,
		);
	check(badPipeline instanceof Error, 'an invalid pipeline did not reject');
	check(badPipeline instanceof GPUPipelineError, 'pipeline rejection is not a GPUPipelineError');
	check(badPipeline.name === 'GPUPipelineError', 'pipeline rejection is not a GPUPipelineError');
	check(badPipeline.reason === 'validation', 'pipeline rejection reason differs');

	const errorPromise = new Promise((resolve) => {
		device.onuncapturederror = (event) => resolve(event);
	});
	check(typeof device.onuncapturederror === 'function', 'onuncapturederror getter differs');
	const invalid = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
	invalid.destroy();
	device.queue.writeBuffer(invalid, 0, new Uint8Array(4));
	const errorEvent = await Promise.race([
		errorPromise,
		new Promise((resolve) => hooks.setTimeout(resolve, 2000)).then(() => {
			throw new Error('no uncaptured device error arrived');
		}),
	]);
	check(
		errorEvent instanceof GPUUncapturedErrorEvent,
		'the uncaptured error event has the wrong type',
	);
	const uncaptured = errorEvent.error;
	check(uncaptured instanceof Error, 'the uncaptured error event holds no Error');
	check(
		typeof uncaptured.message === 'string' && uncaptured.message.length > 0,
		'uncaptured error message is empty',
	);
	check(uncaptured.name.startsWith('GPU'), 'uncaptured error name differs');
	device.onuncapturederror = null;
	check(device.onuncapturederror === null, 'onuncapturederror null setter differs');
	await finishesBehindBusyTimers(hooks, device.queue);

	const canvasContext = hooks.createCanvasContext();
	check(
		canvasContext !== null && typeof canvasContext === 'object',
		'createCanvasContext returned no object',
	);
	check(
		hooks.createCanvasContext() !== canvasContext,
		'createCanvasContext returned the same cached context object',
	);
	check(
		!Object.hasOwn(canvasContext, 'canvasToken'),
		'the canvas context still reports a scene token property',
	);
	check(hooks.sceneCanvasToken() === 1, 'sceneCanvasToken is not the scene token');
	expectThrow(() => canvasContext.getCurrentTexture(), Error, 'not configured');
	expectThrow(() => canvasContext.configure({ device, format: 'bogus' }), TypeError, 'format');
	expectThrow(
		() => canvasContext.configure({ device, format: 'rgba8unorm', alphaMode: 'bogus' }),
		TypeError,
		'alphaMode',
	);
	canvasContext.resize(64, 32);
	canvasContext.configure({ device, format: 'rgba8unorm', alphaMode: 'opaque' });
	const canvasTexture = canvasContext.getCurrentTexture();
	check(
		canvasTexture.width === 64 &&
			canvasTexture.height === 32 &&
			canvasTexture.depthOrArrayLayers === 1 &&
			canvasTexture.format === 'rgba8unorm' &&
			canvasTexture.usage === GPUTextureUsage.RENDER_ATTACHMENT &&
			canvasTexture.dimension === '2d',
		'the canvas texture does not match the configuration',
	);
	check(
		canvasContext.getCurrentTexture() === canvasTexture,
		'getCurrentTexture returned a different object for the same frame',
	);
	const canvasConfiguration = canvasContext.getConfiguration();
	check(
		canvasConfiguration !== null &&
			canvasConfiguration.device === device &&
			canvasConfiguration.format === 'rgba8unorm' &&
			canvasConfiguration.usage === GPUTextureUsage.RENDER_ATTACHMENT &&
			canvasConfiguration.alphaMode === 'opaque' &&
			canvasConfiguration.colorSpace === 'srgb' &&
			Array.isArray(canvasConfiguration.viewFormats) &&
			canvasConfiguration.viewFormats.length === 0,
		'getConfiguration differs from the canvas configuration',
	);
	expectThrow(
		() => canvasContext.configure({ device, format: 'bgra8unorm', alphaMode: 'opaque' }),
		TypeError,
		'format',
	);
	check(
		canvasContext.getConfiguration().format === 'rgba8unorm' &&
			canvasContext.getCurrentTexture() === canvasTexture,
		'a failed configure changed the canvas state',
	);
	expectThrow(() => canvasContext.resize(0, 8), Error, 'positive');
	check(
		canvasContext.getCurrentTexture() === canvasTexture,
		'a failed resize changed the canvas texture',
	);
	expectThrow(
		() => canvasContext.configure({ device, format: 'rgba8unorm', colorSpace: 'display-p3' }),
		TypeError,
		'colorSpace',
	);
	expectThrow(
		() => canvasContext.configure({ device, format: 'rgba8unorm', toneMapping: 'standard' }),
		TypeError,
		'toneMapping',
	);
	expectThrow(
		() => canvasContext.configure({ device, format: 'rgba8unorm', viewFormats: ['bogus'] }),
		TypeError,
		'view format',
	);
	canvasContext.resize(96, 48);
	const resizedCanvas = canvasContext.getCurrentTexture();
	check(
		resizedCanvas.width === 96 && resizedCanvas.height === 48,
		'resizing did not update the canvas texture',
	);
	canvasContext.unconfigure();
	expectThrow(() => canvasContext.getCurrentTexture(), Error, 'not configured');
	canvasContext.resize(32, 24);
	canvasContext.configure({ device, format: 'rgba8unorm', alphaMode: 'premultiplied' });
	const premultipliedCanvas = canvasContext.getCurrentTexture();
	check(
		premultipliedCanvas.width === 32 && premultipliedCanvas.height === 24,
		'reconfiguring the canvas failed',
	);
	const premultipliedConfiguration = canvasContext.getConfiguration();
	check(
		premultipliedConfiguration.alphaMode === 'premultiplied' &&
			premultipliedConfiguration.device === device,
		'the premultiplied canvas configuration differs',
	);
	canvasContext.unconfigure();
	check(canvasContext.getConfiguration() === null, 'unconfigure did not clear the configuration');
	canvasContext.resize(16, 16);
	canvasContext.configure({
		device,
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT,
		viewFormats: ['rgba8unorm-srgb'],
	});
	const viewFormatConfiguration = canvasContext.getConfiguration();
	check(
		viewFormatConfiguration.viewFormats.length === 1 &&
			viewFormatConfiguration.viewFormats[0] === 'rgba8unorm-srgb',
		'viewFormats did not reach the canvas configuration',
	);
	const viewFormatTexture = canvasContext.getCurrentTexture();
	check(
		typeof viewFormatTexture.createView({ format: 'rgba8unorm-srgb' }) === 'object',
		'the canvas view format was not applied to its texture',
	);
	canvasContext.unconfigure();
	canvasContext.resize(8, 8);
	canvasContext.configure({
		device,
		format: 'rgba8unorm',
		usage: GPUTextureUsage.COPY_SRC,
	});
	const copyOnlyConfiguration = canvasContext.getConfiguration();
	check(
		copyOnlyConfiguration.usage === GPUTextureUsage.COPY_SRC,
		'a canvas configuration without RENDER_ATTACHMENT was changed',
	);
	check(
		canvasContext.getCurrentTexture().usage === GPUTextureUsage.COPY_SRC,
		'the canvas texture does not use the requested usage',
	);
	canvasContext.unconfigure();
	expectThrow(() => canvasContext.resize(0, 10), Error, 'positive');

	// Bind group layouts, pipeline layouts, samplers and bind groups.
	const frameBgl = device.createBindGroupLayout({
		label: 'frame layout',
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX,
				buffer: { type: 'uniform', hasDynamicOffset: false, minBindingSize: 16 },
			},
		],
	});
	check(frameBgl.label === 'frame layout', 'bind group layout label differs');
	const frameLayout = device.createPipelineLayout({
		label: 'frame pipeline layout',
		bindGroupLayouts: [frameBgl],
	});
	check(frameLayout.label === 'frame pipeline layout', 'pipeline layout label differs');
	const sampler = device.createSampler({
		label: 'frame sampler',
		addressModeU: 'repeat',
		addressModeV: 'clamp-to-edge',
		addressModeW: 'mirror-repeat',
		magFilter: 'linear',
		minFilter: 'linear',
		mipmapFilter: 'linear',
		lodMinClamp: 0,
		lodMaxClamp: 8,
		maxAnisotropy: 4,
	});
	check(sampler.label === 'frame sampler', 'sampler label differs');
	const textureBgl = device.createBindGroupLayout({
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				sampler: { type: 'filtering' },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: 'float', viewDimension: '2d', multisampled: false },
			},
		],
	});
	const defaultBgl = device.createBindGroupLayout({
		entries: [
			{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{
				binding: 3,
				visibility: GPUShaderStage.FRAGMENT,
				storageTexture: { format: 'rgba8unorm' },
			},
		],
	});
	check(typeof defaultBgl === 'object', 'bind group layout defaults were rejected');
	const boundTexture = device.createTexture({
		size: [2, 2, 1],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
	});
	const boundView = boundTexture.createView();
	const textureBindGroup = device.createBindGroup({
		label: 'texture bind group',
		layout: textureBgl,
		entries: [
			{ binding: 0, resource: sampler },
			{ binding: 1, resource: boundView },
		],
	});
	check(textureBindGroup.label === 'texture bind group', 'bind group label differs');
	expectThrow(
		() => device.createBindGroup({ label: 'missing layout', entries: [] }),
		TypeError,
		'layout',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [{ binding: 0, visibility: 1, buffer: { type: 'bogus' } }],
			}),
		TypeError,
		'buffer binding type',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [{ binding: 0, visibility: 1, buffer: { type: null } }],
			}),
		TypeError,
		'string',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [{ binding: 0, visibility: 2, sampler: { type: 'bogus' } }],
			}),
		TypeError,
		'sampler binding type',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [{ binding: 0, visibility: 2, texture: { sampleType: 'bogus' } }],
			}),
		TypeError,
		'texture sample type',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [{ binding: 0, visibility: 2, texture: { viewDimension: 'bogus' } }],
			}),
		TypeError,
		'texture view dimension',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [
					{ binding: 0, visibility: 2, storageTexture: { format: 'rgba8unorm', access: 'bogus' } },
				],
			}),
		TypeError,
		'storage texture access',
	);
	expectThrow(
		() =>
			device.createBindGroupLayout({
				entries: [
					{
						binding: 0,
						visibility: 2,
						storageTexture: { format: 'rgba8unorm', viewDimension: 'bogus' },
					},
				],
			}),
		TypeError,
		'texture view dimension',
	);
	expectThrow(() => device.createSampler({ magFilter: 'bogus' }), TypeError, 'filter');

	// Render pipeline with vertex buffers, blend state, depth stencil and an explicit layout.
	const frameShader = device.createShaderModule({
		code: `struct Uniforms { offset: vec2f, pad: vec2f };
		@group(0) @binding(0) var<uniform> uniforms: Uniforms;
		@vertex fn vs(@location(0) position: vec2f) -> @builtin(position) vec4f {
			return vec4f(position + uniforms.offset, 0.0, 1.0);
		}
		@fragment fn fs() -> @location(0) vec4f {
			return vec4f(0.2, 0.4, 0.6, 1.0);
		}`,
	});
	const renderPipelineFields = {
		label: 'frame pipeline',
		layout: frameLayout,
		vertex: {
			module: frameShader,
			entryPoint: 'vs',
			constants: {},
			buffers: [
				{
					arrayStride: 8,
					stepMode: 'vertex',
					attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
				},
			],
		},
		fragment: {
			module: frameShader,
			entryPoint: 'fs',
			constants: {},
			targets: [
				{
					format: 'rgba8unorm',
					blend: {
						color: {
							srcFactor: 'src-alpha',
							dstFactor: 'one-minus-src-alpha',
							operation: 'add',
						},
						alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
					},
					writeMask: 0xf,
				},
			],
		},
		primitive: {
			topology: 'triangle-list',
			frontFace: 'ccw',
			cullMode: 'none',
			unclippedDepth: false,
		},
		depthStencil: {
			format: 'depth24plus',
			depthWriteEnabled: true,
			depthCompare: 'less-equal',
			depthBias: 0,
			depthBiasSlopeScale: 0,
			depthBiasClamp: 0,
			stencilFront: { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' },
			stencilBack: { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' },
			stencilReadMask: 0xffffffff,
			stencilWriteMask: 0xffffffff,
		},
		multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false },
	};
	const framePipeline = device.createRenderPipeline(renderPipelineFields);
	check(framePipeline.label === 'frame pipeline', 'frame pipeline label differs');
	expectThrow(
		() =>
			device.createRenderPipeline({
				layout: 'auto',
				vertex: {
					module: frameShader,
					entryPoint: 'vs',
					buffers: [
						{
							arrayStride: 8,
							attributes: [{ shaderLocation: 0, offset: 0, format: 'bogus' }],
						},
					],
				},
			}),
		TypeError,
		'format',
	);

	const uniformBuffer = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([0, 0, 0, 0]));
	const frameBindGroup = device.createBindGroup({
		label: 'frame bind group',
		layout: frameBgl,
		entries: [{ binding: 0, resource: { buffer: uniformBuffer, offset: 0, size: 16 } }],
	});
	const vertexBuffer = device.createBuffer({
		size: 24,
		usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(vertexBuffer, 0, new Float32Array([-1, -1, 3, -1, -1, 3]));
	const indexBuffer = device.createBuffer({
		size: 8,
		usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(indexBuffer, 0, new Uint16Array([0, 1, 2, 0]));
	const drawIndirectBuffer = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(drawIndirectBuffer, 0, new Uint32Array([3, 1, 0, 0]));
	const drawIndexedIndirectBuffer = device.createBuffer({
		size: 20,
		usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(drawIndexedIndirectBuffer, 0, new Uint32Array([3, 1, 0, 0, 0]));
	const renderTarget = device.createTexture({
		size: [8, 8, 1],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	const depthTarget = device.createTexture({
		size: [8, 8, 1],
		format: 'depth24plus',
		usage: GPUTextureUsage.RENDER_ATTACHMENT,
	});
	const renderReadback = device.createBuffer({
		size: 8 * 256,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});

	const drawVariants = [
		['draw', (pass) => pass.draw(3)],
		['drawIndexed', (pass) => pass.drawIndexed(3)],
		['drawIndirect', (pass) => pass.drawIndirect(drawIndirectBuffer, 0)],
		['drawIndexedIndirect', (pass) => pass.drawIndexedIndirect(drawIndexedIndirectBuffer, 0)],
	];
	for (const [variant, record] of drawVariants) {
		device.pushErrorScope('validation');
		const frameEncoder = device.createCommandEncoder({ label: `frame encoder ${variant}` });
		const framePass = frameEncoder.beginRenderPass({
			label: `frame render pass ${variant}`,
			colorAttachments: [
				{
					view: renderTarget.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 1 },
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
			depthStencilAttachment: {
				view: depthTarget.createView(),
				depthClearValue: 1,
				depthLoadOp: 'clear',
				depthStoreOp: 'store',
			},
		});
		framePass.setPipeline(framePipeline);
		framePass.setBindGroup(0, frameBindGroup);
		framePass.setVertexBuffer(0, vertexBuffer);
		framePass.setIndexBuffer(indexBuffer, 'uint16');
		framePass.setViewport(0, 0, 8, 8, 0, 1);
		framePass.setScissorRect(0, 0, 8, 8);
		framePass.setBlendConstant({ r: 0, g: 0, b: 0, a: 1 });
		framePass.setStencilReference(0);
		record(framePass);
		framePass.end();
		frameEncoder.copyTextureToBuffer(
			{ texture: renderTarget, origin: { x: 0, y: 0, z: 0 } },
			{ buffer: renderReadback, offset: 0, bytesPerRow: 256, rowsPerImage: 8 },
			{ width: 8, height: 8, depthOrArrayLayers: 1 },
		);
		device.queue.submit([frameEncoder.finish()]);
		const variantError = await device.popErrorScope();
		check(
			variantError === null,
			`the ${variant} draw reported a validation error: ${variantError?.message}`,
		);
		await renderReadback.mapAsync(GPUMapMode.READ);
		const renderPixels = new Uint8Array(renderReadback.getMappedRange());
		const centerPixel = 4 * 256 + 4 * 4;
		check(
			renderPixels[centerPixel] === 51 &&
				renderPixels[centerPixel + 1] === 102 &&
				renderPixels[centerPixel + 2] === 153 &&
				renderPixels[centerPixel + 3] === 255,
			`the ${variant} draw did not paint the fragment color: ${Array.from(renderPixels.slice(centerPixel, centerPixel + 4))}`,
		);
		renderReadback.unmap();
	}
	renderReadback.destroy();

	// Dynamic offsets accept a typed array and the five-argument form.
	{
		const dynamicBgl = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.VERTEX,
					buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 },
				},
			],
		});
		const dynamicLayout = device.createPipelineLayout({ bindGroupLayouts: [dynamicBgl] });
		const dynamicPipeline = device.createRenderPipeline({
			...renderPipelineFields,
			label: 'dynamic frame pipeline',
			layout: dynamicLayout,
		});
		const dynamicBuffer = device.createBuffer({
			size: 512,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(dynamicBuffer, 0, new Float32Array([0, 0, 0, 0]));
		device.queue.writeBuffer(dynamicBuffer, 256, new Float32Array([0, 0, 0, 0]));
		const dynamicGroup = device.createBindGroup({
			layout: dynamicBgl,
			entries: [{ binding: 0, resource: { buffer: dynamicBuffer, size: 16 } }],
		});
		const forms = [
			['typed array', new Uint32Array([0])],
			['array-like form', { length: 1, 0: 0 }],
			['five-argument form', new Uint32Array([0, 256]), 0, 1],
			['five-argument nonzero start', new Uint32Array([0, 256]), 1, 1],
			['five-argument long data', new Uint32Array(2048), 0, 1],
		];
		for (const [label, ...args] of forms) {
			device.pushErrorScope('validation');
			const encoder = device.createCommandEncoder();
			const pass = encoder.beginRenderPass({
				colorAttachments: [
					{
						view: renderTarget.createView(),
						clearValue: { r: 0, g: 0, b: 0, a: 1 },
						loadOp: 'clear',
						storeOp: 'store',
					},
				],
				depthStencilAttachment: {
					view: depthTarget.createView(),
					depthClearValue: 1,
					depthLoadOp: 'clear',
					depthStoreOp: 'store',
				},
			});
			pass.setPipeline(dynamicPipeline);
			pass.setBindGroup(0, dynamicGroup, ...args);
			pass.setVertexBuffer(0, vertexBuffer);
			pass.draw(3);
			pass.end();
			device.queue.submit([encoder.finish()]);
			const error = await device.popErrorScope();
			check(error === null, `the ${label} dynamic offsets reported: ${error?.message}`);
		}
		device.pushErrorScope('validation');
		const zeroOffsetEncoder = device.createCommandEncoder();
		const zeroOffsetPass = zeroOffsetEncoder.beginRenderPass({
			colorAttachments: [
				{
					view: renderTarget.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 1 },
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
			depthStencilAttachment: {
				view: depthTarget.createView(),
				depthClearValue: 1,
				depthLoadOp: 'clear',
				depthStoreOp: 'store',
			},
		});
		zeroOffsetPass.setPipeline(framePipeline);
		zeroOffsetPass.setBindGroup(0, frameBindGroup, new Uint32Array(), 0, 0);
		zeroOffsetPass.end();
		device.queue.submit([zeroOffsetEncoder.finish()]);
		const zeroOffsetError = await device.popErrorScope();
		check(
			zeroOffsetError === null,
			`the zero-count dynamic offsets reported: ${zeroOffsetError?.message}`,
		);
		const rejectOffsetPass = device.createCommandEncoder().beginRenderPass({
			colorAttachments: [
				{
					view: renderTarget.createView(),
					clearValue: { r: 0, g: 0, b: 0, a: 1 },
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
		});
		expectThrows(
			() => rejectOffsetPass.setBindGroup(0, dynamicGroup, new Uint32Array([0]), 1, 1),
			'out of bounds',
		);
		expectThrows(
			() => rejectOffsetPass.setBindGroup(0, dynamicGroup, { length: 4294967295 }),
			'too many dynamic offsets',
		);
		expectThrows(
			() => rejectOffsetPass.setBindGroup(0, dynamicGroup, new Uint32Array([0, 256]), 0, 2048),
			'too many dynamic offsets',
		);
		expectThrows(
			() => rejectOffsetPass.setBindGroup(0, dynamicGroup, new Uint32Array([0]), 0, 2),
			'out of bounds',
		);
		expectThrows(
			() =>
				rejectOffsetPass.setBindGroup(0, dynamicGroup, { length: 4294967298, 0: 0 }, 4294967296, 1),
			'range is too large',
		);
		expectThrows(
			() =>
				rejectOffsetPass.setBindGroup(0, dynamicGroup, { length: 4294967298, 0: 0 }, 4294967295, 2),
			'range is too large',
		);
		rejectOffsetPass.end();
		dynamicBuffer.destroy();
	}

	// Texture uploads and texture copies.
	const uploadTexture = device.createTexture({
		size: [4, 2, 1],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
	});
	const uploadData = new Uint8Array(32);
	uploadData.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255], 0);
	uploadData.set([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160], 16);
	device.queue.writeTexture(
		{ texture: uploadTexture, mipLevel: 0, origin: { x: 0, y: 0, z: 0 } },
		uploadData,
		{ offset: 0, bytesPerRow: 16, rowsPerImage: 2 },
		{ width: 4, height: 2, depthOrArrayLayers: 1 },
	);
	const uploadReadback = device.createBuffer({
		size: 512,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const uploadEncoder = device.createCommandEncoder();
	uploadEncoder.copyTextureToBuffer(
		{ texture: uploadTexture },
		{ buffer: uploadReadback, bytesPerRow: 256, rowsPerImage: 2 },
		[4, 2],
	);
	device.queue.submit([uploadEncoder.finish()]);
	await uploadReadback.mapAsync(GPUMapMode.READ);
	const uploadBytes = new Uint8Array(uploadReadback.getMappedRange());
	check(
		uploadBytes[0] === 255 &&
			uploadBytes[1] === 0 &&
			uploadBytes[4] === 0 &&
			uploadBytes[5] === 255 &&
			uploadBytes[256] === 10 &&
			uploadBytes[260] === 50,
		'the writeTexture bytes were not copied back correctly',
	);
	uploadReadback.unmap();
	uploadReadback.destroy();
	uploadTexture.destroy();

	// External image copies from decoded bitmap objects.
	{
		const externalTexture = device.createTexture({
			size: [4, 2, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		device.queue.writeTexture(
			{ texture: externalTexture },
			new Uint8Array(32).fill(7),
			{ offset: 0, bytesPerRow: 16, rowsPerImage: 2 },
			{ width: 4, height: 2, depthOrArrayLayers: 1 },
		);
		const bitmap = {
			width: 3,
			height: 2,
			format: 'rgba8',
			data: new Uint8ClampedArray([
				1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
			]),
		};
		device.queue.copyExternalImageToTexture(
			{ source: bitmap, origin: { x: 1, y: 0 } },
			{ texture: externalTexture, mipLevel: 0, origin: { x: 1, y: 1, z: 0 } },
			[2, 1],
		);
		const copyReadback = device.createBuffer({
			size: 512,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const copyEncoder = device.createCommandEncoder();
		copyEncoder.copyTextureToBuffer(
			{ texture: externalTexture },
			{ buffer: copyReadback, bytesPerRow: 256, rowsPerImage: 2 },
			[4, 2],
		);
		device.queue.submit([copyEncoder.finish()]);
		await copyReadback.mapAsync(GPUMapMode.READ);
		const copied = new Uint8Array(copyReadback.getMappedRange());
		check(
			copied[0] === 7 &&
				copied[3] === 7 &&
				copied[12] === 7 &&
				copied[15] === 7 &&
				copied[256] === 7 &&
				copied[260] === 5 &&
				copied[261] === 6 &&
				copied[262] === 7 &&
				copied[263] === 8 &&
				copied[264] === 9 &&
				copied[265] === 10 &&
				copied[266] === 11 &&
				copied[267] === 12 &&
				copied[268] === 7 &&
				copied[271] === 7,
			`the external image copy bytes differ: ${Array.from(copied.slice(256, 272))}`,
		);
		copyReadback.unmap();
		copyReadback.destroy();
		externalTexture.destroy();
		const bgraSource = {
			width: 1,
			height: 1,
			format: 'bgra8',
			data: new Uint8ClampedArray([10, 20, 30, 40]),
		};
		const bgraTexture = device.createTexture({
			size: [2, 1, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		device.queue.copyExternalImageToTexture(
			{ source: bgraSource },
			{ texture: bgraTexture },
			[1, 1],
		);
		const bgraReadback = device.createBuffer({
			size: 256,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const bgraEncoder = device.createCommandEncoder();
		bgraEncoder.copyTextureToBuffer(
			{ texture: bgraTexture },
			{ buffer: bgraReadback, bytesPerRow: 256, rowsPerImage: 1 },
			[1, 1],
		);
		device.queue.submit([bgraEncoder.finish()]);
		await bgraReadback.mapAsync(GPUMapMode.READ);
		const bgraBytes = new Uint8Array(bgraReadback.getMappedRange());
		check(
			bgraBytes[0] === 30 && bgraBytes[1] === 20 && bgraBytes[2] === 10 && bgraBytes[3] === 40,
			'the BGRA external image copy was not swapped to RGBA',
		);
		bgraReadback.unmap();
		bgraReadback.destroy();
		bgraTexture.destroy();
		expectThrows(
			() =>
				device.queue.copyExternalImageToTexture(
					{
						source: {
							width: 2147483648,
							height: 2147483648,
							data: new Uint8Array(0),
						},
					},
					{ texture: externalTexture },
					[1, 1],
				),
			'pixels do not match',
		);
		expectThrows(
			() =>
				device.queue.copyExternalImageToTexture(
					{ source: bitmap },
					{ texture: externalTexture, origin: { x: 3, y: 1, z: 0 } },
					[2, 1],
				),
			'outside the texture',
		);
		const mipBitmap = {
			width: 2,
			height: 2,
			format: 'rgba8',
			data: new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
		};
		const mipTexture = device.createTexture({
			size: [4, 4, 1],
			mipLevelCount: 3,
			format: 'rgba8unorm',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		device.queue.copyExternalImageToTexture(
			{ source: mipBitmap },
			{ texture: mipTexture, mipLevel: 1, origin: { x: 0, y: 0, z: 0 } },
			[2, 2],
		);
		const mipReadback = device.createBuffer({
			size: 512,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const mipEncoder = device.createCommandEncoder();
		mipEncoder.copyTextureToBuffer(
			{ texture: mipTexture, mipLevel: 1 },
			{ buffer: mipReadback, bytesPerRow: 256, rowsPerImage: 2 },
			[2, 2],
		);
		device.queue.submit([mipEncoder.finish()]);
		await mipReadback.mapAsync(GPUMapMode.READ);
		const mipBytes = new Uint8Array(mipReadback.getMappedRange());
		check(
			mipBytes[0] === 1 &&
				mipBytes[1] === 2 &&
				mipBytes[2] === 3 &&
				mipBytes[3] === 4 &&
				mipBytes[4] === 5 &&
				mipBytes[7] === 8 &&
				mipBytes[256] === 9 &&
				mipBytes[259] === 12 &&
				mipBytes[260] === 13 &&
				mipBytes[263] === 16,
			`the mip-level external image copy bytes differ: ${Array.from(mipBytes.slice(0, 8))} / ${Array.from(mipBytes.slice(256, 264))}`,
		);
		mipReadback.unmap();
		mipReadback.destroy();
		mipTexture.destroy();

		// flipY reverses the source rows, with and without a source origin.
		const flipBitmap = {
			width: 3,
			height: 2,
			format: 'rgba8',
			data: new Uint8ClampedArray([
				10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255, 40, 40, 40, 255, 50, 50, 50, 255, 60, 60,
				60, 255,
			]),
		};
		const flipCases = [
			['whole image', undefined, [40, 50, 10, 20]],
			['source origin', { x: 1, y: 0 }, [50, 60, 20, 30]],
		];
		for (const [label, origin, expected] of flipCases) {
			const flipTexture = device.createTexture({
				size: [2, 2, 1],
				format: 'rgba8unorm',
				usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
			});
			device.queue.copyExternalImageToTexture(
				{ source: flipBitmap, origin, flipY: true },
				{ texture: flipTexture },
				[2, 2],
			);
			const flipReadback = device.createBuffer({
				size: 512,
				usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
			});
			const flipEncoder = device.createCommandEncoder();
			flipEncoder.copyTextureToBuffer(
				{ texture: flipTexture },
				{ buffer: flipReadback, bytesPerRow: 256, rowsPerImage: 2 },
				[2, 2],
			);
			device.queue.submit([flipEncoder.finish()]);
			await flipReadback.mapAsync(GPUMapMode.READ);
			const flipBytes = new Uint8Array(flipReadback.getMappedRange());
			check(
				flipBytes[0] === expected[0] &&
					flipBytes[4] === expected[1] &&
					flipBytes[256] === expected[2] &&
					flipBytes[260] === expected[3],
				`the ${label} flipY external image copy differs: ${Array.from(flipBytes.slice(0, 8))} / ${Array.from(flipBytes.slice(256, 264))}`,
			);
			flipReadback.unmap();
			flipReadback.destroy();
			flipTexture.destroy();
		}

		// A BGRA destination takes the swapped channel order; sRGB formats pass bytes through.
		const bgraDestination = device.createTexture({
			size: [1, 1, 1],
			format: 'bgra8unorm',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		const srgbDestination = device.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm-srgb',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		const channelSource = {
			width: 1,
			height: 1,
			format: 'rgba8-srgb',
			data: new Uint8ClampedArray([10, 20, 30, 40]),
		};
		device.queue.copyExternalImageToTexture(
			{ source: channelSource },
			{ texture: bgraDestination },
			[1, 1],
		);
		device.queue.copyExternalImageToTexture(
			{ source: channelSource },
			{ texture: srgbDestination },
			[1, 1],
		);
		const channelReadback = device.createBuffer({
			size: 512,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const channelEncoder = device.createCommandEncoder();
		channelEncoder.copyTextureToBuffer(
			{ texture: bgraDestination },
			{ buffer: channelReadback, bytesPerRow: 256, rowsPerImage: 1 },
			[1, 1],
		);
		channelEncoder.copyTextureToBuffer(
			{ texture: srgbDestination },
			{ buffer: channelReadback, offset: 16, bytesPerRow: 256, rowsPerImage: 1 },
			[1, 1],
		);
		device.queue.submit([channelEncoder.finish()]);
		await channelReadback.mapAsync(GPUMapMode.READ);
		const channelBytes = new Uint8Array(channelReadback.getMappedRange());
		check(
			channelBytes[0] === 30 &&
				channelBytes[1] === 20 &&
				channelBytes[2] === 10 &&
				channelBytes[3] === 40 &&
				channelBytes[16] === 10 &&
				channelBytes[17] === 20 &&
				channelBytes[18] === 30 &&
				channelBytes[19] === 40,
			`the destination channel-order external image copy differs: ${Array.from(channelBytes.slice(0, 4))} / ${Array.from(channelBytes.slice(16, 20))}`,
		);
		channelReadback.unmap();
		channelReadback.destroy();
		bgraDestination.destroy();
		srgbDestination.destroy();
		const subarrayTexture = device.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
		});
		const paddedPixel = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
		device.queue.copyExternalImageToTexture(
			{ source: { width: 1, height: 1, data: paddedPixel.subarray(4) } },
			{ texture: subarrayTexture },
			[1, 1],
		);
		const subarrayReadback = device.createBuffer({
			size: 512,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const subarrayEncoder = device.createCommandEncoder();
		subarrayEncoder.copyTextureToBuffer(
			{ texture: subarrayTexture },
			{ buffer: subarrayReadback, bytesPerRow: 256, rowsPerImage: 1 },
			[1, 1],
		);
		device.queue.submit([subarrayEncoder.finish()]);
		await subarrayReadback.mapAsync(GPUMapMode.READ);
		const subarrayBytes = new Uint8Array(subarrayReadback.getMappedRange());
		check(
			subarrayBytes[0] === 5 &&
				subarrayBytes[1] === 6 &&
				subarrayBytes[2] === 7 &&
				subarrayBytes[3] === 8,
			`the subarray external image bytes differ: ${Array.from(subarrayBytes.slice(0, 4))}`,
		);
		subarrayReadback.unmap();
		subarrayReadback.destroy();
		const detachingPixels = new Uint8Array([1, 2, 3, 4]);
		let detachGetterRan = false;
		const detachingSource = {
			width: 1,
			height: 1,
			data: detachingPixels,
			get format() {
				detachGetterRan = true;
				detachingPixels.buffer.transfer();
				return 'rgba8';
			},
		};
		expectThrows(() =>
			device.queue.copyExternalImageToTexture(
				{ source: detachingSource },
				{ texture: subarrayTexture },
				[1, 1],
			),
		);
		check(detachGetterRan, 'the detaching external image getter did not run');
		subarrayTexture.destroy();
		const noCopyTexture = device.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.TEXTURE_BINDING,
		});
		expectThrows(
			() =>
				device.queue.copyExternalImageToTexture(
					{ source: bgraSource },
					{ texture: noCopyTexture },
					[1, 1],
				),
			'COPY_DST',
		);
		expectThrows(
			() =>
				device.queue.copyExternalImageToTexture(
					{ source: bgraSource },
					{ texture: bgraTexture },
					[2, 1],
				),
			'outside the image',
		);
		expectThrows(
			() =>
				device.queue.copyExternalImageToTexture(
					{ source: { width: 1, height: 1, data: new Uint8Array(3) } },
					{ texture: bgraTexture },
					[1, 1],
				),
			'pixels do not match',
		);
		expectThrows(
			() =>
				device.queue.copyExternalImageToTexture(
					{ source: bgraSource },
					{ texture: bgraTexture, mipLevel: 1 },
					[1, 1],
				),
			'no such mip level',
		);
		noCopyTexture.destroy();
	}

	// Query sets and timestamp writes, when the adapter offers timestamps.
	if (adapter.features.has('timestamp-query')) {
		const timestampAdapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
		check(timestampAdapter !== null, 'no adapter for timestamp queries');
		const timestampDevice = await timestampAdapter.requestDevice({
			requiredFeatures: ['timestamp-query'],
		});
		check(
			timestampDevice.features.has('timestamp-query'),
			'the timestamp device lacks timestamp-query',
		);
		const querySet = timestampDevice.createQuerySet({
			label: 'timer',
			type: 'timestamp',
			count: 4,
		});
		check(
			querySet.label === 'timer' && querySet.type === 'timestamp' && querySet.count === 4,
			'the query set properties differ',
		);
		const resolveBuffer = timestampDevice.createBuffer({
			size: 32,
			usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
		});
		const stampReadback = timestampDevice.createBuffer({
			size: 32,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const stampTarget = timestampDevice.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm',
			usage: GPUTextureUsage.RENDER_ATTACHMENT,
		});
		timestampDevice.pushErrorScope('validation');
		const stampEncoder = timestampDevice.createCommandEncoder();
		const stampPass = stampEncoder.beginRenderPass({
			colorAttachments: [
				{
					view: stampTarget.createView(),
					clearValue: [0, 0, 0, 1],
					loadOp: 'clear',
					storeOp: 'store',
				},
			],
			timestampWrites: {
				querySet,
				beginningOfPassWriteIndex: 0,
				endOfPassWriteIndex: 1,
			},
		});
		stampPass.end();
		const stampCompute = stampEncoder.beginComputePass({
			timestampWrites: {
				querySet,
				beginningOfPassWriteIndex: 2,
				endOfPassWriteIndex: 3,
			},
		});
		stampCompute.end();
		stampEncoder.resolveQuerySet(querySet, 0, 4, resolveBuffer, 0);
		stampEncoder.copyBufferToBuffer(resolveBuffer, 0, stampReadback, 0, 32);
		timestampDevice.queue.submit([stampEncoder.finish()]);
		const stampError = await timestampDevice.popErrorScope();
		check(
			stampError === null,
			`the timestamp pass reported a validation error: ${stampError?.message}`,
		);
		await timestampDevice.queue.onSubmittedWorkDone();
		await stampReadback.mapAsync(GPUMapMode.READ);
		const stampWords = new Uint32Array(stampReadback.getMappedRange());
		check(
			stampWords.some((word) => word !== 0),
			'resolveQuerySet wrote no timestamp words',
		);
		stampReadback.unmap();
		stampReadback.destroy();
		resolveBuffer.destroy();
		stampTarget.destroy();
		querySet.destroy();
		expectThrows(
			() => timestampDevice.createQuerySet({ type: 'timestamp', count: 0 }),
			'at least one query',
		);
		expectThrows(
			() => timestampDevice.createQuerySet({ type: 'bogus', count: 1 }),
			'query set type',
		);
		const missingWrites = timestampDevice.createCommandEncoder();
		expectThrows(
			() =>
				missingWrites.beginComputePass({
					timestampWrites: { beginningOfPassWriteIndex: 0 },
				}),
			'needs a querySet',
		);
		const wrongDeviceQuerySet = timestampDevice.createQuerySet({
			type: 'timestamp',
			count: 1,
		});
		const otherEncoder = device.createCommandEncoder();
		expectThrows(
			() =>
				otherEncoder.resolveQuerySet(
					wrongDeviceQuerySet,
					0,
					1,
					device.createBuffer({
						size: 8,
						usage: GPUBufferUsage.QUERY_RESOLVE,
					}),
					0,
				),
			'another device',
		);
		wrongDeviceQuerySet.destroy();

		const liveQuerySet = timestampDevice.createQuerySet({ type: 'timestamp', count: 4 });
		const destroyedSet = timestampDevice.createQuerySet({ type: 'timestamp', count: 2 });
		destroyedSet.destroy();
		destroyedSet.destroy();
		const destroyedEncoder = timestampDevice.createCommandEncoder();
		const destroyedResolve = timestampDevice.createBuffer({
			size: 16,
			usage: GPUBufferUsage.QUERY_RESOLVE,
		});
		expectThrows(
			() => destroyedEncoder.resolveQuerySet(destroyedSet, 0, 1, destroyedResolve, 0),
			'destroyed',
		);
		expectThrows(
			() =>
				destroyedEncoder.beginComputePass({
					timestampWrites: {
						querySet: destroyedSet,
						beginningOfPassWriteIndex: 0,
						endOfPassWriteIndex: 1,
					},
				}),
			'destroyed',
		);
		destroyedResolve.destroy();
		const rangeEncoder = timestampDevice.createCommandEncoder();
		expectThrows(
			() =>
				rangeEncoder.beginComputePass({
					timestampWrites: { querySet: liveQuerySet, beginningOfPassWriteIndex: 4 },
				}),
			'outside the query set',
		);
		expectThrows(
			() =>
				rangeEncoder.beginComputePass({
					timestampWrites: { querySet: liveQuerySet, endOfPassWriteIndex: 4 },
				}),
			'outside the query set',
		);
		expectThrows(
			() =>
				rangeEncoder.beginComputePass({
					timestampWrites: {
						querySet: liveQuerySet,
						beginningOfPassWriteIndex: 1,
						endOfPassWriteIndex: 1,
					},
				}),
			'must differ',
		);
		expectThrows(
			() => rangeEncoder.beginComputePass({ timestampWrites: { querySet: liveQuerySet } }),
			'beginning or ending',
		);
		const noResolveUsage = timestampDevice.createBuffer({
			size: 32,
			usage: GPUBufferUsage.COPY_DST,
		});
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 0, 1, noResolveUsage, 0),
			'QUERY_RESOLVE',
		);
		noResolveUsage.destroy();
		const tinyResolve = timestampDevice.createBuffer({
			size: 8,
			usage: GPUBufferUsage.QUERY_RESOLVE,
		});
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 0, 2, tinyResolve, 0),
			'outside the buffer',
		);
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 0, 1, tinyResolve, 4),
			'multiple of 8',
		);
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 4, 1, tinyResolve, 0),
			'outside the query set',
		);
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 3, 2, tinyResolve, 0),
			'outside the query set',
		);
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 0, 0, tinyResolve, 0),
			'at least one query',
		);
		tinyResolve.destroy();
		const otherResolve = device.createBuffer({
			size: 8,
			usage: GPUBufferUsage.QUERY_RESOLVE,
		});
		expectThrows(
			() => rangeEncoder.resolveQuerySet(liveQuerySet, 0, 1, otherResolve, 0),
			'another device',
		);
		otherResolve.destroy();
		liveQuerySet.destroy();
		const plainAdapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
		check(plainAdapter !== null, 'no plain adapter for query validation');
		const plainDevice = await plainAdapter.requestDevice();
		check(
			!plainDevice.features.has('timestamp-query'),
			'the plain device unexpectedly has timestamp-query',
		);
		expectThrows(
			() => plainDevice.createQuerySet({ type: 'timestamp', count: 1 }),
			'timestamp-query',
		);
		plainDevice.destroy();
		timestampDevice.destroy();
	}

	// Occlusion query sets resolve into buffers like timestamp query sets.
	{
		const occlusionSet = device.createQuerySet({
			label: 'occlusion',
			type: 'occlusion',
			count: 2,
		});
		check(
			occlusionSet.label === 'occlusion' &&
				occlusionSet.type === 'occlusion' &&
				occlusionSet.count === 2,
			'the occlusion query set properties differ',
		);
		const occlusionResolve = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
		});
		const occlusionReadback = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		device.pushErrorScope('validation');
		const occlusionEncoder = device.createCommandEncoder();
		occlusionEncoder.resolveQuerySet(occlusionSet, 0, 2, occlusionResolve, 0);
		occlusionEncoder.copyBufferToBuffer(occlusionResolve, 0, occlusionReadback, 0, 16);
		device.queue.submit([occlusionEncoder.finish()]);
		const occlusionError = await device.popErrorScope();
		check(
			occlusionError === null,
			`the occlusion query resolve reported: ${occlusionError?.message}`,
		);
		await device.queue.onSubmittedWorkDone();
		await occlusionReadback.mapAsync(GPUMapMode.READ);
		const occlusionWords = new Uint32Array(occlusionReadback.getMappedRange());
		check(
			occlusionWords.length === 4,
			'the resolved occlusion query output is shorter than expected',
		);
		occlusionReadback.unmap();
		occlusionReadback.destroy();
		occlusionResolve.destroy();
		occlusionSet.destroy();
	}

	// A cleared canvas texture can be submitted and copied back on the windowless host.
	canvasContext.resize(8, 8);
	canvasContext.configure({
		device,
		format: 'rgba8unorm',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	const submittedCanvasTexture = canvasContext.getCurrentTexture();
	const presentStatsBefore = hooks.gpu.presentStats();
	check(
		typeof presentStatsBefore.frames === 'number' &&
			typeof presentStatsBefore.surfacePresents === 'number',
		'presentStats returned no counters',
	);
	device.queue.submit([]);
	await new Promise((resolve) => hooks.setTimeout(resolve, 10));
	check(
		hooks.gpu.presentStats().frames === presentStatsBefore.frames,
		'an empty submit presented the canvas',
	);
	const canvasReadback = device.createBuffer({
		size: 8 * 256,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const firstCanvasEncoder = device.createCommandEncoder();
	const firstCanvasPass = firstCanvasEncoder.beginRenderPass({
		colorAttachments: [
			{
				view: submittedCanvasTexture.createView(),
				clearValue: [1, 0, 0, 1],
				loadOp: 'clear',
				storeOp: 'store',
			},
		],
	});
	firstCanvasPass.end();
	device.queue.submit([firstCanvasEncoder.finish()]);
	check(
		canvasContext.getCurrentTexture() === submittedCanvasTexture,
		'the first submit of a frame presented the canvas early',
	);
	const canvasEncoder = device.createCommandEncoder();
	const canvasPass = canvasEncoder.beginRenderPass({
		colorAttachments: [
			{
				view: submittedCanvasTexture.createView(),
				clearValue: [0, 1, 0, 1],
				loadOp: 'clear',
				storeOp: 'store',
			},
		],
	});
	canvasPass.end();
	canvasEncoder.copyTextureToBuffer(
		{ texture: submittedCanvasTexture },
		{ buffer: canvasReadback, bytesPerRow: 256, rowsPerImage: 8 },
		[8, 8],
	);
	device.queue.submit([canvasEncoder.finish()]);
	check(
		canvasContext.getCurrentTexture() === submittedCanvasTexture,
		'a getCurrentTexture after a submit presented the canvas early',
	);
	await canvasReadback.mapAsync(GPUMapMode.READ);
	const canvasBytes = new Uint8Array(canvasReadback.getMappedRange());
	check(
		canvasBytes[1040] === 0 &&
			canvasBytes[1041] === 255 &&
			canvasBytes[1042] === 0 &&
			canvasBytes[1043] === 255,
		'the canvas clear colour was not copied back',
	);
	canvasReadback.unmap();
	canvasReadback.destroy();
	await new Promise((resolve) => hooks.setTimeout(resolve, 10));
	const presentStatsAfter = hooks.gpu.presentStats();
	check(
		presentStatsAfter.frames === presentStatsBefore.frames + 1,
		'a two-submit canvas frame did not present exactly once',
	);
	check(
		presentStatsAfter.surfacePresents === presentStatsBefore.surfacePresents &&
			presentStatsAfter.surfacePresentFailures === 0,
		'the windowless canvas called wgpuSurfacePresent',
	);
	const nextCanvasTexture = canvasContext.getCurrentTexture();
	check(
		nextCanvasTexture !== submittedCanvasTexture,
		'presentation did not expire the canvas texture',
	);
	canvasContext.unconfigure();

	// Two drawn frames executed before the deferred present of the first runs must present twice:
	// the second frame's begin flushes the first frame's pending present before it acquires its texture.
	{
		const frameCanvas = hooks.createCanvasContext();
		frameCanvas.resize(4, 4);
		frameCanvas.configure({
			device,
			format: 'rgba8unorm',
			alphaMode: 'opaque',
			usage: GPUTextureUsage.RENDER_ATTACHMENT,
		});
		const frameSession = hooks.gpuReplay.create(device, frameCanvas, 'rgba8unorm');
		frameSession.setCallbacks({});
		const frameWords = [];
		frameWords.push(
			(12 << 8) | 16,
			0,
			0xffffffff,
			0xffffffff,
			0,
			0,
			0x3f800000,
			0x3f800000,
			0x3f800000,
			5,
			0,
			0,
		);
		frameWords.push((1 << 8) | 25);
		frameWords.push((1 << 8) | 63);
		const frameList = Uint32Array.from(frameWords);
		const frameMemory = new ArrayBuffer(0);
		const frameControl = new ArrayBuffer(32);
		const frameBefore = hooks.gpu.presentStats();
		frameSession.execute(frameList, 0, frameList.length, frameMemory, frameControl, true, false);
		const firstFrameTexture = frameCanvas.getCurrentTexture();
		frameSession.execute(frameList, 0, frameList.length, frameMemory, frameControl, true, false);
		check(
			hooks.gpu.presentStats().frames === frameBefore.frames + 1,
			'the second frame begin did not present the pending first frame',
		);
		check(
			frameCanvas.getCurrentTexture() !== firstFrameTexture,
			'the second frame reused the first frame texture before its present',
		);
		await new Promise((resolve) => hooks.setTimeout(resolve, 10));
		const frameAfter = hooks.gpu.presentStats();
		check(
			frameAfter.frames === frameBefore.frames + 2,
			`two drawn frames produced ${frameAfter.frames - frameBefore.frames} presents`,
		);
		check(
			frameAfter.surfacePresents === frameBefore.surfacePresents &&
				frameAfter.surfacePresentFailures === 0,
			'the two windowless frames called wgpuSurfacePresent',
		);
		frameSession.destroy();
		frameCanvas.unconfigure();
	}

	// A frame requested during a frame callback is held until the callback returns. The present task
	// queued by that callback's submit then runs before the next frame task, even when the callback
	// works longer than the display interval.
	{
		const orderCanvas = hooks.createCanvasContext();
		orderCanvas.resize(4, 4);
		orderCanvas.configure({
			device,
			format: 'rgba8unorm',
			alphaMode: 'opaque',
			usage: GPUTextureUsage.RENDER_ATTACHMENT,
		});
		const orderBefore = hooks.gpu.presentStats();
		let presentsDuringCallback = -1;
		let presentsAtNextFrame = -1;
		await new Promise((resolve, reject) => {
			const timeout = hooks.setTimeout(
				() => reject(new Error('the frame ordering callbacks did not run')),
				3000,
			);
			hooks.requestFrame(() => {
				hooks.requestFrame(() => {
					presentsAtNextFrame = hooks.gpu.presentStats().frames - orderBefore.frames;
					hooks.clearTimeout(timeout);
					resolve();
				});
				// Let the display clock pass its next tick while this callback still runs.
				const until = hooks.now() + 40;
				while (hooks.now() < until) {
					// Wait for the next display tick.
				}
				const texture = orderCanvas.getCurrentTexture();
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
				presentsDuringCallback = hooks.gpu.presentStats().frames - orderBefore.frames;
			});
		});
		check(
			presentsDuringCallback === 0,
			`the frame presented during its callback (${presentsDuringCallback} presents)`,
		);
		check(
			presentsAtNextFrame === 1,
			`the next frame task ran before the present task (${presentsAtNextFrame} presents seen)`,
		);
		await new Promise((resolve) => hooks.setTimeout(resolve, 10));
		check(
			hooks.gpu.presentStats().frames === orderBefore.frames + 1,
			'the ordered frame presented more than once',
		);
		orderCanvas.unconfigure();
	}

	// Compute pipelines, bind group layout lookup and dispatches.
	const computeShader = device.createShaderModule({
		code: `@group(0) @binding(0) var<storage, read_write> values: array<u32>;
		override offset: u32 = 10u;
		@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) id: vec3u) {
			values[id.x] = id.x + offset;
		}`,
	});
	const computePipeline = await device.createComputePipelineAsync({
		label: 'compute pipeline',
		layout: 'auto',
		compute: { module: computeShader, entryPoint: 'main', constants: { offset: 20 } },
	});
	check(computePipeline.label === 'compute pipeline', 'compute pipeline label differs');
	const syncComputePipeline = device.createComputePipeline({
		layout: 'auto',
		compute: { module: computeShader, entryPoint: 'main', constants: { offset: 20 } },
	});
	check(syncComputePipeline.label === '', 'the sync compute pipeline label should be empty');
	const autoComputeLayout = computePipeline.getBindGroupLayout(0);
	check(autoComputeLayout !== null && typeof autoComputeLayout === 'object', 'no compute layout');
	const storageBuffer = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
	});
	const computeReadback = device.createBuffer({
		size: 16,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	const computeBindGroup = device.createBindGroup({
		label: 'compute bind group',
		layout: autoComputeLayout,
		entries: [{ binding: 0, resource: { buffer: storageBuffer } }],
	});
	const computeEncoder = device.createCommandEncoder();
	const computePass = computeEncoder.beginComputePass({ label: 'compute pass' });
	computePass.setPipeline(computePipeline);
	computePass.setBindGroup(0, computeBindGroup);
	computePass.dispatchWorkgroups(1);
	computePass.end();
	computeEncoder.copyBufferToBuffer(storageBuffer, 0, computeReadback, 0, 16);
	device.queue.submit([computeEncoder.finish()]);
	await computeReadback.mapAsync(GPUMapMode.READ);
	const computeWords = new Uint32Array(computeReadback.getMappedRange());
	check(
		computeWords[0] === 20 &&
			computeWords[1] === 21 &&
			computeWords[2] === 22 &&
			computeWords[3] === 23,
		'the compute dispatch output or pipeline constant differs',
	);
	computeReadback.unmap();
	computeReadback.destroy();

	// Error scopes capture validation errors and resolve with null when clean.
	device.pushErrorScope('validation');
	const tinySource = device.createBuffer({
		size: 4,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
	});
	const tinyDestination = device.createBuffer({
		size: 4,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
	});
	const badEncoder = device.createCommandEncoder();
	badEncoder.copyBufferToBuffer(tinySource, 0, tinyDestination, 0, 8);
	device.queue.submit([badEncoder.finish()]);
	const captured = await device.popErrorScope();
	check(
		captured instanceof GPUValidationError,
		`an error scope did not capture a GPUValidationError: ${captured}`,
	);
	check(
		new GPUOutOfMemoryError('out of memory') instanceof GPUOutOfMemoryError &&
			new GPUInternalError('internal') instanceof GPUInternalError,
		'the GPU error constructors are not distinct',
	);
	tinySource.destroy();
	tinyDestination.destroy();
	device.pushErrorScope('validation');
	const noError = await device.popErrorScope();
	check(noError === null, 'a clean error scope did not resolve with null');
	device.pushErrorScope('validation');
	device.createTexture({
		label: 'invalid mip count',
		size: [1, 1, 1],
		format: 'rgba8unorm',
		usage: GPUTextureUsage.TEXTURE_BINDING,
		mipLevelCount: 99,
	});
	const invalidTextureError = await device.popErrorScope();
	check(
		invalidTextureError instanceof GPUValidationError,
		`an invalid texture did not produce a GPUValidationError: ${invalidTextureError}`,
	);
	expectThrow(() => device.pushErrorScope('bogus'), TypeError, 'filter');

	const featureAdapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
	const featureChoice = [
		'texture-formats-tier2',
		'texture-compression-bc-sliced-3d',
		'subgroup-size-control',
		'shader-f16',
	].find((name) => featureAdapter.features.has(name));
	if (featureChoice) {
		const featureDevice = await featureAdapter.requestDevice({
			requiredFeatures: [featureChoice],
		});
		check(featureDevice.features.has(featureChoice), 'a device lacks its requested feature');
		check(
			!featureDevice.features.has('core-features-and-limits'),
			'a compatibility device reported core-features-and-limits',
		);
		if (featureChoice === 'texture-formats-tier2') {
			check(
				featureDevice.features.has('texture-formats-tier1') &&
					featureDevice.features.has('rg11b10ufloat-renderable'),
				'a device lacks the dependencies of texture-formats-tier2',
			);
		}
		if (featureChoice === 'texture-compression-bc-sliced-3d') {
			check(
				featureDevice.features.has('texture-compression-bc'),
				'a device lacks the dependency of texture-compression-bc-sliced-3d',
			);
		}
		if (featureChoice === 'subgroup-size-control') {
			check(
				featureDevice.features.has('subgroups'),
				'a device lacks the dependency of subgroup-size-control',
			);
		}
		featureDevice.destroy();
	}
	const unsupportedAdapter = await gpu.requestAdapter({ featureLevel: 'compatibility' });
	const knownFeatures = [
		'core-features-and-limits',
		'depth-clip-control',
		'depth32float-stencil8',
		'texture-compression-bc',
		'texture-compression-bc-sliced-3d',
		'texture-compression-etc2',
		'texture-compression-astc',
		'texture-compression-astc-sliced-3d',
		'timestamp-query',
		'indirect-first-instance',
		'shader-f16',
		'rg11b10ufloat-renderable',
		'bgra8unorm-storage',
		'float32-filterable',
		'float32-blendable',
		'clip-distances',
		'dual-source-blending',
		'subgroups',
		'texture-formats-tier1',
		'texture-formats-tier2',
		'primitive-index',
		'texture-component-swizzle',
		'subgroup-size-control',
		'texture-compression-unaligned',
		'atomic-vec2u-min-max',
	];
	const missingFeature = knownFeatures.find((name) => !unsupportedAdapter.features.has(name));
	if (missingFeature) {
		const unsupportedError = await unsupportedAdapter
			.requestDevice({ requiredFeatures: [missingFeature] })
			.then(
				() => null,
				(error) => error,
			);
		check(
			unsupportedError instanceof TypeError,
			'a known feature the adapter lacks did not reject with TypeError',
		);
	}

	const adapter2 = await gpu.requestAdapter({ featureLevel: 'compatibility' });
	const device2 = await adapter2.requestDevice();
	const lostInfo = device2.lost.then((info) => info);
	check(device2.lost instanceof Promise, 'device.lost is not a Promise');
	device2.destroy();
	const lost = await lostInfo;
	check(lost instanceof GPUDeviceLostInfo, 'device.lost info has the wrong type');
	check(lost.reason === 'destroyed', 'device.lost reason differs');
	check(
		typeof lost.message === 'string' && lost.message.length > 0,
		'device.lost message is empty',
	);

	await runGpuReplayTests(hooks, device);
	device.destroy();
}

globalThis.__startHostHookTests = () => {
	(async () => {
		try {
			await runHostHookTests();
			globalThis.__hostHookTestsError = '';
		} catch (error) {
			const failure =
				error && typeof error === 'object'
					? [
							error.name ? String(error.name) : 'Error',
							error.message ? String(error.message) : '',
							error.stack ? String(error.stack) : '',
						]
							.filter((part) => part.length > 0)
							.join('\n')
					: String(error);
			globalThis.__hostHookTestsError = failure;
		} finally {
			globalThis.__hostHookTestsDone = true;
		}
	})();
};
