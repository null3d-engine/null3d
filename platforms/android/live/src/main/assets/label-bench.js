// Drives the production native label presenter and Android host bridge for on-device timing
// measurements. The benchmark activity captures the production snapshot bytes and applies them to
// bound views while this script handles the presenter side of each scenario.
(() => {
	const kit = globalThis.__null3dLabelProbeKit;
	if (!kit) throw new Error('the label presenter kit is missing');
	const host = globalThis.__null3dHost;
	if (!host?.ui) throw new Error('the native host UI bridge is missing');
	const t = kit.labels;
	const info = host.view.info();
	const W = info.width;
	const H = info.height;
	if (!(W > 0) || !(H > 0)) throw new Error('the view info has no size');
	const slots = new kit.LabelSlots();
	const buffer = kit.createControlBuffer(false, 1024, 1024);
	const region = kit.controlLabels(buffer);
	if (!region) throw new Error('the synthetic label region is missing');
	const noopRegions = [
		kit.controlLabels(kit.createControlBuffer(false, 1024, 1024)),
		kit.controlLabels(kit.createControlBuffer(false, 1024, 1024)),
	];
	if (!noopRegions[0] || !noopRegions[1]) {
		throw new Error('the synthetic no-op label regions are missing');
	}
	let activeNoopRegion = null;
	const state = (t.LABEL_SHOWN | ((1 << t.GENERATION_SHIFT) >>> 0)) >>> 0;
	const now = () => host.now();
	let sinkMode = 'noop';
	let captured = null;
	let sentCount = 0;
	let templateBuffer = null;
	let hostSendBuffer = null;
	let templateFrame = 0;
	let bindAppliedCount = 0;
	let bindApplyMs = 0;
	let currentCount = 0;
	let currentAll3D = false;
	let currentScenario = 'setup';
	let frameCounter = 0;
	let seq = 0;
	let frameRun = null;
	let dropBaseline = 0;
	let clockCallMs = 0;
	{
		const calls = 10_000;
		let sum = 0;
		const start = now();
		for (let i = 0; i < calls; i++) sum += now();
		const end = now();
		clockCallMs = (end - start) / calls;
		globalThis.__labelBenchClockSink = sum;
	}
	const sampleBuffer = new Float64Array(8192);
	let sampleCount = 0;

	function resetSamples() {
		sampleCount = 0;
	}

	function recordSampleMs(ms) {
		if (sampleCount < sampleBuffer.length) sampleBuffer[sampleCount++] = ms * 1000;
	}

	function sampleSpread() {
		const count = sampleCount;
		if (count === 0) return { minUs: 0, p50Us: 0, p95Us: 0, maxUs: 0 };
		const sorted = sampleBuffer.slice(0, count);
		sorted.sort();
		return {
			minUs: sorted[0],
			p50Us: sorted[Math.floor(count / 2)],
			p95Us: sorted[Math.min(count - 1, Math.floor(count * 0.95))],
			maxUs: sorted[count - 1],
		};
	}

	const presenter = new kit.NativeLabelPresenter({
		slots,
		labelRegion: () => activeNoopRegion ?? region,
		sendLabelFrame: (snapshot) => {
			sentCount++;
			if (sinkMode === 'capture') {
				captured = snapshot.slice(0);
				return;
			}
			if (sinkMode === 'host') {
				host.ui.sendLabelFrame(snapshot);
				return;
			}
			if (sinkMode === 'service') {
				kit.validateLabelSnapshot(snapshot);
				host.ui.sendLabelFrame(snapshot);
			}
		},
		clearLabels: (token) => host.ui.clearLabels(token),
		recordBindingStale: () => {},
	});
	presenter.setView({ viewToken: info.viewToken, width: W, height: H });
	host.ui.observeLabelBindings((change) => {
		const start = now();
		presenter.applyBinding(change);
		bindApplyMs += now() - start;
		bindAppliedCount++;
	});

	const worldAt = (x, y, tz) => {
		const h8 = -tz / 15;
		const dx = x - W / 2;
		const dy = y - H / 2;
		return [1, 0, 0, dx * h8, 0, 1, 0, -dy * h8, 0, 0, 1, tz];
	};

	function writeFrameTo(target, frame, count, all3D, step) {
		const parity = frame & 1;
		const screenBase = kit.parityTable(target, parity);
		const threeDBase = kit.parityTable3d(target, parity);
		let screenCount = 0;
		let threeDCount = 0;
		const spanW = Math.max(1, Math.floor(W - 40));
		const spanH = Math.max(1, Math.floor(H - 40));
		for (let i = 0; i < count; i++) {
			const threeD = all3D || (i & 1) === 1;
			if (threeD) {
				const slot = all3D ? i : i >> 1;
				const x = 20 + ((i * 37 + step * 11) % spanW);
				const y = 20 + ((i * 53 + step * 7) % spanH);
				const tz = all3D ? -10 - ((i + step * 37) % 1024) * 0.01 : -20 - (i % 5) * 0.2;
				const matrix = worldAt(x, y, tz);
				const at = threeDBase + slot * t.LABEL3D_WORDS;
				for (let k = 0; k < 12; k++) target.floats[at + t.LABEL3D_MATRIX + k] = matrix[k];
				target.ints[at + t.LABEL3D_STATE] = state;
				threeDCount++;
			} else {
				const slot = i >> 1;
				const x = 20 + ((i * 17 + step * 5) % spanW);
				const y = 20 + ((i * 29 + step * 3) % spanH);
				const at = screenBase + slot * t.LABEL_WORDS;
				target.floats[at + t.LABEL_X] = (x / W) * 2 - 1;
				target.floats[at + t.LABEL_Y] = 1 - (y / H) * 2;
				target.floats[at + t.LABEL_DEPTH] = 0;
				target.ints[at + t.LABEL_STATE] = state;
				screenCount++;
			}
		}
		kit.setParityCount(target, parity, screenCount);
		kit.setParityCount3d(target, parity, threeDCount);
		const camera = target.parityCameras[parity];
		camera.fill(0);
		camera[0] = 1;
		camera[4] = 1;
		camera[8] = 1;
		camera[t.CAMERA_HALF_HEIGHT] = H / 30;
		camera[t.CAMERA_ORTHO] = 0;
		camera[t.CAMERA_CENTER_X] = 0;
		camera[t.CAMERA_CENTER_Y] = 0;
		camera[t.CAMERA_SHIFT_X] = 0;
		camera[t.CAMERA_SHIFT_Y] = 0;
		kit.presentLabels(target, frame);
	}

	function writeFrame(frame, count, all3D, step) {
		writeFrameTo(region, frame, count, all3D, step);
	}

	function nextFrame() {
		frameCounter++;
		return frameCounter;
	}

	function log(result) {
		if (result.scenario === undefined) result.scenario = currentScenario;
		host.log('info', 'NULL3D_LABEL_BENCH_JSON ' + JSON.stringify(result));
	}

	function configure(count, all3D) {
		currentCount = count;
		currentAll3D = all3D === true;
		currentScenario = currentAll3D ? count + '-depth' : String(count);
		for (let i = 0; i < count; i++) {
			if (currentAll3D) slots.set('bench' + i, 1, i, 1);
			else if ((i & 1) === 0) slots.set('bench' + i, 0, i >> 1, 1);
			else slots.set('bench' + i, 1, i >> 1, 1);
		}
		writeFrameTo(noopRegions[0], 1, count, currentAll3D, seq);
		writeFrameTo(noopRegions[1], 2, count, currentAll3D, seq + 1);
		seq += 2;
	}

	function toBase64(bytes) {
		const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
		let out = '';
		for (let i = 0; i < bytes.length; i += 3) {
			const a = bytes[i];
			const hasB = i + 1 < bytes.length;
			const hasC = i + 2 < bytes.length;
			const b = hasB ? bytes[i + 1] : 0;
			const c = hasC ? bytes[i + 2] : 0;
			out +=
				chars[a >> 2] +
				chars[((a & 3) << 4) | (b >> 4)] +
				(hasB ? chars[((b & 15) << 2) | (c >> 6)] : '=') +
				(hasC ? chars[c & 63] : '=');
		}
		return out;
	}

	function zeroSnapshot(frame) {
		const bytes = new ArrayBuffer(32);
		const view = new DataView(bytes);
		view.setUint8(0, 0x4e);
		view.setUint8(1, 0x33);
		view.setUint8(2, 0x4c);
		view.setUint8(3, 0x42);
		view.setUint16(4, 1, true);
		view.setUint16(6, 0, true);
		view.setUint32(8, info.viewToken, true);
		view.setUint32(12, 0, true);
		view.setUint32(16, frame, true);
		view.setUint32(20, 0, true);
		view.setUint32(24, 64, true);
		view.setUint32(28, 0, true);
		return bytes;
	}

	function requestTemplate(count, all3D) {
		const frame = nextFrame();
		sinkMode = 'capture';
		captured = null;
		if (count === 0) {
			captured = zeroSnapshot(frame);
		} else {
			writeFrame(frame, count, all3D === true, seq++);
			const sent = presenter.update();
			if (!sent || !captured) throw new Error('no snapshot captured for ' + count);
		}
		templateFrame = frame;
		templateBuffer = captured.slice(0);
		hostSendBuffer = templateBuffer.slice(0);
		new DataView(hostSendBuffer).setUint32(8, 0, true);
		const bytes = new Uint8Array(templateBuffer);
		host.ui.sendMessage('bench-template', JSON.stringify(toBase64(bytes)));
		sinkMode = 'service';
		log({
			kind: 'js',
			count,
			phase: 'template',
			bytes: bytes.length,
			frame,
		});
	}

	function resetBindStats() {
		bindAppliedCount = 0;
		bindApplyMs = 0;
	}

	function logBinding(count, phase) {
		log({
			kind: 'js',
			count,
			phase,
			bindings: presenter.bindingCount,
			applied: bindAppliedCount,
			applyTotalMs: bindApplyMs,
			applyAvgUs: bindAppliedCount > 0 ? (bindApplyMs * 1000) / bindAppliedCount : 0,
		});
	}

	function unchangedQuiet(iterations) {
		for (let i = 0; i < iterations; i++) presenter.update();
	}

	function unchanged(iterations) {
		const presenterBefore = presenter.stats();
		const hostBefore = host.ui.stats();
		const start = now();
		for (let i = 0; i < iterations; i++) presenter.update();
		const end = now();
		const presenterAfter = presenter.stats();
		const hostAfter = host.ui.stats();
		log({
			kind: 'js',
			count: currentCount,
			phase: 'unchanged',
			iterations,
			totalMs: end - start,
			perUpdateUs: ((end - start) * 1000) / iterations,
			sentDelta: presenterAfter.labelSnapshotsSent - presenterBefore.labelSnapshotsSent,
			droppedDelta: hostAfter.labelSnapshotsDropped - hostBefore.labelSnapshotsDropped,
			bindingCount: presenter.bindingCount,
		});
	}

	function presenterNoop(iterations) {
		sinkMode = 'noop';
		const sentBefore = sentCount;
		resetSamples();
		let totalMs = 0;
		let frame = frameCounter;
		let regionIndex = 0;
		let mark = now();
		for (let i = 0; i < iterations; i++) {
			const selected = noopRegions[regionIndex];
			regionIndex ^= 1;
			activeNoopRegion = selected;
			frame++;
			selected.ints[1] = frame;
			presenter.update();
			const end = now();
			const delta = end - mark;
			mark = end;
			totalMs += delta;
			recordSampleMs(delta);
		}
		frameCounter = frame;
		activeNoopRegion = null;
		const spread = sampleSpread();
		const sentDelta = sentCount - sentBefore;
		sinkMode = 'service';
		log({
			kind: 'js',
			count: currentCount,
			phase: 'presenter',
			iterations,
			totalMs,
			perUpdateUs: (totalMs * 1000) / iterations,
			minUpdateUs: spread.minUs,
			p50UpdateUs: spread.p50Us,
			p95UpdateUs: spread.p95Us,
			maxUpdateUs: spread.maxUs,
			sentDelta,
			snapshotBytes: presenter.bindingCount > 0 ? 32 + presenter.bindingCount * 64 : 0,
			bindingCount: presenter.bindingCount,
		});
	}

	function validateBatch(iterations) {
		if (!hostSendBuffer) throw new Error('no snapshot buffer for validation');
		resetSamples();
		let totalMs = 0;
		let mark = now();
		for (let i = 0; i < iterations; i++) {
			kit.validateLabelSnapshot(hostSendBuffer);
			const end = now();
			const delta = end - mark;
			mark = end;
			totalMs += delta;
			recordSampleMs(delta);
		}
		const spread = sampleSpread();
		log({
			kind: 'js',
			count: currentCount,
			phase: 'validate',
			iterations,
			totalMs,
			perCallUs: (totalMs * 1000) / iterations,
			minCallUs: spread.minUs,
			p50CallUs: spread.p50Us,
			p95CallUs: spread.p95Us,
			maxCallUs: spread.maxUs,
			bytes: hostSendBuffer.byteLength,
		});
	}

	function hostSendBatch(iterations) {
		if (!hostSendBuffer) throw new Error('no snapshot buffer for host send');
		const before = host.ui.stats();
		resetSamples();
		let totalMs = 0;
		let mark = now();
		for (let i = 0; i < iterations; i++) {
			host.ui.sendLabelFrame(hostSendBuffer);
			const end = now();
			const delta = end - mark;
			mark = end;
			totalMs += delta;
			recordSampleMs(delta);
		}
		const spread = sampleSpread();
		const after = host.ui.stats();
		log({
			kind: 'js',
			count: currentCount,
			phase: 'hostSend',
			iterations,
			totalMs,
			perCallUs: (totalMs * 1000) / iterations,
			minCallUs: spread.minUs,
			p50CallUs: spread.p50Us,
			p95CallUs: spread.p95Us,
			maxCallUs: spread.maxUs,
			droppedDelta: after.labelSnapshotsDropped - before.labelSnapshotsDropped,
			bytes: hostSendBuffer.byteLength,
		});
	}

	function frameRunStart() {
		resetSamples();
		frameRun = {
			frames: 0,
			totalMs: 0,
			startSent: presenter.stats().labelSnapshotsSent,
		};
	}

	function stepFrame(all3D) {
		if (!frameRun) throw new Error('a frame run has not started');
		sinkMode = 'service';
		const frame = nextFrame();
		writeFrame(frame, currentCount, all3D === undefined ? currentAll3D : all3D === true, seq++);
		const start = now();
		const sent = presenter.update();
		const end = now();
		if (!sent) throw new Error('the presenter sent no snapshot for frame ' + frame);
		const delta = end - start;
		frameRun.frames++;
		frameRun.totalMs += delta;
		recordSampleMs(delta);
	}

	function logFrameRun(phase) {
		if (!frameRun) throw new Error('a frame run has not started');
		const frames = frameRun.frames;
		const spread = sampleSpread();
		const after = presenter.stats();
		log({
			kind: 'js',
			count: currentCount,
			phase,
			frames,
			totalMs: frameRun.totalMs,
			perFrameUs: frames > 0 ? (frameRun.totalMs * 1000) / frames : 0,
			minFrameUs: spread.minUs,
			p50FrameUs: spread.p50Us,
			p95FrameUs: spread.p95Us,
			maxFrameUs: spread.maxUs,
			sentDelta: after.labelSnapshotsSent - frameRun.startSent,
			bindingCount: presenter.bindingCount,
		});
		frameRun = null;
	}

	function coalesce(frames, all3D) {
		sinkMode = 'service';
		const presenterBefore = presenter.stats();
		const hostBefore = host.ui.stats();
		resetSamples();
		let totalMs = 0;
		let frame = frameCounter;
		let regionIndex = 0;
		let mark = now();
		for (let i = 0; i < frames; i++) {
			const selected = noopRegions[regionIndex];
			regionIndex ^= 1;
			activeNoopRegion = selected;
			frame++;
			selected.ints[1] = frame;
			const sent = presenter.update();
			const end = now();
			if (!sent) throw new Error('the presenter sent no snapshot for coalescing');
			const delta = end - mark;
			mark = end;
			totalMs += delta;
			recordSampleMs(delta);
		}
		frameCounter = frame;
		activeNoopRegion = null;
		const spread = sampleSpread();
		const presenterAfter = presenter.stats();
		const hostAfter = host.ui.stats();
		log({
			kind: 'js',
			count: currentCount,
			phase: 'coalesce',
			frames,
			totalMs,
			perFrameUs: (totalMs * 1000) / frames,
			minFrameUs: spread.minUs,
			p50FrameUs: spread.p50Us,
			p95FrameUs: spread.p95Us,
			maxFrameUs: spread.maxUs,
			sentDelta: presenterAfter.labelSnapshotsSent - presenterBefore.labelSnapshotsSent,
			droppedDelta: hostAfter.labelSnapshotsDropped - hostBefore.labelSnapshotsDropped,
		});
	}

	function setFrameBase(value) {
		if (!Number.isInteger(value) || value < 0)
			throw new RangeError('the frame base must be a non-negative integer');
		frameCounter = value;
	}

	function captureDropBaseline() {
		dropBaseline = host.ui.stats().labelSnapshotsDropped;
	}

	function dropDelta() {
		return host.ui.stats().labelSnapshotsDropped - dropBaseline;
	}

	log({
		kind: 'js',
		count: 0,
		phase: 'setup',
		width: W,
		height: H,
		pixelRatio: info.pixelRatio,
		viewToken: info.viewToken,
		clockCallUs: clockCallMs * 1000,
	});

	globalThis.__labelBench = {
		info,
		configure,
		resetBindStats,
		bindingAppliedCount: () => bindAppliedCount,
		bindingCount: () => presenter.bindingCount,
		logBinding,
		requestTemplate,
		unchanged,
		unchangedQuiet,
		presenterNoop,
		validateBatch,
		hostSendBatch,
		frameRunStart,
		stepFrame,
		logFrameRun,
		coalesce,
		setFrameBase,
		captureDropBaseline,
		dropDelta,
		templateFrame: () => templateFrame,
		sentCount: () => sentCount,
		stop: () => presenter.stop(),
	};
})();
