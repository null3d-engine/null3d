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
): UploadTracked & { uploaded: boolean; live: boolean } {
	return { uploaded: false, live: true, decodedBytes, bytes };
}

/** Waits past the reporter's interval, so every queued figure has sent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

function tracker() {
	const reports: Report[] = [];
	const progress = new TextureLoadProgress((phase, done, total, figures) =>
		reports.push({ phase, done, total, figures }),
	);
	return { reports, progress };
}

/** The last report of a phase that carries figures. */
function lastOf(reports: readonly Report[], phase: TextureProgressPhase): Report {
	return reports.filter((report) => report.phase === phase).at(-1)!;
}

afterEach(() => {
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

	test('counts a failed load as done, and does not wait for its upload', async () => {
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
		expect(upload?.total).toBe(1);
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

	test('counts the bytes the GPU holds, not the full levels that the budget dropped', () => {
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
		expect(upload.figures?.texelBytesDone).toBe(1500);
		expect(upload.figures?.texelBytesTotal).toBe(4000);
		progress.end();
	});

	test('counts no bytes for a texture destroyed before its upload', () => {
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
		expect(upload.figures?.texelBytesDone).toBe(0);
		expect(upload.figures?.texelBytesTotal).toBe(4000);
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
});
