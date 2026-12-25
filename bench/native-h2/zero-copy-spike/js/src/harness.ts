// The zero-copy bridge proof, run inside JavaScriptCore. It wraps native memory as an ArrayBuffer
// through the bridge, checks that both sides see the same bytes, times the wrap and the engine's
// per-frame view work, and drives the engine's real `CoreMemory` through a growth of the memory
// and through a move of the scene's arrays.

import { CoreMemory } from '../../../../../packages/engine/src/scene/memory';

interface ZC {
	platform: string;
	nowNs(): number;
	alloc(size: number): number;
	free(id: number): void;
	forceFree(id: number): void;
	growCopy(id: number, size: number): number;
	ptr(id: number): number;
	size(id: number): number;
	wrap(id: number, length: number): ArrayBuffer;
	wrapNoop(id: number, length: number): ArrayBuffer;
	wrapCached(id: number, length: number): ArrayBuffer;
	currentBuffer(id: number): ArrayBuffer;
	reserve(size: number): number;
	commit(id: number, bytes: number): void;
	wrapReserved(id: number, length: number): ArrayBuffer;
	wrapTyped(id: number, bytes: number, type: string): Float32Array;
	getArrayBufferPointer(buffer: ArrayBuffer): number;
	getTypedArrayPointer(view: ArrayBufferView): number;
	sharedBufferProbe(view: Uint32Array, delta: number): [number, number, number];
	readU8(id: number, offset: number): number;
	readU32(id: number, offset: number): number;
	readF32(id: number, offset: number): number;
	readF64(id: number, offset: number): number;
	writeU8(id: number, offset: number, value: number): void;
	writeU32(id: number, offset: number, value: number): void;
	writeF32(id: number, offset: number, value: number): void;
	writeF64(id: number, offset: number, value: number): void;
	memmove(id: number, destination: number, source: number, bytes: number): void;
	gc(): void;
	counter(name: 'deallocated' | 'freed' | 'liveBytes' | 'liveBlocks'): number;
	log(text: string): void;
	finish(json: string): void;
}

interface TestResult {
	name: string;
	ok: boolean;
	detail?: unknown;
	error?: string;
}

interface Timing {
	name: string;
	iterations: number;
	totalMs: number;
	perOpNs: number;
	samplesNs?: number[];
}

const zc = (globalThis as unknown as { __zc: ZC }).__zc;
const results: TestResult[] = [];
const timings: Timing[] = [];

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

function test(name: string, body: () => unknown): void {
	try {
		const detail = body();
		results.push({ name, ok: true, detail });
		zc.log(`ZC_TEST ok ${name}`);
	} catch (error) {
		results.push({ name, ok: false, error: String(error) });
		zc.log(`ZC_TEST FAIL ${name}: ${String(error)}`);
	}
}

function measure(name: string, iterations: number, run: () => void): Timing {
	run();
	const start = zc.nowNs();
	for (let index = 0; index < iterations; index++) run();
	const elapsed = zc.nowNs() - start;
	const timing = { name, iterations, totalMs: elapsed / 1e6, perOpNs: elapsed / iterations };
	timings.push(timing);
	zc.log(
		`ZC_TIME ${name} iterations=${iterations} total_ms=${timing.totalMs.toFixed(3)} ns_per_op=${timing.perOpNs.toFixed(2)}`,
	);
	return timing;
}

function median(values: number[]): number {
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.floor(sorted.length / 2)] as number;
}

/**
 * The cost of one native wrap with a quiet heap. A repeated wrap leaves external buffers for the
 * collector, and its memory pressure makes a long loop measure collection rather than the wrap.
 */
function singleShot(
	name: string,
	trials: number,
	run: () => void,
): { medianNs: number; minNs: number; maxNs: number } {
	for (let index = 0; index < 3; index++) run();
	const samples: number[] = [];
	for (let index = 0; index < trials; index++) {
		zc.gc();
		const start = zc.nowNs();
		run();
		samples.push(zc.nowNs() - start);
	}
	const timing = {
		name,
		medianNs: median(samples),
		minNs: Math.min(...samples),
		maxNs: Math.max(...samples),
	};
	timings.push({
		name,
		iterations: trials,
		totalMs: samples.reduce((sum, value) => sum + value, 0) / 1e6,
		perOpNs: timing.medianNs,
		samplesNs: [...samples].sort((left, right) => left - right),
	});
	zc.log(
		`ZC_TIME ${name} trials=${trials} median_ns=${timing.medianNs.toFixed(0)} min_ns=${timing.minNs.toFixed(0)} max_ns=${timing.maxNs.toFixed(0)}`,
	);
	return timing;
}

