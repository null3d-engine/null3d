import { describe, expect, test } from 'bun:test';
import { controlLabels, createControlBuffer } from '../shared/control.ts';
import {
	CAMERA_FLOATS,
	GENERATION_SHIFT,
	LABEL_SHOWN,
	LABEL_STATE,
	LABEL_WORDS,
	LABEL_X,
	LABEL_Y,
	LABEL3D_STATE,
	LABEL3D_WORDS,
	parityTable,
	parityTable3d,
	presentLabels,
	setParityCount,
	setParityCount3d,
} from '../shared/labels.ts';
import {
	LABEL_RECORD_MATRIX,
	LABEL_RECORD_SHOWN,
	LABEL_RECORD_STATE,
	LABEL_RECORD_X,
	LABEL_RECORD_Y,
	type PresentedLabelFrame,
	readPresentedLabelFrame,
} from './label-reader.ts';

function setup() {
	const buffer = createControlBuffer(false, 4, 4);
	const region = controlLabels(buffer);
	if (!region) throw new Error('no label region');
	return { buffer, region };
}

function writeScreen(
	region: NonNullable<ReturnType<typeof controlLabels>>,
	parity: number,
	slot: number,
	generation: number,
	x: number,
	y: number,
	shown = true,
): void {
	const at = parityTable(region, parity) + slot * LABEL_WORDS;
	region.floats[at + LABEL_X] = x;
	region.floats[at + LABEL_Y] = y;
	region.ints[at + LABEL_STATE] =
		(shown ? LABEL_SHOWN : 0) | ((generation << GENERATION_SHIFT) >>> 0);
}

function write3d(
	region: NonNullable<ReturnType<typeof controlLabels>>,
	parity: number,
	slot: number,
	generation: number,
	matrix: number[],
	shown = true,
): void {
	const at = parityTable3d(region, parity) + slot * LABEL3D_WORDS;
	for (let k = 0; k < 12; k++) region.floats[at + k] = matrix[k] as number;
	region.ints[at + LABEL3D_STATE] =
		(shown ? LABEL_SHOWN : 0) | ((generation << GENERATION_SHIFT) >>> 0);
}

