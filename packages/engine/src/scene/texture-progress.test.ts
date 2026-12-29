import { afterEach, describe, expect, jest, test } from 'bun:test';
import type { TextureProgressFigures } from '../shared/texture-progress';
import {
	TextureLoadProgress,
	type TextureProgressPhase,
	type UploadTracked,
} from './texture-progress';

interface Report {
	phase: TextureProgressPhase;
	done: number;
	total: number;
	figures?: TextureProgressFigures;
}

/** A texture whose upload the test can hold, with the bytes it decoded and the bytes the GPU keeps. */
function fakeTexture(
	decodedBytes?: number,
	bytes?: number,
	heldBackLevels?: number,
): UploadTracked & { uploaded: boolean; live: boolean; bytes?: number; heldBackLevels?: number } {
	return { uploaded: false, live: true, decodedBytes, bytes, heldBackLevels };
}

/** Waits past the reporter's interval, so every queued figure has sent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

/** The progress trackers that the current test made, whose timers stop when the test ends. */
const trackers: TextureLoadProgress[] = [];

function tracker(fullChainsHeld = () => false) {
	const reports: Report[] = [];
	const progress = new TextureLoadProgress(
		(phase, done, total, figures) => reports.push({ phase, done, total, figures }),
		() => {},
		fullChainsHeld,
	);
	trackers.push(progress);
	return { reports, progress };
}

/** Every share of done work that the reports gave, in order. */
function fractionsOf(reports: readonly Report[]): number[] {
	return reports
		.map((report) => report.figures?.fraction ?? -1)
		.filter((fraction) => fraction >= 0);
}

/** True when no value is below the one before it. */
function rising(values: readonly number[]): boolean {
	return values.every((value, k) => k === 0 || value >= values[k - 1]!);
}

/** The last report of a phase that carries figures. */
function lastOf(reports: readonly Report[], phase: TextureProgressPhase): Report {
	return reports.filter((report) => report.phase === phase).at(-1)!;
}

afterEach(() => {
	// A group this test left waiting keeps a heartbeat of its own, which would fire in a later
	// test file of this process.
	for (const progress of trackers.splice(0)) progress.abandon();
	jest.useRealTimers();
});