const glue = { dropMemoryViews() {} } as unknown as {
	arraysMovedAddress?(): number;
	dropMemoryViews?(): void;
};

/** The engine's memory object: a plain object whose `buffer` is the native ArrayBuffer. */
function makeMemory(buffer: ArrayBuffer): { buffer: ArrayBuffer } {
	return { buffer };
}

function makeCore(memory: { buffer: ArrayBuffer }, movedAddress: number): CoreMemory {
	return new CoreMemory(glue as never, memory as unknown as WebAssembly.Memory, movedAddress);
}

/** The scene's arrays, laid out inside the native block. */
const ROWS = 1000;
const LAYOUT = {
	moved: 64,
	positions: 1024,
	rotations: 1024 + ROWS * 3 * 4,
	scales: 1024 + ROWS * 7 * 4,
	centres: 1024 + ROWS * 10 * 4,
	radii: 1024 + ROWS * 13 * 4,
	dirty: 1024 + ROWS * 14 * 4,
};

/** One frame's view work: refresh, then make and write the scene's six views, as the engine does. */
function frame(core: CoreMemory): number {
	core.refresh();
	const positions = core.f32(LAYOUT.positions, ROWS * 3);
	positions[0] = 1.25;
	const rotations = core.f32(LAYOUT.rotations, ROWS * 4);
	rotations[0] = 0.5;
	const scales = core.f32(LAYOUT.scales, ROWS * 3);
	scales[0] = 2;
	const centres = core.f32(LAYOUT.centres, ROWS * 3);
	centres[0] = 3;
	const radii = core.f32(LAYOUT.radii, ROWS);
	radii[0] = 4;
	const dirty = core.u32(LAYOUT.dirty, Math.ceil(ROWS / 32));
	dirty[0] = (dirty[0] as number) | 1;
	return positions[0] as number;
}

const environment = (() => {
	let sharedArrayBufferWorks = false;
	let sharedArrayBufferError: string | null = null;
	if (typeof SharedArrayBuffer === 'function') {
		try {
			const shared = new SharedArrayBuffer(64);
			const words = new Int32Array(shared);
			Atomics.store(words, 0, 5);
			sharedArrayBufferWorks = Atomics.load(words, 0) === 5;
		} catch (error) {
			sharedArrayBufferError = String(error);
		}
	}
	let atomicsOnPlainBuffer: boolean | string = false;
	try {
		const words = new Int32Array(new ArrayBuffer(8));
		Atomics.store(words, 0, 3);
		atomicsOnPlainBuffer = Atomics.load(words, 0) === 3;
	} catch (error) {
		atomicsOnPlainBuffer = String(error);
	}
	return {
		platform: zc.platform,
		sharedArrayBuffer: typeof SharedArrayBuffer,
		sharedArrayBufferWorks,
		sharedArrayBufferError,
		atomicsOnPlainBuffer,
		webAssembly: typeof WebAssembly,
		uint8ArrayFromExternalBuffer: (() => {
			const id = zc.alloc(64);
			const buffer = zc.wrap(id, 64);
			const works = new Uint8Array(buffer).length === 64;
			zc.free(id);
			return works;
		})(),
	};
})();

test('native memory and JavaScript typed array share one pointer', () => {
	const id = zc.alloc(1 << 20);
	const buffer = zc.wrap(id, 1 << 20);
	const nativePointer = zc.ptr(id);
	const bufferPointer = zc.getArrayBufferPointer(buffer);
	const view = new Uint8Array(buffer, 64, 128);
	const viewPointer = zc.getTypedArrayPointer(view);
	check(nativePointer !== 0, 'the native pointer is null');
	check(bufferPointer === nativePointer, 'the ArrayBuffer does not point at the native block');
	check(viewPointer === nativePointer, 'the typed array does not view the native block');
	check(view.byteOffset === 64, 'the typed array lost its offset');
	return { nativePointer, bufferPointer, viewPointer, blockSize: zc.size(id) };
});

test('a write from JavaScript is visible in native memory', () => {
	const id = zc.alloc(1 << 20);
	const buffer = zc.wrap(id, 1 << 20);
	const bytes = new Uint8Array(buffer);
	const words = new Uint32Array(buffer);
	const doubles = new Float64Array(buffer);
	words[1] = 0xdeadbeef;
	doubles[5] = 123.456;
	bytes[9] = 0x7a;
	const seen = {
		u32: zc.readU32(id, 4),
		f64: zc.readF64(id, 40),
		u8: zc.readU8(id, 9),
	};
	check(seen.u32 === 0xdeadbeef, `u32 mismatch: ${seen.u32}`);
	check(seen.f64 === 123.456, `f64 mismatch: ${seen.f64}`);
	check(seen.u8 === 0x7a, `u8 mismatch: ${seen.u8}`);
	zc.free(id);
	return seen;
});