describe('readPresentedLabelFrame', () => {
	test('reads shown screen places, 3D matrices and whether each binding is shown', () => {
		const { region } = setup();
		const camera = Array.from({ length: CAMERA_FLOATS }, (_, i) => i / 10);
		writeScreen(region, 1, 0, 2, 0.5, -0.5);
		writeScreen(region, 1, 1, 5, -1, 1);
		const matrix = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
		write3d(region, 1, 0, 3, matrix);
		setParityCount(region, 1, 2);
		setParityCount3d(region, 1, 1);
		region.parityCameras[1].set(camera);
		presentLabels(region, 9);

		const tables = Uint8Array.of(0, 1, 0, 1);
		const slots = Int32Array.of(0, 0, 1, 1);
		const generations = Int32Array.of(2, 3, 5, 0);
		const next = new Float64Array(4 * LABEL_RECORD_STATE).fill(99);
		const cameraNext = new Float32Array(CAMERA_FLOATS);
		const stamp: PresentedLabelFrame = { sequence: 0, frame: 0 };
		expect(
			readPresentedLabelFrame(
				region,
				tables,
				slots,
				generations,
				4,
				next,
				cameraNext,
				800,
				600,
				stamp,
			),
		).toBe(true);
		expect(stamp.frame).toBe(9);
		expect(next[LABEL_RECORD_STATE + LABEL_RECORD_SHOWN]).toBe(1);
		expect(next[0 * LABEL_RECORD_STATE + LABEL_RECORD_SHOWN]).toBe(1);
		expect(next[0 * LABEL_RECORD_STATE + LABEL_RECORD_X]).toBe(600);
		expect(next[0 * LABEL_RECORD_STATE + LABEL_RECORD_Y]).toBe(450);
		expect(next[2 * LABEL_RECORD_STATE + LABEL_RECORD_X]).toBe(0);
		expect(next[2 * LABEL_RECORD_STATE + LABEL_RECORD_Y]).toBe(0);
		for (let k = 0; k < 12; k++)
			expect(next[1 * LABEL_RECORD_STATE + LABEL_RECORD_MATRIX + k]).toBe(matrix[k]);
		// The fourth binding asks for a 3D slot past the presented count.
		expect(next[3 * LABEL_RECORD_STATE + LABEL_RECORD_SHOWN]).toBe(0);
		expect(Array.from(cameraNext)).toEqual(camera.map(Math.fround));
	});

	test('hides a binding whose generation no longer matches, including high generations', () => {
		const { region } = setup();
		writeScreen(region, 0, 0, 2, 0, 0);
		writeScreen(region, 0, 1, 0xc000, 0.5, 0.5);
		setParityCount(region, 0, 2);
		presentLabels(region, 2);
		const tables = Uint8Array.of(0, 0);
		const slots = Int32Array.of(0, 1);
		const generations = Int32Array.of(3, 0xc000);
		const next = new Float64Array(2 * LABEL_RECORD_STATE);
		const stamp: PresentedLabelFrame = { sequence: 0, frame: 0 };
		expect(
			readPresentedLabelFrame(
				region,
				tables,
				slots,
				generations,
				2,
				next,
				undefined,
				800,
				600,
				stamp,
			),
		).toBe(true);
		expect(stamp.frame).toBe(2);
		expect(next[LABEL_RECORD_SHOWN]).toBe(0);
		expect(next[LABEL_RECORD_STATE + LABEL_RECORD_SHOWN]).toBe(1);
		expect(next[LABEL_RECORD_STATE + LABEL_RECORD_X]).toBe(600);
		expect(next[LABEL_RECORD_STATE + LABEL_RECORD_Y]).toBe(150);
	});

	test('hides untouched or out-of-range slots and does not copy a camera unless asked', () => {
		const { region } = setup();
		presentLabels(region, 4);
		const next = new Float64Array(3 * LABEL_RECORD_STATE).fill(7);
		const stamp: PresentedLabelFrame = { sequence: 0, frame: 0 };
		expect(
			readPresentedLabelFrame(
				region,
				Uint8Array.of(0, 1, 0),
				Int32Array.of(-1, 0, 99),
				Int32Array.of(0, 0, 0),
				3,
				next,
				undefined,
				640,
				360,
				stamp,
			),
		).toBe(true);
		expect(stamp.frame).toBe(4);
		for (let i = 0; i < 3; i++) expect(next[i * LABEL_RECORD_STATE + LABEL_RECORD_SHOWN]).toBe(0);
	});

	test('returns false with no region, no bindings, an odd sequence or no consistent retry', () => {
		const { region } = setup();
		const next = new Float64Array(LABEL_RECORD_STATE);
		const tables = Uint8Array.of(0);
		const slots = Int32Array.of(0);
		const generations = Int32Array.of(0);
		const stamp: PresentedLabelFrame = { sequence: 0, frame: 0 };
		expect(
			readPresentedLabelFrame(
				undefined,
				tables,
				slots,
				generations,
				1,
				next,
				undefined,
				800,
				600,
				stamp,
			),
		).toBe(false);
		expect(
			readPresentedLabelFrame(
				region,
				tables,
				slots,
				generations,
				0,
				next,
				undefined,
				800,
				600,
				stamp,
			),
		).toBe(true);
		expect(stamp.frame).toBe(0);
		const sequence = region.ints[0] as number;
		Atomics.add(region.ints, 0, 1);
		expect(
			readPresentedLabelFrame(
				region,
				tables,
				slots,
				generations,
				1,
				next,
				undefined,
				800,
				600,
				stamp,
			),
		).toBe(false);
		Atomics.store(region.ints, 0, sequence);
		expect(
			readPresentedLabelFrame(
				region,
				tables,
				slots,
				generations,
				1,
				next,
				undefined,
				800,
				600,
				stamp,
			),
		).toBe(true);
		expect(stamp.frame).toBe(0);
	});
});
