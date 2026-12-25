// The stars of the demos' night sky: a list of the real stars that an eye sees, with their places,
// brightness and colors, from Wikidata. `write-stars.ts` makes the file, `stars.bin`. A star takes
// six bytes: its right ascension and declination in 16 bits each, then its magnitude and its color
// in 8 bits each. That is finer than a pixel of the sky and than a step of brightness that shows.
// The Milky Way between them is a small picture, `milky-way.jpg`, which `write-milky-way.ts` makes.
import type { Assets, StarMap } from '@null3d/engine';

/** One star, as `write-stars.ts` finds it. */
export interface Star {
	/** Its place in the sky, in degrees. */
	rightAscension: number;
	declination: number;
	magnitude: number;
	/** The temperature of its color, in kelvins. */
	temperature: number;
}

/** The bytes that a star takes in the file. */
const BYTES = 6;
/** The numbers that the engine takes for a star. */
const NUMBERS = 4;
/** The degrees in a step of right ascension and of declination. */
const [ACROSS, UP] = [360 / 65_536, 90 / 32_767] as const;
/** The magnitudes in a step, and the magnitude of the lowest value. */
const [STEP, BRIGHTEST] = [1 / 30, -2] as const;
/** A color is stored as a million over its temperature, in steps of this many. */
const WARMTH = 2;

/** Packs a list of stars, none fainter than magnitude 6.5, into the bytes of the file. */
export function packStars(stars: readonly Star[]): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(stars.length * BYTES);
	const view = new DataView(bytes.buffer);
	stars.forEach((star, k) => {
		const at = k * BYTES;
		view.setUint16(at, Math.round(star.rightAscension / ACROSS) % 65_536, true);
		view.setInt16(at + 2, Math.round(star.declination / UP), true);
		view.setUint8(at + 4, Math.round((star.magnitude - BRIGHTEST) / STEP));
		view.setUint8(at + 5, Math.min(255, Math.round(1e6 / star.temperature / WARMTH)));
	});
	return bytes;
}

/** The list of the file's stars, as `assets.starMapFromData` takes it. */
export function readStars(file: ArrayBuffer): Float32Array {
	const view = new DataView(file);
	const count = Math.floor(file.byteLength / BYTES);
	const stars = new Float32Array(count * NUMBERS);
	for (let k = 0; k < count; k++) {
		const at = k * BYTES;
		stars[k * NUMBERS] = view.getUint16(at, true) * ACROSS;
		stars[k * NUMBERS + 1] = view.getInt16(at + 2, true) * UP;
		stars[k * NUMBERS + 2] = view.getUint8(at + 4) * STEP + BRIGHTEST;
		stars[k * NUMBERS + 3] = 1e6 / (Math.max(1, view.getUint8(at + 5)) * WARMTH);
	}
	return stars;
}

/** Downloads the real stars and the Milky Way, and makes their map for the physical sky. */
export async function loadStars(assets: Assets): Promise<StarMap> {
	const [response, picture] = await Promise.all([
		fetch(new URL('./stars.bin', import.meta.url)),
		assets.loadImageBitmap(new URL('./milky-way.jpg', import.meta.url), { flipY: false }),
	]);
	if (!response.ok) throw new Error(`the star list did not download: ${response.status}`);
	const { width, height } = picture;
	const canvas = new OffscreenCanvas(width, height).getContext('2d');
	if (!canvas) throw new Error('the browser gives no 2D canvas to read the Milky Way with');
	canvas.drawImage(picture, 0, 0);
	picture.close();
	return assets.starMapFromData(readStars(await response.arrayBuffer()), {
		glow: canvas.getImageData(0, 0, width, height),
	});
}