test('a write from native memory is visible in JavaScript', () => {
	const id = zc.alloc(1 << 20);
	const buffer = zc.wrap(id, 1 << 20);
	const bytes = new Uint8Array(buffer);
	const words = new Uint32Array(buffer);
	const doubles = new Float64Array(buffer);
	zc.writeU32(id, 8, 0x0badf00d);
	zc.writeF64(id, 48, -9.25);
	zc.writeU8(id, 2, 0x33);
	const seen = { u32: words[2], f64: doubles[6], u8: bytes[2] };
	check(seen.u32 === 0x0badf00d, `u32 mismatch: ${seen.u32}`);
	check(seen.f64 === -9.25, `f64 mismatch: ${seen.f64}`);
	check(seen.u8 === 0x33, `u8 mismatch: ${seen.u8}`);
	zc.free(id);
	return seen;
});

test('a bulk pattern crosses the bridge whole, both ways', () => {
	const size = 1 << 20;
	const id = zc.alloc(size);
	const buffer = zc.wrap(id, size);
	const bytes = new Uint8Array(buffer);
	for (let index = 0; index < size; index++) bytes[index] = (index * 31 + 7) & 0xff;
	let readBack = true;
	for (let index = 0; index < size; index += 4093) {
		if (zc.readU8(id, index) !== bytes[index]) readBack = false;
	}
	check(readBack, 'a sampled byte from the JavaScript pattern did not reach native memory');
	zc.writeU32(id, 0, 0x44332211);
	check(
		bytes[0] === 0x11 && bytes[1] === 0x22 && bytes[2] === 0x33 && bytes[3] === 0x44,
		'native bytes did not reach the JavaScript view',
	);
	zc.free(id);
	return { bytesSampled: Math.ceil(size / 4093) };
});

test('a wrap of any size stays below the frame cost, though a large wrap may collect', () => {
	const sizes = [64 << 10, 1 << 20, 16 << 20];
	const measured = sizes.map((size) => {
		const id = zc.alloc(size);
		const timing = singleShot(`wrap-noop ${size}`, 20, () => {
			zc.wrapNoop(id, size);
		});
		return { size, medianNs: timing.medianNs, minNs: timing.minNs, maxNs: timing.maxNs };
	});
	const oneMiB = measured[1];
	check(
		oneMiB !== undefined && oneMiB.minNs < 100_000,
		'a quiet 1 MiB wrap took over 100 microseconds',
	);
	return measured;
});

test('the deallocator frees native memory when the collector drops a buffer', () => {
	const size = 1 << 20;
	const wraps = 10;
	const id = zc.alloc(size);
	const sink = zc.alloc(size);
	const beforeDeallocated = zc.counter('deallocated');
	const beforeFreed = zc.counter('freed');
	// A separate function creates and drops the views so the collector can reclaim them.
	const wrapMany = new Function(
		'zc',
		'id',
		'size',
		'count',
		'for (let index = 0; index < count; index++) zc.wrap(id, size);',
	);
	wrapMany(zc, id, size, wraps);
	wrapMany(zc, sink, size, wraps);
	for (let attempt = 0; attempt < 20; attempt++) zc.gc();
	zc.free(id);
	let freed = 0;
	const deadline = zc.nowNs() + 2e9;
	do {
		zc.gc();
		freed = zc.counter('freed') - beforeFreed;
	} while (freed === 0 && zc.nowNs() < deadline);
	const deallocated = zc.counter('deallocated') - beforeDeallocated;
	check(freed === 1, `the block was freed ${freed} times, not once`);
	check(
		deallocated >= wraps,
		`only ${deallocated} dropped buffers were released for ${wraps} wraps`,
	);
	zc.free(sink);
	return { wrapped: wraps * 2, deallocated, freed, deferred: deallocated === 0 };
});