describe('texture load progress', () => {
	test('counts a load from its start through its decode', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		progress.expect();
		const first = fakeTexture();
		const second = fakeTexture();
		progress.decodedTexture(first);
		progress.decodedTexture(second);
		await settle();
		const decode = reports.filter((report) => report.phase === 'decode').at(-1);
		expect(decode).toMatchObject({ phase: 'decode', done: 2, total: 2 });
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toMatchObject({ phase: 'upload', done: 0, total: 2 });
	});

	test('reports a decode before the texture exists, and an upload when it does', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		const texture = fakeTexture();
		progress.decodeFinished();
		await settle();
		const decode = reports.filter((report) => report.phase === 'decode').at(-1);
		expect(decode).toMatchObject({ phase: 'decode', done: 1, total: 1 });
		progress.trackUpload(texture);
		texture.uploaded = true;
		progress.poll();
		await settle();
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toMatchObject({ phase: 'upload', done: 1, total: 1 });
		expect(progress.settled).toBe(true);
	});

	test('counts an upload once the GPU holds the texture', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		const texture = fakeTexture();
		progress.decodedTexture(texture);
		texture.uploaded = true;
		progress.poll();
		await settle();
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toMatchObject({ phase: 'upload', done: 1, total: 1 });
	});

	test('counts a texture destroyed before its upload as done, so the bar fills', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		const texture = fakeTexture();
		progress.decodedTexture(texture);
		texture.live = false;
		progress.poll();
		await settle();
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toMatchObject({ phase: 'upload', done: 1, total: 1 });
	});

	test('keeps when the last load that started decoded or failed, which a later start reopens', () => {
		const { progress } = tracker();
		progress.begin();
		expect([progress.decodesSettled, progress.decodesSettledAt]).toEqual([true, -1]);
		progress.expect();
		progress.expect();
		expect(progress.decodesSettled).toBe(false);
		progress.decodedTexture(fakeTexture());
		const first = progress.decodesSettledAt;
		expect(first).toBeGreaterThan(0);
		expect(progress.decodesSettled).toBe(false);
		progress.failedTexture();
		expect(progress.decodesSettled).toBe(true);
		expect(progress.decodesSettledAt).toBeGreaterThanOrEqual(first);
		// A load that starts after the others settled waits for its own decode.
		progress.expect();
		expect(progress.decodesSettled).toBe(false);
		progress.decodedTexture(fakeTexture());
		expect(progress.decodesSettled).toBe(true);
		// A new setup's counts start empty.
		progress.begin();
		expect(progress.decodesSettledAt).toBe(-1);
		progress.abandon();
	});

	test('counts a failed load as done in both stages, and does not wait for its upload', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		progress.failedTexture();
		progress.expect();
		progress.decodedTexture(fakeTexture());
		await settle();
		const decode = reports.filter((report) => report.phase === 'decode').at(-1);
		expect(decode).toMatchObject({ phase: 'decode', done: 2, total: 2 });
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toMatchObject({ done: 1, total: 2 });
	});

	test('coalesces a run of loads into one report for each phase', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		for (let k = 0; k < 20; k++) {
			progress.expect();
			progress.decodedTexture(fakeTexture());
		}
		const before = reports.length;
		await settle();
		expect(reports.length - before).toBe(2);
	});

	test('starts a new setup from zero', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		progress.failedTexture();
		progress.begin();
		progress.expect();
		await settle();
		const last = reports.at(-1);
		expect(last).toMatchObject({ phase: 'decode', done: 0, total: 1 });
	});

	test('settles once every load decoded or failed and every texture reached the GPU', () => {
		const { progress } = tracker();
		progress.begin();
		expect(progress.settled).toBe(true);
		progress.expect();
		expect(progress.settled).toBe(false);
		const texture = fakeTexture();
		progress.decodedTexture(texture);
		expect(progress.settled).toBe(false);
		texture.uploaded = true;
		progress.poll();
		expect(progress.settled).toBe(true);
		progress.expect();
		expect(progress.settled).toBe(false);
		progress.failedTexture();
		expect(progress.settled).toBe(true);
	});

	test('reports a rate and an estimate from its recent samples', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		for (let k = 0; k < 10; k++) progress.expect(`/tex/${k}.ktx2`);
		progress.decodedTexture(fakeTexture(1000), '/tex/0.ktx2');
		jest.advanceTimersByTime(500);
		for (let k = 1; k < 5; k++) progress.decodedTexture(fakeTexture(1000), `/tex/${k}.ktx2`);
		jest.advanceTimersByTime(500);
		const decode = lastOf(reports, 'decode');
		expect(decode.done).toBe(5);
		// Five decodes over the samples' span of about a second, with five left.
		const rate = decode.figures?.perSecond;
		expect(rate).toBeGreaterThan(3);
		expect(rate).toBeLessThan(5);
		expect(decode.figures?.etaSeconds).toBeCloseTo(5 / (rate as number), 6);
		progress.end();
	});

	test('names the oldest in-flight texture, and marks a stall after the stall period', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/slow.ktx2');
		jest.advanceTimersByTime(29_000);
		let decode = lastOf(reports, 'decode');
		expect(decode.figures?.current).toEqual({
			address: '/slow.ktx2',
			reason: 'decode',
			seconds: expect.any(Number),
			stalled: false,
		});
		jest.advanceTimersByTime(1000);
		decode = lastOf(reports, 'decode');
		expect(decode.figures?.current?.address).toBe('/slow.ktx2');
		expect(decode.figures?.current?.stalled).toBe(true);
		expect(decode.figures?.current?.seconds).toBeGreaterThanOrEqual(30);
		progress.end();
	});

	test('follows a texture name when loads finish out of order', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/first.ktx2');
		progress.expect('/second.ktx2');
		progress.decodeFinished('/second.ktx2');
		jest.advanceTimersByTime(150);
		expect(lastOf(reports, 'decode').figures?.current?.address).toBe('/first.ktx2');
		progress.end();
	});

	test('measures the upload stage in texel bytes, and reports while a texture still waits', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/first.ktx2');
		progress.expect('/second.ktx2');
		const first = fakeTexture(1000);
		const second = fakeTexture(2000);
		progress.decodedTexture(first, '/first.ktx2');
		progress.decodedTexture(second, '/second.ktx2');
		jest.advanceTimersByTime(150);
		first.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(150);
		const upload = lastOf(reports, 'upload');
		expect(upload.done).toBe(1);
		expect(upload.figures?.texelBytesDone).toBe(1000);
		expect(upload.figures?.texelBytesTotal).toBe(3000);
		expect(upload.figures?.current?.address).toBe('/second.ktx2');
		// A heartbeat reports again while the second texture waits, though no count moved.
		const before = reports.length;
		jest.advanceTimersByTime(1000);
		expect(reports.length).toBeGreaterThan(before);
		expect(lastOf(reports, 'upload').figures?.current?.address).toBe('/second.ktx2');
		progress.end();
	});

	test('keeps a stall clock for each stage, so an upload finish cannot clear a decode stall', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/stuck.ktx2');
		progress.expect('/moving.ktx2');
		const moving = fakeTexture(100);
		progress.decodedTexture(moving, '/moving.ktx2');
		jest.advanceTimersByTime(20_000);
		moving.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(11_000);
		const decode = lastOf(reports, 'decode');
		expect(decode.figures?.current?.address).toBe('/stuck.ktx2');
		expect(decode.figures?.current?.stalled).toBe(true);
		progress.end();
	});

	test('marks an upload stall while later decodes land', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/upload-a.ktx2');
		progress.expect('/upload-b.ktx2');
		progress.decodedTexture(fakeTexture(100), '/upload-a.ktx2');
		progress.decodedTexture(fakeTexture(100), '/upload-b.ktx2');
		jest.advanceTimersByTime(10_000);
		progress.expect('/late-1.ktx2');
		progress.decodeFinished('/late-1.ktx2');
		jest.advanceTimersByTime(10_000);
		progress.expect('/late-2.ktx2');
		progress.decodeFinished('/late-2.ktx2');
		jest.advanceTimersByTime(11_000);
		const upload = lastOf(reports, 'upload');
		expect(upload.figures?.current?.address).toBe('/upload-a.ktx2');
		expect(upload.figures?.current?.stalled).toBe(true);
		progress.end();
	});

	test('counts a texture’s full bytes once its upload ends, though the budget dropped levels', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/dropped.ktx2');
		const texture = fakeTexture(4000, 1500);
		progress.decodedTexture(texture, '/dropped.ktx2');
		texture.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(150);
		const upload = lastOf(reports, 'upload');
		expect(upload.figures?.texelBytesDone).toBe(4000);
		expect(upload.figures?.texelBytesTotal).toBe(4000);
		progress.end();
	});

	test('counts a texture destroyed before its upload as done work, so the bytes fill', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/destroyed.ktx2');
		const texture = fakeTexture(4000);
		progress.decodedTexture(texture, '/destroyed.ktx2');
		texture.live = false;
		progress.poll();
		jest.advanceTimersByTime(150);
		const upload = lastOf(reports, 'upload');
		expect(upload.done).toBe(1);
		expect(upload.figures?.texelBytesDone).toBe(4000);
		expect(upload.figures?.texelBytesTotal).toBe(4000);
		expect(upload.figures?.fraction).toBe(1);
		progress.end();
	});

	test('stops reporting a finished decode stage while an upload waits', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/waiting-upload.ktx2');
		progress.decodedTexture(fakeTexture(100), '/waiting-upload.ktx2');
		jest.advanceTimersByTime(150);
		const decodes = reports.filter((report) => report.phase === 'decode').length;
		jest.advanceTimersByTime(3000);
		expect(reports.filter((report) => report.phase === 'decode').length).toBe(decodes);
		expect(reports.filter((report) => report.phase === 'upload').length).toBeGreaterThan(0);
		progress.end();
	});

	test('settles a load that the setup started and that lands after the setup ends', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/late.ktx2');
		progress.end();
		const texture = fakeTexture(100);
		progress.decodedTexture(texture, '/late.ktx2');
		texture.uploaded = true;
		progress.poll();
		await settle();
		expect(progress.settled).toBe(true);
		expect(lastOf(reports, 'decode')).toMatchObject({ done: 1, total: 1 });
		expect(lastOf(reports, 'upload')).toMatchObject({ done: 1, total: 1 });
	});
	test('measures the upload stage against the started textures while decodes land in batches', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		// One model names 61 images at once; they decode and upload in batches.
		for (let k = 0; k < 61; k++) progress.expect(`<gltf> image ${k}`);
		const batch = (from: number, to: number) => {
			const made = [];
			for (let k = from; k < to; k++) {
				const texture = fakeTexture(1000 + k);
				progress.decodedTexture(texture, `<gltf> image ${k}`);
				made.push(texture);
			}
			jest.advanceTimersByTime(150);
			for (const texture of made) texture.uploaded = true;
			progress.poll();
			jest.advanceTimersByTime(150);
		};
		batch(0, 42);
		const middle = lastOf(reports, 'upload');
		expect(middle).toMatchObject({ done: 42, total: 61 });
		expect(middle.figures?.fraction).toBeLessThan(0.75);
		batch(42, 61);
		const uploads = reports.filter((report) => report.phase === 'upload');
		expect(uploads.every((report) => report.total === 61)).toBe(true);
		expect(rising(uploads.map((report) => report.done))).toBe(true);
		expect(rising(fractionsOf(reports))).toBe(true);
		expect(lastOf(reports, 'upload')).toMatchObject({ done: 61, total: 61 });
		expect(lastOf(reports, 'upload').figures?.fraction).toBe(1);
		progress.end();
	});

	test('keeps the share of done work rising when a later load adds work, and gives 1 only once settled', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		const model = progress.loadStarted('/room.glb');
		progress.expect('/room/a.ktx2', model);
		const first = fakeTexture(4000);
		progress.decodedTexture(first, '/room/a.ktx2');
		first.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(150);
		// The texture is up, but the model's load still runs, so the share stays below 1.
		const before = lastOf(reports, 'upload').figures?.fraction ?? 0;
		expect(before).toBeGreaterThan(0);
		expect(before).toBeLessThan(1);
		// A second model starts with three textures: the share holds rather than falls.
		const props = progress.loadStarted('/props.glb');
		for (let k = 0; k < 3; k++) progress.expect(`/props/${k}.ktx2`, props);
		progress.loadEnded(model);
		jest.advanceTimersByTime(1000);
		const textures = [0, 1, 2].map((k) => {
			const texture = fakeTexture(4000);
			progress.decodedTexture(texture, `/props/${k}.ktx2`);
			return texture;
		});
		jest.advanceTimersByTime(1000);
		for (const texture of textures) texture.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(150);
		expect(lastOf(reports, 'upload').figures?.fraction).toBeLessThan(1);
		progress.loadEnded(props);
		expect(progress.settled).toBe(true);
		const fractions = fractionsOf(reports);
		expect(rising(fractions)).toBe(true);
		expect(fractions.filter((fraction) => fraction === 1)).toHaveLength(2);
		expect(fractions.at(-1)).toBe(1);
		progress.end();
	});

	test('follows a reduced first map until its full chain is up, and names what the chain waits for', () => {
		jest.useFakeTimers();
		let held = true;
		const { reports, progress } = tracker(() => held);
		progress.begin();
		progress.expect('/floor.ktx2');
		const texture = fakeTexture(8000, 500, 2);
		progress.decodedTexture(texture, '/floor.ktx2');
		texture.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(150);
		let upload = lastOf(reports, 'upload');
		// The first map counts, its reduced chain's bytes count, and the full chain still waits.
		expect(upload).toMatchObject({ done: 1, total: 1 });
		expect(upload.figures?.texelBytesDone).toBe(500);
		expect(upload.figures?.texelBytesTotal).toBe(8000);
		expect(upload.figures?.current).toMatchObject({
			address: '/floor.ktx2',
			reason: 'first-frame',
		});
		expect(progress.settled).toBe(false);
		// The wait for the first frame is by design, so it never marks a stall.
		jest.advanceTimersByTime(40_000);
		upload = lastOf(reports, 'upload');
		expect(upload.figures?.current).toMatchObject({ reason: 'first-frame', stalled: false });
		held = false;
		jest.advanceTimersByTime(1000);
		// The full chain's wait starts at the first frame, so the hold before it is no stall.
		expect(lastOf(reports, 'upload').figures?.current).toMatchObject({
			reason: 'full-chain',
			stalled: false,
		});
		texture.heldBackLevels = 0;
		progress.poll();
		jest.advanceTimersByTime(150);
		upload = lastOf(reports, 'upload');
		expect(upload.figures?.texelBytesDone).toBe(8000);
		expect(upload.figures?.fraction).toBe(1);
		expect(upload.figures?.current).toBeUndefined();
		expect(progress.settled).toBe(true);
		progress.end();
	});

	test('reports a load that waits its turn, and a load that reads its file, until each ends', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		const later = progress.loadStarted('/detail/boat.glb');
		progress.loadTurn(later, true);
		// The load names no texture yet, and the group still reports once a second.
		jest.advanceTimersByTime(45_000);
		let decode = lastOf(reports, 'decode');
		expect(decode.figures?.current).toMatchObject({
			address: '/detail/boat.glb',
			reason: 'turn',
			stalled: false,
		});
		expect(decode.figures?.current?.seconds).toBeGreaterThanOrEqual(44);
		expect(reports.filter((report) => report.phase === 'decode').length).toBeGreaterThan(40);
		progress.loadTurn(later, false);
		jest.advanceTimersByTime(1000);
		decode = lastOf(reports, 'decode');
		expect(decode.figures?.current).toMatchObject({ address: '/detail/boat.glb', reason: 'load' });
		expect(decode.figures?.current?.seconds).toBeLessThan(2);
		// A texture that the load counts takes the load's turn while it waits.
		progress.loadTurn(later, true);
		progress.expect('/detail/hull.ktx2', later);
		jest.advanceTimersByTime(1000);
		expect(lastOf(reports, 'decode').figures?.current).toMatchObject({
			address: '/detail/hull.ktx2',
			reason: 'turn',
		});
		progress.loadTurn(later, false);
		progress.failedTexture('/detail/hull.ktx2');
		progress.loadEnded(later);
		expect(progress.settled).toBe(true);
		const sent = reports.length;
		jest.advanceTimersByTime(5000);
		expect(reports.length).toBe(sent);
	});

	test('marks a stalled upload with the texture and its reason while the heartbeat goes on', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect('/stuck.ktx2');
		progress.decodedTexture(fakeTexture(100), '/stuck.ktx2');
		jest.advanceTimersByTime(31_000);
		const upload = lastOf(reports, 'upload');
		expect(upload.figures?.current).toMatchObject({
			address: '/stuck.ktx2',
			reason: 'upload',
			stalled: true,
		});
		progress.end();
		progress.abandon();
	});
	test('measures a wave of loads after the group settled from 0', () => {
		jest.useFakeTimers();
		const { reports, progress } = tracker();
		progress.begin();
		for (let k = 0; k < 4; k++) {
			progress.expect(`/early/${k}.ktx2`);
			const texture = fakeTexture(1000);
			progress.decodedTexture(texture, `/early/${k}.ktx2`);
			texture.uploaded = true;
		}
		progress.poll();
		expect(progress.settled).toBe(true);
		expect(lastOf(reports, 'upload').figures?.fraction).toBe(1);
		const wave = progress.loadStarted('/later.glb');
		progress.expect('/later/a.ktx2', wave);
		progress.expect('/later/b.ktx2', wave);
		const a = fakeTexture(1000);
		const b = fakeTexture(1000);
		progress.decodedTexture(a, '/later/a.ktx2');
		progress.decodedTexture(b, '/later/b.ktx2');
		a.uploaded = true;
		progress.poll();
		jest.advanceTimersByTime(150);
		const upload = lastOf(reports, 'upload');
		// The counts go on from the first wave, and the share counts the new wave alone.
		expect(upload).toMatchObject({ done: 5, total: 6 });
		expect(upload.figures?.fraction).toBeCloseTo(1 / 3, 6);
		b.uploaded = true;
		progress.poll();
		progress.loadEnded(wave);
		expect(lastOf(reports, 'upload').figures?.fraction).toBe(1);
		progress.end();
	});
});
