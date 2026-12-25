// Reads one presented frame of label tables into a caller-owned record array under the sequence
// retry. This is shared by the web element loop and the native snapshot presenter so both follow
// the same frame and camera.

import { LABEL_READ_TRIES } from '../shared/label-math';
import {
	GENERATION_SHIFT,
	LABEL_SHOWN,
	LABEL_STATE,
	LABEL_WORDS,
	LABEL_X,
	LABEL_Y,
	LABEL3D_STATE,
	LABEL3D_WORDS,
	type LabelRegion,
	labelSequence,
	PRESENTED_TABLE,
	presentedCount,
	presentedCount3d,
	presentedFrame,
	presentedTable3d,
	TABLE_3D,
} from '../shared/labels';

/** Numbers kept for each binding: screen x, y, shown and the twelve matrix values. */
export const LABEL_RECORD_STATE = 16;
export const LABEL_RECORD_X = 0;
export const LABEL_RECORD_Y = 1;
export const LABEL_RECORD_SHOWN = 2;
export const LABEL_RECORD_MATRIX = 3;

/** The sequence and frame that one consistent read observed. */
export interface PresentedLabelFrame {
	sequence: number;
	frame: number;
}

/**
 * Reads every binding's place from the presented tables into `next`, retrying when the drawing
 * thread changed the tables. Writes the observed sequence and frame into `stamp` and returns true
 * when a consistent read completed; returns false otherwise.
 */
export function readPresentedLabelFrame(
	region: LabelRegion | undefined,
	tables: Uint8Array,
	slots: Int32Array,
	generations: Int32Array,
	count: number,
	next: Float64Array,
	camera: Float32Array | Float64Array | undefined,
	width: number,
	height: number,
	stamp: PresentedLabelFrame,
): boolean {
	if (region === undefined) return false;
	const { ints, floats } = region;
	for (let attempt = 0; attempt < LABEL_READ_TRIES; attempt++) {
		const sequence = labelSequence(region);
		if ((sequence & 1) !== 0) continue;
		const labels = presentedCount(region);
		const labels3d = presentedCount3d(region);
		const table3d = presentedTable3d(region);
		const frame = presentedFrame(region);
		for (let i = 0; i < count; i++) {
			const slot = slots[i] as number;
			const n = i * LABEL_RECORD_STATE;
			if (tables[i] === TABLE_3D) {
				const at = table3d + slot * LABEL3D_WORDS;
				const state = slot >= 0 && slot < labels3d ? (ints[at + LABEL3D_STATE] as number) : 0;
				const shown = (state & LABEL_SHOWN) !== 0 && state >>> GENERATION_SHIFT === generations[i];
				next[n + LABEL_RECORD_SHOWN] = shown ? 1 : 0;
				if (!shown) continue;
				for (let k = 0; k < 12; k++) next[n + LABEL_RECORD_MATRIX + k] = floats[at + k] as number;
				continue;
			}
			const at = PRESENTED_TABLE + slot * LABEL_WORDS;
			const state = slot >= 0 && slot < labels ? (ints[at + LABEL_STATE] as number) : 0;
			const shown = (state & LABEL_SHOWN) !== 0 && state >>> GENERATION_SHIFT === generations[i];
			next[n + LABEL_RECORD_SHOWN] = shown ? 1 : 0;
			if (!shown) continue;
			next[n + LABEL_RECORD_X] = (((floats[at + LABEL_X] as number) + 1) / 2) * width;
			next[n + LABEL_RECORD_Y] = ((1 - (floats[at + LABEL_Y] as number)) / 2) * height;
		}
		camera?.set(region.presentedCamera);
		if (labelSequence(region) !== sequence) continue;
		stamp.sequence = sequence;
		stamp.frame = frame;
		return true;
	}
	return false;
}