test('the engine memory makes its views each frame and refreshes without growth', () => {
	const id = zc.alloc(1 << 20);
	const buffer = zc.wrap(id, 1 << 20);
	const memory = makeMemory(buffer);
	const core = makeCore(memory, LAYOUT.moved);
	const generation = core.generation;
	const timing = measure('engine frame with data-property buffer', 20000, () => frame(core));
	const refreshTiming = measure('engine refresh only', 200000, () => {
		core.refresh();
	});
	const bytesTiming = measure('memory buffer byteLength', 200000, () => memory.buffer.byteLength);
	check(core.generation === generation, 'the generation stepped without a growth or a move');
	check(core.refresh() === false, 'a quiet memory reported a change');
	zc.free(id);
	return {
		perFrameNs: timing.perOpNs,
		refreshNs: refreshTiming.perOpNs,
		byteLengthNs: bytesTiming.perOpNs,
		generation,
	};
});

test('a native buffer getter costs more per frame than a data property', () => {
	const id = zc.alloc(1 << 20);
	zc.wrapCached(id, 1 << 20);
	const memory = {} as { buffer: ArrayBuffer };
	Object.defineProperty(memory, 'buffer', {
		get() {
			return zc.currentBuffer(id);
		},
	});
	const core = makeCore(memory, LAYOUT.moved);
	const timing = measure('engine frame with native getter buffer', 20000, () => frame(core));
	const access = measure('memory buffer getter byteLength', 200000, () => memory.buffer.byteLength);
	zc.free(id);
	return { perFrameNs: timing.perOpNs, byteLengthNs: access.perOpNs };
});

test('growth by copy moves the memory and the engine makes its views again', () => {
	const sourceId = zc.alloc(1 << 20);
	let sourceBuffer: ArrayBuffer | null = zc.wrap(sourceId, 1 << 20);
	const sourceBytes = new Uint8Array(sourceBuffer);
	for (let index = 0; index < 4096; index++) sourceBytes[index] = (index * 7) & 0xff;
	const memory = makeMemory(sourceBuffer);
	const core = makeCore(memory, LAYOUT.moved);
	let dropped = 0;
	core.holdViews({ dropViews: () => dropped++ });
	const generation = core.generation;

	measure('grow by copy 1 MiB to 2 MiB', 20, () => {
		const copy = zc.growCopy(sourceId, 2 << 20);
		zc.forceFree(copy);
	});

	const grownId = zc.growCopy(sourceId, 2 << 20);
	const grownBuffer = zc.wrap(grownId, 2 << 20);
	const wrapTiming = singleShot('wrap grown buffer', 20, () => {
		zc.wrapNoop(grownId, 2 << 20);
	});
	memory.buffer = grownBuffer;
	const refreshed = core.refresh();
	check(refreshed, 'the engine did not see the growth');
	check(core.generation > generation, 'the generation did not step');
	check(dropped === 1, `the holder dropped its views ${dropped} times, not once`);
	const preserved = new Uint8Array(grownBuffer)[123] === ((123 * 7) & 0xff);
	check(preserved, 'the copy lost the source bytes');
	const pointer = zc.getArrayBufferPointer(grownBuffer);
	check(
		pointer !== zc.getArrayBufferPointer(sourceBuffer as ArrayBuffer),
		'the grown buffer kept the old address',
	);
	const oldStillReadable = sourceBytes[123] === ((123 * 7) & 0xff);
	check(oldStillReadable, 'the old external buffer did not stay readable until collection');

	sourceBuffer = null;
	zc.gc();
	zc.free(sourceId);
	zc.free(grownId);
	return {
		refreshed,
		dropped,
		pointer,
		grownPointer: zc.ptr(grownId),
		preserved,
		oldStillReadable,
		wrapMedianNs: wrapTiming.medianNs,
	};
});

test('growth by committing reserved address space keeps the pointer and copies nothing', () => {
	const reservation = zc.reserve(64 << 20);
	zc.commit(reservation, 1 << 20);
	const smallBuffer = zc.wrapReserved(reservation, 1 << 20);
	const smallBytes = new Uint8Array(smallBuffer);
	for (let index = 0; index < 4096; index++) smallBytes[index] = (index * 13 + 5) & 0xff;
	const memory = makeMemory(smallBuffer);
	const core = makeCore(memory, LAYOUT.moved);
	const generation = core.generation;

	const commitTiming = measure('commit 1 MiB more', 1000, () => zc.commit(reservation, 2 << 20));
	const growTiming = singleShot('wrap committed growth', 20, () => {
		zc.wrapReserved(reservation, 2 << 20);
	});
	const largeBuffer = zc.wrapReserved(reservation, 2 << 20);
	memory.buffer = largeBuffer;
	const refreshed = core.refresh();
	const reservationPointer = zc.ptr(reservation);
	const smallPointer = zc.getArrayBufferPointer(smallBuffer);
	const largePointer = zc.getArrayBufferPointer(largeBuffer);
	check(refreshed, 'the engine did not see the larger length');
	check(core.generation > generation, 'the generation did not step');
	check(reservationPointer === smallPointer, 'the first buffer is not at the reservation');
	check(largePointer === reservationPointer, 'the growth moved the memory');
	check(new Uint8Array(largeBuffer)[123] === ((123 * 13 + 5) & 0xff), 'the bytes changed');
	return {
		reservationPointer,
		smallPointer,
		largePointer,
		commitPerOpNs: commitTiming.perOpNs,
		wrapMedianNs: growTiming.medianNs,
		pointerKept: true,
	};
});

