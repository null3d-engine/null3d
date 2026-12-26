import { describe, expect, it } from 'bun:test';
import { createMetricsBuffer, FrameRecorder, Role } from '../shared/metrics';
import { WaitingUploads } from './waiting-uploads';

/** The count of waiting uploads, and a GPU that reports a frame as finished. */
function setUp() {
	const metrics = createMetricsBuffer(false, 0);
	const completion = new FrameRecorder(metrics, Role.Completion);
	const finish = (frame: number) => {
		completion.begin(frame);
		completion.commit(1);
	};
	return { uploads: new WaitingUploads(metrics), finish };
}

describe('the uploads that wait for the GPU', () => {
	it('hold the bytes of each frame until the GPU finishes it or a later one', () => {
		const { uploads, finish } = setUp();
		uploads.add(5, 100);
		uploads.add(6, 0);
		uploads.add(7, 20);
		uploads.add(9, 3);
		expect(uploads.bytes()).toBe(123);
		finish(4);
		expect(uploads.bytes()).toBe(123);
		finish(5);
		finish(8);
		expect(uploads.bytes()).toBe(3);
		finish(9);
		expect(uploads.bytes()).toBe(0);
	});

	it('count every byte while more frames wait than have a place, and go once those finish', () => {
		const { uploads, finish } = setUp();
		for (let frame = 1; frame <= 40; frame++) uploads.add(frame, 10);
		expect(uploads.bytes()).toBe(400);
		finish(15);
		expect(uploads.bytes()).toBe(250);
		uploads.add(41, 10);
		finish(40);
		expect(uploads.bytes()).toBe(10);
		finish(41);
		expect(uploads.bytes()).toBe(0);
	});
});
