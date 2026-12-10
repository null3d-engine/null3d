// Words, counts and file paths in what the commands print.
import { isAbsolute, relative } from 'node:path';

/**
 * A count with its noun, such as `1 error` or `3 draw calls`.
 *
 * @param {number} count
 * @param {string} noun
 * @param {string} [plural] The noun for any count but one, when it is not the noun with an s.
 */
export const counted = (count, noun, plural = `${noun}s`) =>
	`${count} ${count === 1 ? noun : plural}`;

/**
 * A file as a summary names it: from the current folder when the file is inside it, and in full
 * elsewhere.
 *
 * @param {string} file
 */
export function shownPath(file, cwd = process.cwd()) {
	const path = relative(cwd, file);
	return path === '' || path.startsWith('..') || isAbsolute(path) ? file : path;
}

/**
 * A share as a percentage.
 *
 * @param {number} share
 * @param {number} [decimals]
 */
export const percent = (share, decimals = 3) => `${(100 * share).toFixed(decimals)}%`;

/**
 * A whole number with its thousands separators, such as `1,234`.
 *
 * @param {number} n
 */
export const whole = (n) => n.toLocaleString('en-US');

/** The short names of the image types that the asset reports print. */
const IMAGE_TYPE_NAMES = new Map([
	['image/png', 'PNG'],
	['image/jpeg', 'JPEG'],
	['image/webp', 'WebP'],
	['image/avif', 'AVIF'],
	['image/ktx2', 'KTX2'],
]);

/**
 * An image type as an asset report prints it: its short name, or the type itself.
 *
 * @param {string} type
 */
export const imageTypeName = (type) => IMAGE_TYPE_NAMES.get(type) ?? (type || 'no type');

/** The lines of each logged entry that a summary shows. The JSON files keep all of them. */
const SHOWN_LINES = 3;

/**
 * Lines that list what a page logged, such as `2 errors:`, then each entry indented, cut to its
 * first lines.
 *
 * @param {readonly string[]} entries
 * @param {string} kind
 */
export function listed(entries, kind) {
	if (entries.length === 0) return [];
	return [
		`${counted(entries.length, kind)}:`,
		...entries.flatMap((entry) => {
			const lines = entry.split('\n');
			const shown = lines.slice(0, SHOWN_LINES);
			if (lines.length > SHOWN_LINES) shown.push('    ...');
			return shown.map((line) => `  ${line}`);
		}),
	];
}
