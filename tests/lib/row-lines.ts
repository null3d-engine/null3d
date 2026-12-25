// Finds a level line in a picture, sharp or soft, among clouds that slope. A line crosses the whole
// picture at one height, and a slope brightens by the same amount from row to row. So a band of rows
// counts by how far it stands out from the bands above and below it, which a straight slope does not
// change, and only by as much as most columns share, which single clouds do not reach.

/** The columns, side by side, that a picture's rows are averaged over. */
export const COLUMNS = 16;

/** The heights of the bands that are compared. */
interface Band {
	/** The rows of the band, and of the bands above and below it. */
	readonly rows: number;
	/** The columns that must all show the difference. */
	readonly agree: number;
	/** The most levels of 255 by which a band without a line stands out. */
	readonly limit: number;
}

/**
 * Narrow bands find sharp edges and thin lines, and wide ones the soft edges of a fade. Far clouds
 * sway a wide band in many columns at once, so a line across half of the picture must be stronger
 * than one across nearly all of it.
 */
const BANDS: readonly Band[] = [
	{ rows: 1, agree: 8, limit: 1.2 },
	{ rows: 2, agree: 8, limit: 1.5 },
	{ rows: 2, agree: 9, limit: 1.2 },
	{ rows: 6, agree: 8, limit: 3.5 },
	{ rows: 6, agree: 13, limit: 1.2 },
	{ rows: 12, agree: 8, limit: 9.5 },
	{ rows: 12, agree: 16, limit: 2 },
	{ rows: 24, agree: 8, limit: 19 },
	{ rows: 24, agree: 16, limit: 3.5 },
];

/** The brightness of the RGBA pixel that starts at a byte, in levels of 255. */
export const luminance = (pixels: Uint8Array, at: number): number =>
	0.2126 * (pixels[at] ?? 0) + 0.7152 * (pixels[at + 1] ?? 0) + 0.0722 * (pixels[at + 2] ?? 0);

/** The mean brightness of each column in each row of a picture of RGBA bytes, in levels of 255. */
export function columnMeans(pixels: Uint8Array, width: number): Float64Array[] {
	const across = Math.floor(width / COLUMNS);
	return Array.from({ length: pixels.length / 4 / width }, (_, y) => {
		const row = new Float64Array(COLUMNS);
		for (let x = 0; x < across * COLUMNS; x++) {
			const column = Math.floor(x / across);
			row[column] = (row[column] ?? 0) + luminance(pixels, 4 * (y * width + x)) / across;
		}
		return row;
	});
}

/** The strongest line of a picture: its size as a share of its band's limit, and where it lies. */
export interface Line {
	/** From 1 on, the picture shows a line. */
	share: number;
	/** The levels by which the band stands out. */
	levels: number;
	/** The first row of the band, and its height in rows. */
	row: number;
	rows: number;
}

/** The strongest line whose band starts from the row `from` up to the row `to`. */
export function strongestLine(means: readonly Float64Array[], from: number, to: number): Line {
	// The sums of all rows above each row, so a band's mean is one difference.
	const sums = [new Float64Array(COLUMNS)];
	for (const [y, row] of means.entries()) sums.push(row.map((v, c) => v + (sums[y]?.[c] ?? 0)));
	let strongest: Line = { share: 0, levels: 0, row: from, rows: 0 };
	for (const { rows, agree, limit } of BANDS)
		for (let y = from; y < to; y++) {
			// The band's sum counts twice, less the sums of the bands above and below it.
			const sum = (at: number, column: number) => sums[at]?.[column] ?? Number.NaN;
			const out = Float64Array.from(
				{ length: COLUMNS },
				(_, column) =>
					(3 * (sum(y + rows, column) - sum(y, column)) -
						(sum(y + 2 * rows, column) - sum(y - rows, column))) /
					rows,
			).sort();
			if (out.some(Number.isNaN)) throw new Error(`Too few rows round row ${y} for a band`);
			const levels = Math.max(out[COLUMNS - agree] ?? 0, -(out[agree - 1] ?? 0));
			if (levels / limit > strongest.share)
				strongest = { share: levels / limit, levels, row: y, rows };
		}
	return strongest;
}
