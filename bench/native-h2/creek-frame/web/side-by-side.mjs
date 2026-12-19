// Puts two pictures of one size side by side for a person to look at, and checks the result.
//
//   node bench/native-h2/creek-frame/web/side-by-side.mjs --left <a.png> --right <b.png> --out <file.png>
//   node bench/native-h2/creek-frame/web/side-by-side.mjs --left <a.png> --right <b.png> --check <file.png>
//
// It reads the written file again and compares each half with its own picture, byte for byte. A file
// whose halves do not match is removed, so no look page can show it. --check does the same for a
// file that exists, and leaves the file alone.

import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { loadPng, option, savePng } from './page.mjs';

/** The two pictures as one RGBA picture, `left` first. */
export function joinHalves(left, right) {
	if (left.width !== right.width || left.height !== right.height)
		throw new Error('the two pictures have different sizes');
	const { width, height } = left;
	const data = new Uint8Array(width * 2 * height * 4).fill(255);
	[left, right].forEach(({ rgb }, half) => {
		for (let y = 0, from = 0; y < height; y++)
			for (let x = 0, to = (y * width * 2 + half * width) * 4; x < width; x++, to += 4) {
				data[to] = rgb[from++];
				data[to + 1] = rgb[from++];
				data[to + 2] = rgb[from++];
			}
	});
	return { width: width * 2, height, data };
}

/** The names of the halves of `joined` that differ from their own picture, or `size`. */
export function wrongHalves(joined, left, right) {
	const { width, height } = left;
	if (joined.width !== width * 2 || joined.height !== height) return ['size'];
	return [left, right].flatMap(({ rgb }, half) => {
		for (let y = 0; y < height; y++) {
			const from = y * width * 3;
			const at = (y * width * 2 + half * width) * 3;
			const row = joined.rgb.subarray(at, at + width * 3);
			if (row.compare(rgb, from, from + width * 3) !== 0) return [half ? 'right' : 'left'];
		}
		return [];
	});
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const left = loadPng(resolve(option('--left')));
	const right = loadPng(resolve(option('--right')));
	const check = option('--check');
	const out = resolve(check ?? option('--out'));
	let wrong;
	if (check) wrong = wrongHalves(loadPng(out), left, right);
	else {
		const joined = joinHalves(left, right);
		const folder = mkdtempSync(join(dirname(out), '.side-by-side-'));
		try {
			const draft = join(folder, basename(out));
			savePng(draft, joined.width, joined.height, joined.data);
			wrong = wrongHalves(loadPng(draft), left, right);
			if (wrong.length === 0) renameSync(draft, out);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}
	console.log(
		wrong.length
			? `${out}: wrong: ${wrong.join(', ')}`
			: `${out}: both halves match their pictures`,
	);
	if (wrong.length) process.exitCode = 1;
}
