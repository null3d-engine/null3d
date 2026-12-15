// Compares what each render pass left in its targets in two replays of one record, in the order
// of the passes, so the first row that differs names the pass where the two part.
//
//   node bench/native-h2/creek-frame/web/compare-passes.mjs <a.json> <b.json> [--all] [--save <folder>]
//
// Each .json names the targets, and the .bin of the same name holds their bytes. A row gives the
// share of texels that differ, then the mean and the largest difference of a channel. Color
// values are as the shader wrote them: an 8-bit channel counts from 0 to 1. Rows with no
// difference are left out unless --all is given. --save writes both sides of each differing
// target as pictures.

import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { option, savePng } from './page.mjs';

const half = (bits) => {
	const exponent = (bits >> 10) & 31;
	const fraction = bits & 1023;
	const size =
		exponent === 0
			? fraction * 2 ** -24
			: exponent === 31
				? fraction
					? Number.NaN
					: Number.POSITIVE_INFINITY
				: (1 + fraction / 1024) * 2 ** (exponent - 15);
	return bits & 0x8000 ? -size : size;
};
/** A float with a 5-bit exponent, no sign and `bits` bits of fraction. */
const small = (value, bits) => half((value << (10 - bits)) & 0x7fff);

/** Per format: the channels of a texel, and a reader that gives every channel of the target. */
const FORMATS = {
	rgba8unorm: [4, (b) => Float32Array.from(b, (value) => value / 255)],
	rgba16float: [4, (b) => Float32Array.from(new Uint16Array(b.buffer), half)],
	r32float: [1, (b) => new Float32Array(b.buffer)],
	depth32float: [1, (b) => new Float32Array(b.buffer)],
	depth16unorm: [1, (b) => Float32Array.from(new Uint16Array(b.buffer), (value) => value / 65535)],
	rg11b10ufloat: [
		3,
		(b) => {
			const texels = new Uint32Array(b.buffer);
			const out = new Float32Array(texels.length * 3);
			texels.forEach((texel, i) => {
				out[i * 3] = small(texel & 2047, 6);
				out[i * 3 + 1] = small((texel >>> 11) & 2047, 6);
				out[i * 3 + 2] = small(texel >>> 22, 5);
			});
			return out;
		},
	],
};
FORMATS['rgba8unorm-srgb'] = FORMATS.rgba8unorm;

function load(path) {
	const targets = JSON.parse(readFileSync(path, 'utf8'));
	const bytes = readFileSync(path.replace(/\.json$/, '.bin'));
	let at = 0;
	for (const target of targets) {
		target.bytes = Uint8Array.from(bytes.subarray(at, at + target.size));
		at += target.size;
	}
	return targets;
}

function save(path, target, channels, values) {
	const pixels = new Uint8Array(target.width * target.height * 4);
	let most = 0;
	if (channels === 1)
		for (const value of values) if (Number.isFinite(value)) most = Math.max(most, value);
	for (let i = 0; i < target.width * target.height; i++)
		for (let c = 0; c < 3; c++) {
			const value = values[i * channels + (channels === 1 ? 0 : c)];
			// Light values are unbounded, so they go through a simple curve.
			const shown = channels === 1 ? value / (most || 1) : value / (1 + value);
			pixels[i * 4 + c] = Math.max(0, Math.min(255, 255 * (Number.isFinite(shown) ? shown : 1)));
		}
	savePng(path, target.width, target.height, pixels);
}

const [pathA, pathB] = process.argv.slice(2, 4);
const a = load(pathA);
const b = load(pathB);
const folder = option('--save');
if (folder) mkdirSync(folder, { recursive: true });
if (a.length !== b.length)
	console.log(`the number of targets differs: ${a.length} and ${b.length}`);
let same = 0;
let passIndex = -1;
let lastPass;
for (let t = 0; t < Math.min(a.length, b.length); t++) {
	const [one, two] = [a[t], b[t]];
	if (one.pass !== lastPass) passIndex++;
	lastPass = one.pass;
	if (one.pass !== two.pass || one.format !== two.format || one.size !== two.size)
		throw new Error(`target ${t} is not the same one in both replays`);
	const equal = Buffer.compare(one.bytes, two.bytes) === 0;
	if (equal) same++;
	if (equal && !process.argv.includes('--all')) continue;
	const [channels, read] = FORMATS[one.format];
	const [x, y] = [read(one.bytes), read(two.bytes)];
	let total = 0;
	let most = 0;
	let size = 0;
	let differ = 0;
	let close = 0;
	for (let i = 0; i < x.length; i += channels) {
		let worst = 0;
		for (let c = i; c < i + channels; c++) {
			const apart = Object.is(x[c], y[c]) ? 0 : Math.abs(x[c] - y[c]);
			total += apart;
			size += Math.abs(x[c]);
			worst = Number.isNaN(apart) ? Number.POSITIVE_INFINITY : Math.max(worst, apart);
		}
		if (worst > 0) differ++;
		if (worst > 0.01) close++;
		most = Math.max(most, worst);
	}
	const texels = x.length / channels;
	console.log(
		`pass ${String(passIndex).padStart(3)} ${one.format.padEnd(15)} ${`${one.width}x${one.height}`.padEnd(10)} differ ${((100 * differ) / texels).toFixed(3).padStart(7)}%  over 0.01: ${((100 * close) / texels).toFixed(3).padStart(7)}%  mean ${(total / x.length).toExponential(2)} of ${(size / x.length).toExponential(2)}  max ${most.toExponential(2)}`,
	);
	if (folder) {
		const name = `${String(passIndex).padStart(3, '0')}-${t}`;
		save(resolve(folder, `${name}-a.png`), one, channels, x);
		save(resolve(folder, `${name}-b.png`), two, channels, y);
	}
}
console.log(`${same} of ${a.length} targets hold the same bytes`);
