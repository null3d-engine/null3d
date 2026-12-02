import { describe, expect, test } from 'bun:test';
import {
	TextureLoadProgress,
	type TextureProgressPhase,
	type UploadTracked,
} from './texture-progress';

interface Report {
	phase: TextureProgressPhase;
	done: number;
	total: number;
}

/** A texture whose upload the test can hold. */
function fakeTexture(): UploadTracked & { uploaded: boolean; live: boolean } {
	return { uploaded: false, live: true };
}

/** Waits past the reporter's interval, so every queued figure has sent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

function tracker() {
	const reports: Report[] = [];
	const progress = new TextureLoadProgress((phase, done, total) =>
		reports.push({ phase, done, total }),
	);
	return { reports, progress };
}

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
		expect(decode).toEqual({ phase: 'decode', done: 2, total: 2 });
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toEqual({ phase: 'upload', done: 0, total: 2 });
	});

	test('reports a decode before the texture exists, and an upload when it does', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		const texture = fakeTexture();
		progress.decodeFinished();
		await settle();
		const decode = reports.filter((report) => report.phase === 'decode').at(-1);
		expect(decode).toEqual({ phase: 'decode', done: 1, total: 1 });
		expect(progress.settled).toBe(false);
		progress.trackUpload(texture);
		expect(progress.settled).toBe(false);
		texture.uploaded = true;
		progress.poll();
		await settle();
		const upload = reports.filter((report) => report.phase === 'upload').at(-1);
		expect(upload).toEqual({ phase: 'upload', done: 1, total: 1 });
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
		expect(upload).toEqual({ phase: 'upload', done: 1, total: 1 });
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
		expect(upload).toEqual({ phase: 'upload', done: 1, total: 1 });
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
		expect(decode).toEqual({ phase: 'decode', done: 2, total: 2 });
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
		expect(last).toEqual({ phase: 'decode', done: 0, total: 1 });
	});

	test('stops counting after the setup ends', async () => {
		const { reports, progress } = tracker();
		progress.begin();
		progress.expect();
		progress.failedTexture();
		await settle();
		const sent = reports.length;
		progress.end();
		progress.expect();
		await settle();
		expect(reports.length).toBe(sent);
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
});