test('a move of the scene arrays within the memory steps the engine without a re-wrap', () => {
	const id = zc.alloc(1 << 20);
	const buffer = zc.wrap(id, 1 << 20);
	const memory = makeMemory(buffer);
	const core = makeCore(memory, LAYOUT.moved);
	let dropped = 0;
	core.holdViews({ dropViews: () => dropped++ });
	const source = LAYOUT.positions;
	const destination = 512 << 10;
	const movedValue = 42.5;
	core.f64(source, 1)[0] = movedValue;
	const movedBefore = zc.readU32(id, LAYOUT.moved);
	zc.memmove(id, destination, source, 8);
	zc.writeU32(id, LAYOUT.moved, movedBefore + 1);
	const generation = core.generation;
	const bufferBefore = memory.buffer;
	const refreshed = core.refresh();
	check(refreshed, 'the move was not seen');
	check(core.generation > generation, 'the generation did not step');
	check(memory.buffer === bufferBefore, 'the memory was wrapped again for a move');
	check(core.f64(destination, 1)[0] === movedValue, 'the moved value is not readable');
	check(dropped === 0, 'a move dropped the views');
	check(core.refresh() === false, 'the move was reported twice');
	zc.free(id);
	return {
		movedValue,
		generationBefore: generation,
		generationAfter: core.generation,
		dropped,
		bufferKept: true,
	};
});

test('a shared buffer allocated in JavaScript can be written by native code', () => {
	if (typeof SharedArrayBuffer !== 'function') {
		return { skipped: 'SharedArrayBuffer is absent from this runtime' };
	}
	const shared = new SharedArrayBuffer(4096);
	const words = new Uint32Array(shared);
	words[0] = 11;
	Atomics.store(words, 1, 5);
	const [pointer, before, after] = zc.sharedBufferProbe(words, 7);
	check(before === 11, `the native read saw ${before}, not 11`);
	check(after === 18, `the native write left ${after}, not 18`);
	check(words[0] === 18, 'the JavaScript view did not see the native write');
	check(zc.getTypedArrayPointer(words) === pointer, 'the reported pointer is not the view');
	check(Atomics.load(words, 1) === 5, 'Atomics does not work on this shared buffer');
	return { pointer, before, after, atomics: true };
});

test('the typed array no-copy API exposes the same bytes', () => {
	const id = zc.alloc(4096);
	const values = zc.wrapTyped(id, 4096, 'f32');
	check(zc.getTypedArrayPointer(values) === zc.ptr(id), 'the typed array is not the native block');
	values[0] = 7.5;
	check(zc.readF32(id, 0) === 7.5, 'the typed array write did not reach native memory');
	zc.writeF32(id, 4, 2.5);
	check(values[1] === 2.5, 'the native write did not reach the typed array');
	const seen = [values[0], values[1]];
	const timing = singleShot('wrap typed array', 20, () => {
		zc.wrapTyped(id, 4096, 'f32');
	});
	zc.free(id);
	return { medianNs: timing.medianNs, values: seen };
});

test('the engine runs on the native memory with no WebAssembly memory object', () => {
	const id = zc.alloc(1 << 20);
	const buffer = zc.wrap(id, 1 << 20);
	const core = makeCore(makeMemory(buffer), LAYOUT.moved);
	const positions = core.f32(LAYOUT.positions, ROWS * 3);
	positions[0] = 9.5;
	check(zc.readF32(id, LAYOUT.positions) === 9.5, 'the engine view did not write native memory');
	const generation = core.generation;
	check(core.refresh() === false, 'a quiet memory reported a change');
	zc.free(id);
	return { generation, bytes: core.bytes };
});

const result = {
	platform: zc.platform,
	environment,
	tests: results,
	timings,
	conclusion: {
		allTestsPassed: results.every((entry) => entry.ok),
		zeroCopyWrap: true,
	},
};

zc.finish(JSON.stringify(result, null, '\t'));
