// What the recorder's and the web replay's drivers share: the browser, the adapter that the page
// is shown, byte transfers out of the page and PNG files.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

export const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export function option(name, fallback) {
	const at = process.argv.indexOf(name);
	return at === -1 ? fallback : process.argv[at + 1];
}

/**
 * What the page sees of the adapter: the features that both phones offer, WebGPU's default limits
 * for storage, and the canvas format that Android prefers. A record made without it would ask for
 * the desktop's block compression and larger buffers, which a phone refuses.
 */
export const adapterProfile = {
	features: [
		'core-features-and-limits',
		'rg11b10ufloat-renderable',
		'texture-compression-etc2',
		'texture-compression-astc',
	],
	limits: { maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456 },
	canvasFormat: 'rgba8unorm',
};

/** Gives a page the adapter profile, before its own scripts run. */
export async function narrowAdapter(page) {
	await page.addInitScript(`globalThis.__adapterProfile = ${JSON.stringify(adapterProfile)};`);
	await page.addInitScript({ path: fileURLToPath(new URL('profile.js', import.meta.url)) });
}

/** The commit of the checkout and the hash of the engine core that its pages load. */
export function engineBuild() {
	const core = resolve(repo, 'packages/engine/dist/wasm/single/null3d_bg-webgpu.wasm');
	const git = ['rev-parse', 'HEAD'];
	return {
		commit: execFileSync('git', git, { cwd: repo, encoding: 'utf8' }).trim(),
		coreSha256: createHash('sha256').update(readFileSync(core)).digest('hex'),
	};
}

/**
 * Opens a page in headless Chrome with WebGPU on the computer's own GPU, or on SwiftShader, the
 * software GPU, when the command has --software.
 */
export async function launch(width, height, deviceScaleFactor = 1) {
	const require = createRequire(resolve(repo, 'tests/package.json'));
	const { chromium } = await import(pathToFileURL(require.resolve('@playwright/test')).href).then(
		(module) => module.default ?? module,
	);
	const system = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	const browser = await chromium.launch({
		executablePath: process.env.CHROME_PATH ?? (existsSync(system) ? system : undefined),
		headless: true,
		args: [
			'--enable-unsafe-webgpu',
			'--disable-background-timer-throttling',
			...(process.argv.includes('--software')
				? ['--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader']
				: []),
		],
	});
	const page = await browser.newPage({
		viewport: { width, height },
		deviceScaleFactor,
	});
	const logs = [];
	page.on('console', (message) => logs.push(message.text()));
	page.on('pageerror', (error) => logs.push(`page error: ${error}`));
	return { browser, page, logs };
}

/** Copies a list of byte arrays out of the page, in pieces that a message can hold. */
export async function readBytes(page, expression, lengths) {
	const PIECE = 12 << 20;
	const total = lengths.reduce((sum, length) => sum + length, 0);
	const all = Buffer.alloc(total);
	await page.evaluate(`globalThis.__joined = (async () => {
		const bytes = await new Blob(${expression}).arrayBuffer();
		globalThis.__joinedBytes = new Uint8Array(bytes);
	})()`);
	for (let at = 0; at < total; at += PIECE) {
		const piece = await page.evaluate(
			([from, to]) =>
				new Promise((done) => {
					const reader = new FileReader();
					reader.onload = () => done(reader.result.slice(reader.result.indexOf(',') + 1));
					reader.readAsDataURL(new Blob([globalThis.__joinedBytes.subarray(from, to)]));
				}),
			[at, Math.min(at + PIECE, total)],
		);
		all.set(Buffer.from(piece, 'base64'), at);
	}
	let at = 0;
	return lengths.map((length) => {
		at += length;
		return all.subarray(at - length, at);
	});
}

function crc32(bytes) {
	let crc = ~0;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
	}
	return ~crc >>> 0;
}

function chunk(type, body) {
	const data = Buffer.concat([Buffer.from(type, 'latin1'), body]);
	const out = Buffer.alloc(data.length + 8);
	out.writeUInt32BE(body.length, 0);
	data.copy(out, 4);
	out.writeUInt32BE(crc32(data), data.length + 4);
	return out;
}

/** Writes RGBA pixels as a PNG, without its alpha, as an opaque canvas shows them. */
export function savePng(path, width, height, rgba) {
	const rows = Buffer.alloc((width * 3 + 1) * height);
	for (let y = 0, to = 0, from = 0; y < height; y++) {
		rows[to++] = 0;
		for (let x = 0; x < width; x++, from += 4) {
			rows[to++] = rgba[from];
			rows[to++] = rgba[from + 1];
			rows[to++] = rgba[from + 2];
		}
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2, 0, 0, 0], 8);
	writeFileSync(
		path,
		Buffer.concat([
			Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
			chunk('IHDR', header),
			chunk('IDAT', deflateSync(rows, { level: 9 })),
			chunk('IEND', Buffer.alloc(0)),
		]),
	);
}

/** The PNG rule that predicts a byte from the ones on its left, above, and above on the left. */
function paeth(left, up, corner) {
	const toLeft = Math.abs(up - corner);
	const toUp = Math.abs(left - corner);
	const toCorner = Math.abs(left + up - 2 * corner);
	if (toLeft <= toUp && toLeft <= toCorner) return left;
	return toUp <= toCorner ? up : corner;
}

/** Reads the RGB pixels of a PNG with 8 bits a channel and no palette or interlacing. */
export function loadPng(path) {
	const file = readFileSync(path);
	const width = file.readUInt32BE(16);
	const height = file.readUInt32BE(20);
	const channels = { 2: 3, 6: 4 }[file[25]];
	if (file[24] !== 8 || !channels || file[28] !== 0)
		throw new Error(`${path}: not a plain RGB or RGBA picture`);
	const body = [];
	for (let at = 8; at < file.length; ) {
		const length = file.readUInt32BE(at);
		if (file.toString('latin1', at + 4, at + 8) === 'IDAT')
			body.push(file.subarray(at + 8, at + 8 + length));
		at += length + 12;
	}
	const rows = inflateSync(Buffer.concat(body));
	const row = width * channels;
	const pixels = Buffer.alloc(row * height);
	for (let y = 0, from = 0; y < height; y++) {
		const filter = rows[from++];
		for (let x = 0, to = y * row; x < row; x++, to++) {
			const left = x >= channels ? pixels[to - channels] : 0;
			const up = y ? pixels[to - row] : 0;
			const corner = y && x >= channels ? pixels[to - row - channels] : 0;
			const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter];
			pixels[to] = rows[from++] + guess;
		}
	}
	const rgb = channels === 3 ? pixels : pixels.filter((_, i) => i % 4 !== 3);
	return { width, height, rgb };
}
