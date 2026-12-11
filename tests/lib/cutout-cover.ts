// The cut-out cover of a texture as the GPU's bilinear filter reads it, for unit tests of mip levels
// that keep it, and a picture of thin needles whose cover a box filter's levels lose.

/** 8-bit RGBA texels with rows from the top. */
export interface Texels {
	width: number;
	height: number;
	data: Uint8Array;
}

/**
 * The share of a texture where its bilinear filtered alpha reaches the cutoff, from four by four
 * points in each texel, with the texture repeating at its edges.
 */
export function cutoutCover({ width, height, data }: Texels, cutoff = 0.5): number {
	const alpha = (x: number, y: number) => {
		const wx = ((x % width) + width) % width;
		const wy = ((y % height) + height) % height;
		return (data[(wy * width + wx) * 4 + 3] as number) / 255;
	};
	let covered = 0;
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++)
			for (let j = 0; j < 4; j++)
				for (let i = 0; i < 4; i++) {
					const px = x + (i + 0.5) / 4 - 0.5;
					const py = y + (j + 0.5) / 4 - 0.5;
					const [x0, y0] = [Math.floor(px), Math.floor(py)];
					const [fx, fy] = [px - x0, py - y0];
					const value =
						(alpha(x0, y0) * (1 - fx) + alpha(x0 + 1, y0) * fx) * (1 - fy) +
						(alpha(x0, y0 + 1) * (1 - fx) + alpha(x0 + 1, y0 + 1) * fx) * fy;
					if (value >= cutoff) covered += 1;
				}
	return covered / (width * height * 16);
}

/** The share of a texture's texels whose alpha reaches the cutoff. */
export function texelCover({ width, height, data }: Texels, cutoff = 0.5): number {
	let covered = 0;
	for (let i = 0; i < width * height; i++)
		if ((data[i * 4 + 3] as number) >= cutoff * 255) covered += 1;
	return covered / (width * height);
}

/** A square of thin needles: lines one texel wide that cross it two ways, in a leaf's green. */
export function needlePicture(side = 64): Texels {
	const data = new Uint8Array(side * side * 4);
	for (let y = 0; y < side; y++)
		for (let x = 0; x < side; x++) {
			const needle = (x + 2 * y) % 9 === 0 || (3 * x + y) % 11 === 0;
			data.set([40, 160, 40, needle ? 255 : 0], (y * side + x) * 4);
		}
	return { width: side, height: side, data };
}

/** The level below a texture, each texel the plain mean of the four above, as a box filter makes it. */
export function boxLevel({ width, height, data }: Texels): Texels {
	const [w, h] = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
	const out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++)
			for (let c = 0; c < 4; c++) {
				let sum = 0;
				for (const [dx, dy] of [
					[0, 0],
					[1, 0],
					[0, 1],
					[1, 1],
				] as const)
					sum += data[((y * 2 + dy) * width + x * 2 + dx) * 4 + c] as number;
				out[(y * w + x) * 4 + c] = Math.round(sum / 4);
			}
	return { width: w, height: h, data: out };
}
