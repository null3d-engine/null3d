import { afterEach, describe, expect, it } from 'bun:test';
import { createMetricsBuffer, FrameRecorder, MetricsReader, Role } from '../shared/metrics';
import { PIPELINES_COUNT_ATTRIBUTE, READINESS_MARKS, ReadinessMarks } from './readiness-marks';

/** A canvas that keeps its attributes in a map, in the order that they were set. */
function fakeCanvas() {
	const attributes = new Map<string, string>();
	return {
		attributes,
		setAttribute(name: string, value: string) {
			attributes.set(name, value);
		},
		removeAttribute(name: string) {
			attributes.delete(name);
		},
	};
}

/** The time of a mark's attribute, in milliseconds from navigation. */
const timeOf = (canvas: ReturnType<typeof fakeCanvas>, name: string) =>
	Number(canvas.attributes.get(`data-null3d-${name}`));

afterEach(() => {
	performance.clearMarks();
});

describe('readiness marks', () => {
	it('keep the names that the docs give as a fixed contract', () => {
		expect([...READINESS_MARKS]).toEqual([
			'engine-start',
			'core-ready',
			'setup-start',
			'decode-done',
			'setup-end',
			'pipelines-ready',
			'upload-done',
			'textures-resident',
			'first-frame',
			'scene-built',
			'settled',
		]);
		expect(PIPELINES_COUNT_ATTRIBUTE).toBe('data-null3d-pipelines-count');
	});

	it('mark the start at once, and remove the marks of an engine before on the canvas', () => {
		const canvas = fakeCanvas();
		canvas.attributes.set('data-null3d-first-frame', '900.0');
		canvas.attributes.set(PIPELINES_COUNT_ATTRIBUTE, '7');
		canvas.attributes.set('data-app', 'kept');
		new ReadinessMarks(canvas, 12.34);
		expect([...canvas.attributes]).toEqual([
			['data-app', 'kept'],
			['data-null3d-engine-start', '12.3'],
		]);
		expect(performance.getEntriesByName('null3d-engine-start').map((e) => e.startTime)).toEqual([
			12.34,
		]);
	});

	it('write each mark once in a start', () => {
		const canvas = fakeCanvas();
		const marks = new ReadinessMarks(canvas, 1);
		marks.mark('core-ready', 40);
		marks.mark('core-ready', 90);
		expect(canvas.attributes.get('data-null3d-core-ready')).toBe('40.0');
		expect(performance.getEntriesByName('null3d-core-ready').map((e) => e.startTime)).toEqual([40]);
	});

	it('write the steps that the threads recorded in the metrics header, as they appear, once', () => {
		const buffer = createMetricsBuffer(true, 0);
		const sketch = new FrameRecorder(buffer, Role.Sketch);
		const render = new FrameRecorder(buffer, Role.Render);
		const header = new MetricsReader(buffer);
		const canvas = fakeCanvas();
		const marks = new ReadinessMarks(canvas, 0);
		marks.update(header);
		expect([...canvas.attributes.keys()]).toEqual(['data-null3d-engine-start']);

		sketch.markSetupStart();
		sketch.markTexturesDecoded(performance.now());
		sketch.markSetupDone(3);
		marks.update(header);
		expect([...canvas.attributes.keys()]).toEqual([
			'data-null3d-engine-start',
			'data-null3d-setup-start',
			'data-null3d-decode-done',
			'data-null3d-setup-end',
		]);
		expect(timeOf(canvas, 'setup-start')).toBeCloseTo(
			header.setupStart - performance.timeOrigin,
			0,
		);
		expect(timeOf(canvas, 'setup-end') - timeOf(canvas, 'setup-start')).toBeCloseTo(3, 0);

		render.markWarmUp(true);
		render.markWarmUp(false);
		render.begin(1);
		render.markFirstFrame(2, 4);
		render.markFirstFrameDone();
		sketch.markUploadDone(performance.now());
		sketch.markTexturesResident(performance.now());
		marks.update(header);
		expect([...canvas.attributes.keys()]).toEqual([
			'data-null3d-engine-start',
			'data-null3d-setup-start',
			'data-null3d-decode-done',
			'data-null3d-setup-end',
			'data-null3d-pipelines-ready',
			PIPELINES_COUNT_ATTRIBUTE,
			'data-null3d-upload-done',
			'data-null3d-textures-resident',
			'data-null3d-first-frame',
		]);
		expect(canvas.attributes.get(PIPELINES_COUNT_ATTRIBUTE)).toBe('4');
		expect(timeOf(canvas, 'first-frame')).toBeCloseTo(
			header.firstFrameDoneTime - performance.timeOrigin,
			0,
		);
		// Each mark that the header holds has its performance entry at the attribute's time. The page
		// marks the start's core, its built scene and its settled scene itself, as it hears of them.
		for (const name of READINESS_MARKS.filter(
			(mark) => mark !== 'core-ready' && mark !== 'scene-built' && mark !== 'settled',
		)) {
			const entries = performance.getEntriesByName(`null3d-${name}`);
			expect(entries).toHaveLength(1);
			expect(entries[0]?.startTime).toBeCloseTo(timeOf(canvas, name), 0);
		}

		// The header keeps its steps once per engine, and the marks once per start, so a later
		// update writes nothing new.
		const before = [...canvas.attributes];
		marks.update(header);
		expect([...canvas.attributes]).toEqual(before);
		expect(performance.getEntriesByName('null3d-first-frame')).toHaveLength(1);
	});

	it('write the first frame’s mark before the check reports that frame, when it lands during the check', () => {
		const buffer = createMetricsBuffer(true, 0);
		const render = new FrameRecorder(buffer, Role.Render);
		const header = new MetricsReader(buffer);
		render.begin(1);
		render.markFirstFrame(2, 3);
		// The thread that draws records the GPU's finish of the first frame right after the check
		// first reads that time, as it can between two reads of the page.
		let reads = 0;
		const racing = Object.create(header, {
			firstFrameDoneTime: {
				get() {
					const time = header.firstFrameDoneTime;
					if (reads++ === 0) render.markFirstFrameDone();
					return time;
				},
			},
		}) as MetricsReader;
		const canvas = fakeCanvas();
		const marks = new ReadinessMarks(canvas, 0);
		let checks = 0;
		while (!marks.firstFrameDone(racing)) checks++;
		expect(checks).toBeLessThan(2);
		expect(timeOf(canvas, 'first-frame')).toBeCloseTo(
			header.firstFrameDoneTime - performance.timeOrigin,
			0,
		);
		expect(canvas.attributes.get(PIPELINES_COUNT_ATTRIBUTE)).toBe('3');
	});
});
