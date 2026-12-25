import { describe, expect, test } from 'bun:test';
import { controlLabels, createControlBuffer } from '../shared/control.ts';
import { labelHomography } from '../shared/label-math.ts';
import { parseLabelSnapshot } from '../shared/label-snapshot.ts';
import {
	CAMERA_CENTER_X,
	CAMERA_CENTER_Y,
	CAMERA_HALF_HEIGHT,
	CAMERA_ORTHO,
	CAMERA_SHIFT_X,
	CAMERA_SHIFT_Y,
	GENERATION_SHIFT,
	LABEL_SHOWN,
	LABEL_STATE,
	LABEL_WORDS,
	LABEL_X,
	LABEL_Y,
	LABEL3D_STATE,
	LABEL3D_WORDS,
	type LabelRegion,
	parityTable,
	parityTable3d,
	presentLabels,
	setParityCount,
	setParityCount3d,
	TABLE_3D,
} from '../shared/labels.ts';
import { NativeLabelPresenter } from './label-presenter.ts';
import { LabelSlots } from './labels.ts';

const WIDTH = 800;
const HEIGHT = 600;

function cameraRecord(
	overrides: Partial<
		Record<'halfHeight' | 'ortho' | 'centerX' | 'centerY' | 'shiftX' | 'shiftY', number>
	> = {},
): number[] {
	const record = new Array<number>(18).fill(0);
	record[0] = 1;
	record[4] = 1;
	record[8] = 1;
	record[CAMERA_HALF_HEIGHT] = overrides.halfHeight ?? 0.5;
	record[CAMERA_ORTHO] = overrides.ortho ?? 0;
	record[CAMERA_CENTER_X] = overrides.centerX ?? 0;
	record[CAMERA_CENTER_Y] = overrides.centerY ?? 0;
	record[CAMERA_SHIFT_X] = overrides.shiftX ?? 0;
	record[CAMERA_SHIFT_Y] = overrides.shiftY ?? 0;
	return record;
}

const FRONT_WORLD = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -5];

function setup() {
	const buffer = createControlBuffer(false, 8, 8);
	const region = controlLabels(buffer);
	if (!region) throw new Error('no label region');
	const slots = new LabelSlots();
	const sent: ArrayBuffer[] = [];
	const cleared: number[] = [];
	let staleRecorded = 0;
	const presenter = new NativeLabelPresenter({
		slots,
		labelRegion: () => region,
		sendLabelFrame(snapshot) {
			sent.push(snapshot.slice(0));
		},
		clearLabels(viewToken) {
			cleared.push(viewToken);
		},
		recordBindingStale() {
			staleRecorded++;
		},
	});
	return {
		region,
		slots,
		sent,
		cleared,
		presenter,
		staleRecorded: () => staleRecorded,
	};
}

interface FrameLabels {
	readonly screen?: readonly {
		slot: number;
		generation: number;
		x: number;
		y: number;
		shown?: boolean;
	}[];
	readonly threeD?: readonly {
		slot: number;
		generation: number;
		matrix: number[];
		shown?: boolean;
	}[];
	readonly camera?: number[];
}

function show(region: LabelRegion, frame: number, labels: FrameLabels): void {
	const parity = frame & 1;
	const screen = labels.screen ?? [];
	for (const label of screen) {
		const at = parityTable(region, parity) + label.slot * LABEL_WORDS;
		region.floats[at + LABEL_X] = label.x;
		region.floats[at + LABEL_Y] = label.y;
		region.ints[at + LABEL_STATE] =
			(label.shown === false ? 0 : LABEL_SHOWN) | ((label.generation << GENERATION_SHIFT) >>> 0);
	}
	setParityCount(region, parity, screen.length);
	const three = labels.threeD ?? [];
	for (const label of three) {
		const at = parityTable3d(region, parity) + label.slot * LABEL3D_WORDS;
		for (let k = 0; k < 12; k++) region.floats[at + k] = label.matrix[k] as number;
		region.ints[at + LABEL3D_STATE] =
			(label.shown === false ? 0 : LABEL_SHOWN) | ((label.generation << GENERATION_SHIFT) >>> 0);
	}
	setParityCount3d(region, parity, three.length);
	region.parityCameras[parity]!.set(labels.camera ?? cameraRecord());
	presentLabels(region, frame);
}

