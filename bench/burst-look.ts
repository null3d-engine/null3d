// How the frames in a row of two or more builds look beside finer ones: reads the pictures that
// route-cost.ts saves with --burst and prints four figures for each folder. From the repository root:
//   bun --conditions=null3d-source bench/burst-look.ts out/fine out/plain out/other
// The first folder holds the reference. Its pictures may be a whole number of times larger each way,
// as `--ratio 4` draws them beside `--ratio 1`, and each block of pixels then counts as one, blended as
// light. The figures are in levels of 255 of brightness, over all frames of a row:
//   error     the mean difference from the reference
//   sharp     how much neighboring pixels differ, as a share of the reference's difference
//   flicker   change from frame to frame that the reference does not have
//   smear     change that the reference has and the picture lacks: something moved and left itself
// It prints a line for the frames in flight and one for the held view, and with --parts the same for
// the picture's upper, middle and lower third, since leaves, water and near grass lie apart in them.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodePngRgba } from '../packages/cli/src/png.js';

/** A picture's brightness from 0 to 255, row by row. */
export interface Gray {
	width: number;
	height: number;
	at: Float32Array;
}

/** What a row of frames shows beside its reference. */
export interface Look {
	error: number;
	sharp: number;
	flicker: number;
	smear: number;
}

/** The brightness of `data`, RGBA bytes, with each block of `block` x `block` pixels blended as light. */
export function grayOf(width: number, height: number, data: Uint8Array, block = 1): Gray {
	const [w, h] = [Math.floor(width / block), Math.floor(height / block)];
	const at = new Float32Array(w * h);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const sums = [0, 0, 0];
			for (let dy = 0; dy < block; dy++)
				for (let dx = 0; dx < block; dx++) {
					const from = ((y * block + dy) * width + x * block + dx) * 4;
					for (let c = 0; c < 3; c++) sums[c] = (sums[c] ?? 0) + (data[from + c] ?? 0) ** 2.2;
				}
			const [r = 0, g = 0, b = 0] = sums.map((sum) => (sum / block ** 2) ** (1 / 2.2));
			at[y * w + x] = 0.299 * r + 0.587 * g + 0.114 * b;
		}
	return { width: w, height: h, at };
}

/** The four figures of `frames` beside `reference`, over the rows from `top` to `bottom`, as shares. */
export function lookOf(
	frames: readonly Gray[],
	reference: readonly Gray[],
	[top, bottom] = [0, 1],
): Look {
	const [first] = reference;
	if (!first || frames.length !== reference.length)
		throw new Error(`${frames.length} frames beside ${reference.length} of the reference`);
	const { width, height } = first;
	const [from, to] = [Math.floor(height * (top ?? 0)), Math.floor(height * (bottom ?? 1)) - 1];
	const [sum, own, wanted, more, less] = [0, 1, 2, 3, 4];
	const all = new Float64Array(5);
	const add = (place: number, value: number) => {
		all[place] = (all[place] ?? 0) + value;
	};
	const steps = (at: Float32Array, k: number) =>
		Math.abs((at[k + 1] ?? 0) - (at[k] ?? 0)) + Math.abs((at[k + width] ?? 0) - (at[k] ?? 0));
	for (const [n, frame] of frames.entries()) {
		const fine = reference[n] as Gray;
		if (frame.width !== width || frame.height !== height)
			throw new Error(`a frame of ${frame.width}x${frame.height} beside one of ${width}x${height}`);
		const [before, fineBefore] = [frames[n - 1], reference[n - 1]];
		for (let y = from; y < to; y++)
			for (let x = 0; x < width - 1; x++) {
				const k = y * width + x;
				const [a = 0, b = 0] = [frame.at[k], fine.at[k]];
				add(sum, Math.abs(a - b));
				add(own, steps(frame.at, k));
				add(wanted, steps(fine.at, k));
				if (!before || !fineBefore) continue;
				const change = Math.abs(a - (before.at[k] ?? 0)) - Math.abs(b - (fineBefore.at[k] ?? 0));
				add(change > 0 ? more : less, Math.abs(change));
			}
	}
	const pixels = (to - from) * (width - 1);
	const pairs = Math.max(1, frames.length - 1);
	const [error = 0, ours = 0, theirs = 0, flicker = 0, smear = 0] = all;
	return {
		error: error / pixels / frames.length,
		sharp: ours / Math.max(theirs, 1e-6),
		flicker: flicker / pixels / pairs,
		smear: smear / pixels / pairs,
	};
}

/** The files of a row, `flown` or `held`, in `folder`, in the order of their frames. */
export function rowOf(files: readonly string[], row: string): string[] {
	const numbered = files.flatMap((file) => {
		const found = new RegExp(`${row}-(\\d+)\\.png$`).exec(file);
		return found ? [{ file, n: Number(found[1]) }] : [];
	});
	return numbered.sort((a, b) => a.n - b.n).map(({ file }) => file);
}

/**
 * The brightness of the picture in `file`, blended so that it is `width` pixels wide. Takes a picture
 * without an alpha channel too, as a browser's screenshot often is.
 */
export function pictureOf(file: string, width?: number): Gray {
	const png = decodePngRgba(readFileSync(file), file);
	return grayOf(png.width, png.height, png.data, width ? Math.round(png.width / width) : 1);
}

if (import.meta.main) {
	const folders = process.argv.slice(2).filter((word) => !word.startsWith('--'));
	const parts = process.argv.includes('--parts');
	const [fine, ...others] = folders;
	if (!fine || others.length === 0) throw new Error('burst-look.ts takes a reference and a folder');
	const read = (folder: string, row: string, width?: number): Gray[] =>
		rowOf(readdirSync(resolve(folder)), row).map((file) =>
			pictureOf(join(resolve(folder), file), width),
		);
	for (const row of ['flown', 'held']) {
		let reference: Gray[] | undefined;
		for (const folder of others) {
			const frames = read(folder, row);
			if (frames.length === 0) continue;
			reference ??= read(fine, row, frames[0]?.width);
			const areas = parts
				? { all: [0, 1], top: [0, 1 / 3], middle: [1 / 3, 2 / 3], low: [2 / 3, 1] }
				: { all: [0, 1] };
			for (const [name, area] of Object.entries(areas)) {
				const { error, sharp, flicker, smear } = lookOf(
					frames,
					reference,
					area as [number, number],
				);
				console.log(
					`${row} ${name.padEnd(6)} ${folder}: error ${error.toFixed(2)}, sharp ${sharp.toFixed(2)}, flicker ${flicker.toFixed(2)}, smear ${smear.toFixed(2)}`,
				);
			}
		}
	}
}