function lastSnapshot(sent: ArrayBuffer[]) {
	const snapshot = sent.at(-1);
	if (!snapshot) throw new Error('no snapshot sent');
	return parseLabelSnapshot(snapshot);
}

describe('NativeLabelPresenter', () => {
	test('sends full-state snapshots of screen and 3D labels', () => {
		const { region, slots, sent, presenter } = setup();
		presenter.setView({ viewToken: 7, width: WIDTH, height: HEIGHT });
		slots.set('screen', 0, 0, 1);
		slots.set('world', TABLE_3D, 0, 2);
		expect(
			presenter.applyBinding({
				viewToken: 7,
				handle: 10,
				bindingEpoch: 1,
				op: 'bind',
				id: 'screen',
			}),
		).toBe(true);
		expect(
			presenter.applyBinding({
				viewToken: 7,
				handle: 11,
				bindingEpoch: 2,
				op: 'bind',
				id: 'world',
			}),
		).toBe(true);
		show(region, 1, {
			screen: [{ slot: 0, generation: 1, x: 0.5, y: -0.5 }],
			threeD: [{ slot: 0, generation: 2, matrix: FRONT_WORLD }],
		});
		expect(presenter.update()).toBe(true);
		const snapshot = lastSnapshot(sent);
		expect(snapshot.header).toEqual({
			viewToken: 7,
			bindingEpoch: 2,
			presentedFrame: 1,
			recordCount: 2,
		});
		expect(snapshot.records[0]).toEqual({ handle: 10, kind: 1, shown: true, x: 600, y: 450 });
		const expected = new Float32Array(9);
		const camera = new Float32Array(cameraRecord());
		expect(labelHomography(FRONT_WORLD, 0, camera, WIDTH, HEIGHT, expected)).toBe(true);
		const record = snapshot.records[1];
		expect(record?.handle).toBe(11);
		expect(record?.kind).toBe(2);
		for (let k = 0; k < 9; k++)
			expect(record?.matrix?.[k] as number).toBeCloseTo(expected[k] as number, 5);
		expect(presenter.stats()).toEqual({ labelBindingsStale: 0, labelSnapshotsSent: 1 });
		// An unchanged frame sends nothing.
		expect(presenter.update()).toBe(false);
		expect(sent).toHaveLength(1);
	});

	test('holds a screen label under the half-pixel move threshold and writes its shown position', () => {
		const { region, slots, sent, presenter } = setup();
		presenter.setView({ viewToken: 1, width: WIDTH, height: HEIGHT });
		slots.set('a', 0, 0, 0);
		presenter.applyBinding({ viewToken: 1, handle: 1, bindingEpoch: 1, op: 'bind', id: 'a' });
		show(region, 1, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]).toMatchObject({ x: 400, y: 300 });
		// 0.4 CSS pixels to the right: too little to send.
		show(region, 2, { screen: [{ slot: 0, generation: 0, x: 0.001, y: 0 }] });
		expect(presenter.update()).toBe(false);
		expect(sent).toHaveLength(1);
		// Another binding changing does not move this label past the threshold in the snapshot.
		slots.set('b', 0, 1, 0);
		presenter.applyBinding({ viewToken: 1, handle: 2, bindingEpoch: 2, op: 'bind', id: 'b' });
		show(region, 3, {
			screen: [
				{ slot: 0, generation: 0, x: 0.001, y: 0 },
				{ slot: 1, generation: 0, x: 0, y: 0 },
			],
		});
		expect(presenter.update()).toBe(true);
		const snapshot = lastSnapshot(sent);
		expect(snapshot.records[0]).toEqual({ handle: 1, kind: 1, shown: true, x: 400, y: 300 });
		expect(snapshot.records[1]).toMatchObject({ handle: 2, x: 400, y: 300 });
		// 0.6 CSS pixels from the shown place: now it moves.
		show(region, 4, {
			screen: [
				{ slot: 0, generation: 0, x: 0.0015, y: 0 },
				{ slot: 1, generation: 0, x: 0, y: 0 },
			],
		});
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]).toMatchObject({ handle: 1, y: 300 });
		expect(lastSnapshot(sent).records[0]?.x as number).toBeCloseTo(400.6, 4);
	});

	test('updates 3D labels on exact matrix, camera and view size changes', () => {
		const { region, slots, sent, presenter } = setup();
		presenter.setView({ viewToken: 2, width: WIDTH, height: HEIGHT });
		slots.set('a', TABLE_3D, 0, 0);
		slots.set('b', TABLE_3D, 1, 0);
		presenter.applyBinding({ viewToken: 2, handle: 5, bindingEpoch: 1, op: 'bind', id: 'a' });
		presenter.applyBinding({ viewToken: 2, handle: 6, bindingEpoch: 2, op: 'bind', id: 'b' });
		show(region, 1, {
			threeD: [
				{ slot: 0, generation: 0, matrix: FRONT_WORLD },
				{ slot: 1, generation: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -7] },
			],
		});
		expect(presenter.update()).toBe(true);
		expect(sent).toHaveLength(1);
		// A matrix change of one float, however small, updates a 3D label.
		const moved = [...FRONT_WORLD];
		moved[3] = 0.00001;
		show(region, 2, {
			threeD: [
				{ slot: 0, generation: 0, matrix: moved },
				{ slot: 1, generation: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -7] },
			],
		});
		expect(presenter.update()).toBe(true);
		const matrixFrame = lastSnapshot(sent);
		expect(matrixFrame.header.presentedFrame).toBe(2);
		expect(matrixFrame.records).toHaveLength(2);
		// A camera change updates both 3D labels.
		show(region, 3, {
			threeD: [
				{ slot: 0, generation: 0, matrix: moved },
				{ slot: 1, generation: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -7] },
			],
			camera: cameraRecord({ shiftX: 0.1 }),
		});
		expect(presenter.update()).toBe(true);
		const cameraFrame = lastSnapshot(sent);
		expect(cameraFrame.header.presentedFrame).toBe(3);
		const expectedShifted = new Float32Array(9);
		labelHomography(
			moved,
			0,
			new Float32Array(cameraRecord({ shiftX: 0.1 })),
			WIDTH,
			HEIGHT,
			expectedShifted,
		);
		for (let k = 0; k < 9; k++)
			expect(cameraFrame.records[0]?.matrix?.[k] as number).toBeCloseTo(
				expectedShifted[k] as number,
				5,
			);
		// A view size change updates the homography too.
		presenter.setView({ viewToken: 2, width: 1000, height: 500 });
		show(region, 4, {
			threeD: [
				{ slot: 0, generation: 0, matrix: moved },
				{ slot: 1, generation: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -7] },
			],
			camera: cameraRecord({ shiftX: 0.1 }),
		});
		expect(presenter.update()).toBe(true);
		const resized = lastSnapshot(sent);
		const expectedResized = new Float32Array(9);
		labelHomography(
			moved,
			0,
			new Float32Array(cameraRecord({ shiftX: 0.1 })),
			1000,
			500,
			expectedResized,
		);
		for (let k = 0; k < 9; k++)
			expect(resized.records[0]?.matrix?.[k] as number).toBeCloseTo(
				expectedResized[k] as number,
				5,
			);
	});

	test('treats a late detach after view token 0 as redundant without counting stale', () => {
		const { presenter } = setup();
		presenter.setView({ viewToken: 4, width: WIDTH, height: HEIGHT });
		expect(
			presenter.applyBinding({
				viewToken: 4,
				handle: 1,
				bindingEpoch: 1,
				op: 'bind',
				id: 'a',
			}),
		).toBe(true);
		presenter.setView({ viewToken: 0, width: WIDTH, height: HEIGHT });
		expect(
			presenter.applyBinding({
				viewToken: 4,
				handle: 0,
				bindingEpoch: 2,
				op: 'detach',
				id: '',
			}),
		).toBe(true);
		expect(presenter.bindingCount).toBe(0);
		expect(presenter.stats().labelBindingsStale).toBe(0);
	});

	test('hides an invalid 3D plane and a label whose state or generation is hidden', () => {
		const { region, slots, sent, presenter } = setup();
		presenter.setView({ viewToken: 3, width: WIDTH, height: HEIGHT });
		slots.set('a', TABLE_3D, 0, 1);
		presenter.applyBinding({ viewToken: 3, handle: 8, bindingEpoch: 1, op: 'bind', id: 'a' });
		show(region, 1, { threeD: [{ slot: 0, generation: 1, matrix: FRONT_WORLD }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]?.kind).toBe(2);
		// Collapsing the plane hides the record.
		show(region, 2, {
			threeD: [{ slot: 0, generation: 1, matrix: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -5] }],
		});
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]).toEqual({ handle: 8, kind: 0, shown: false });
		// Staying hidden sends nothing.
		show(region, 3, {
			threeD: [{ slot: 0, generation: 1, matrix: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -5] }],
		});
		expect(presenter.update()).toBe(false);
		// A hidden table state or stale generation hides a valid plane.
		show(region, 4, { threeD: [{ slot: 0, generation: 2, matrix: FRONT_WORLD }] });
		expect(presenter.update()).toBe(false);
		show(region, 5, { threeD: [{ slot: 0, generation: 1, matrix: FRONT_WORLD, shown: false }] });
		expect(presenter.update()).toBe(false);
	});

	test('handles bind replacement, stale tokens, matching handles and epochs', () => {
		const { region, slots, sent, presenter, staleRecorded } = setup();
		presenter.setView({ viewToken: 4, width: WIDTH, height: HEIGHT });
		slots.set('a', 0, 0, 0);
		expect(
			presenter.applyBinding({ viewToken: 9, handle: 1, bindingEpoch: 1, op: 'bind', id: 'a' }),
		).toBe(false);
		expect(presenter.stats().labelBindingsStale).toBe(1);
		expect(staleRecorded()).toBe(1);
		expect(presenter.bindingCount).toBe(0);
		expect(
			presenter.applyBinding({ viewToken: 4, handle: 1, bindingEpoch: 1, op: 'bind', id: 'a' }),
		).toBe(true);
		show(region, 1, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent)).toMatchObject({
			header: { viewToken: 4, bindingEpoch: 1, presentedFrame: 1 },
			records: [{ handle: 1, kind: 1 }],
		});
		// A rebind replaces the old handle with a new one and epoch.
		expect(
			presenter.applyBinding({ viewToken: 4, handle: 2, bindingEpoch: 2, op: 'bind', id: 'a' }),
		).toBe(true);
		show(region, 2, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent)).toMatchObject({
			header: { bindingEpoch: 2 },
			records: [{ handle: 2, kind: 1 }],
		});
		// An unbind of the replaced handle is ignored.
		expect(
			presenter.applyBinding({ viewToken: 4, handle: 1, bindingEpoch: 3, op: 'unbind', id: 'a' }),
		).toBe(false);
		expect(presenter.bindingCount).toBe(1);
		show(region, 3, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(false);
		// The current handle unbinds and the next snapshot has no records.
		expect(
			presenter.applyBinding({ viewToken: 4, handle: 2, bindingEpoch: 3, op: 'unbind', id: 'a' }),
		).toBe(true);
		show(region, 4, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent)).toEqual({
			header: { viewToken: 4, bindingEpoch: 3, presentedFrame: 4, recordCount: 0 },
			records: [],
		});
		// Changing the view token clears the old bindings and rejects old-token commands.
		expect(
			presenter.applyBinding({ viewToken: 4, handle: 3, bindingEpoch: 4, op: 'bind', id: 'a' }),
		).toBe(true);
		presenter.setView({ viewToken: 5, width: WIDTH, height: HEIGHT });
		expect(presenter.bindingCount).toBe(0);
		expect(
			presenter.applyBinding({ viewToken: 4, handle: 4, bindingEpoch: 5, op: 'bind', id: 'a' }),
		).toBe(false);
		expect(presenter.stats().labelBindingsStale).toBe(2);
		expect(
			presenter.applyBinding({ viewToken: 5, handle: 5, bindingEpoch: 6, op: 'bind', id: 'a' }),
		).toBe(true);
		show(region, 5, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent)).toMatchObject({
			header: { viewToken: 5, bindingEpoch: 6 },
			records: [{ handle: 5 }],
		});
		// A detach command clears the table.
		expect(
			presenter.applyBinding({ viewToken: 5, handle: 0, bindingEpoch: 7, op: 'detach', id: '' }),
		).toBe(true);
		expect(presenter.bindingCount).toBe(0);
		show(region, 6, { screen: [] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).header).toMatchObject({
			viewToken: 5,
			bindingEpoch: 7,
			recordCount: 0,
		});
	});

	test('delivers hidden records for untracked bindings and follows slot and generation changes', () => {
		const { region, slots, sent, presenter } = setup();
		presenter.setView({ viewToken: 6, width: WIDTH, height: HEIGHT });
		presenter.applyBinding({ viewToken: 6, handle: 9, bindingEpoch: 1, op: 'bind', id: 'later' });
		show(region, 1, { screen: [] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]).toEqual({ handle: 9, kind: 0, shown: false });
		slots.set('later', 0, 0, 3);
		show(region, 2, { screen: [{ slot: 0, generation: 3, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]).toMatchObject({ handle: 9, kind: 1, shown: true });
		// A new generation in the table hides the old binding's slot.
		show(region, 3, { screen: [{ slot: 0, generation: 4, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records[0]).toEqual({ handle: 9, kind: 0, shown: false });
	});

	test('waits for a newer frame before sending a binding change at the same frame', () => {
		const { region, slots, sent, presenter } = setup();
		presenter.setView({ viewToken: 7, width: WIDTH, height: HEIGHT });
		slots.set('a', 0, 0, 0);
		slots.set('b', 0, 1, 0);
		presenter.applyBinding({ viewToken: 7, handle: 1, bindingEpoch: 1, op: 'bind', id: 'a' });
		show(region, 5, {
			screen: [
				{ slot: 0, generation: 0, x: 0, y: 0 },
				{ slot: 1, generation: 0, x: 0.5, y: 0.5 },
			],
		});
		expect(presenter.update()).toBe(true);
		presenter.applyBinding({ viewToken: 7, handle: 2, bindingEpoch: 2, op: 'bind', id: 'b' });
		// Still the same presented frame: wait for the next one.
		expect(presenter.update()).toBe(false);
		show(region, 6, {
			screen: [
				{ slot: 0, generation: 0, x: 0, y: 0 },
				{ slot: 1, generation: 0, x: 0.5, y: 0.5 },
			],
		});
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent)).toMatchObject({
			header: { presentedFrame: 6, recordCount: 2 },
			records: [{ handle: 1 }, { handle: 2 }],
		});
	});

	test('switching view tokens clears the previous view in the sink', () => {
		const { cleared, presenter } = setup();
		presenter.setView({ viewToken: 9, width: WIDTH, height: HEIGHT });
		presenter.setView({ viewToken: 0, width: 0, height: 0 });
		presenter.setView({ viewToken: 10, width: WIDTH, height: HEIGHT });
		expect(cleared).toEqual([9]);
	});

	test('stop clears bindings and tells the sink to clear the active view', () => {
		const { region, slots, sent, cleared, presenter } = setup();
		presenter.setView({ viewToken: 8, width: WIDTH, height: HEIGHT });
		slots.set('a', 0, 0, 0);
		presenter.applyBinding({ viewToken: 8, handle: 4, bindingEpoch: 1, op: 'bind', id: 'a' });
		show(region, 1, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		presenter.stop();
		expect(presenter.bindingCount).toBe(0);
		expect(cleared).toEqual([8]);
		expect(presenter.update()).toBe(false);
		// The same view can accept new bindings after a restart.
		expect(
			presenter.applyBinding({ viewToken: 8, handle: 5, bindingEpoch: 2, op: 'bind', id: 'a' }),
		).toBe(true);
		show(region, 2, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(true);
		expect(lastSnapshot(sent).records).toEqual([
			{ handle: 5, kind: 1, shown: true, x: 400, y: 300 },
		]);
		// Detaching the view stops snapshots.
		presenter.setView({ viewToken: 0, width: 0, height: 0 });
		show(region, 3, { screen: [{ slot: 0, generation: 0, x: 0, y: 0 }] });
		expect(presenter.update()).toBe(false);
		expect(sent).toHaveLength(2);
	});
});
