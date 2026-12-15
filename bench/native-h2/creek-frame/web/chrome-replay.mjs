// Opens an empty page in Chrome and replays a record there with replay.js.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { launch, readBytes } from './page.mjs';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Replays a trace and its blobs. Gives the picture, what each pass stored when `passes` is true,
 * the contents of each buffer in `buffers`, and the validation errors.
 */
export async function replayInChrome({ trace, blobs, places, passes = false, buffers = [] }) {
	const files = {
		'/': ['text/html', '<!doctype html><script src="replay.js"></script>'],
		'/replay.js': ['text/javascript', readFileSync(new URL('replay.js', import.meta.url))],
		'/trace': ['text/plain', trace],
		'/blobs': ['application/octet-stream', blobs],
	};
	const server = createServer((request, response) => {
		const [type, body] = files[request.url] ?? ['text/plain', ''];
		response.writeHead(200, { 'content-type': type }).end(body);
	});
	await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
	const { browser, page } = await launch(320, 180);
	try {
		await page.goto(`http://127.0.0.1:${server.address().port}/`);
		const about = await page.evaluate(
			async ([blobPlaces, options]) => {
				const [lines, bytes] = await Promise.all([
					fetch('/trace').then((answer) => answer.text()),
					fetch('/blobs').then((answer) => answer.arrayBuffer()),
				]);
				globalThis.result = await globalThis.replay(lines, bytes, blobPlaces, options);
				const describe = ({ bytes: texels, ...rest }) => ({ ...rest, size: texels.byteLength });
				const { picture, written, contents, errors } = globalThis.result;
				return {
					picture: describe(picture),
					written: written.map(describe),
					contents: contents.map((content) => content.byteLength),
					errors,
				};
			},
			[places, { passes, buffers }],
		);
		const [picture] = await readBytes(page, '[result.picture.bytes]', [about.picture.size]);
		const written = await readBytes(
			page,
			'result.written.map((target) => target.bytes)',
			about.written.map((target) => target.size),
		);
		const contents = await readBytes(page, 'result.contents', about.contents);
		return {
			picture: { ...about.picture, bytes: picture },
			written: about.written.map((target, i) => ({ ...target, bytes: written[i] })),
			contents,
			errors: about.errors,
		};
	} finally {
		await browser.close();
		server.close();
	}
}

/** Reads a record's files. */
export function loadRecord(folder) {
	return {
		trace: readFileSync(resolve(folder, 'trace.jsonl'), 'utf8'),
		blobs: readFileSync(resolve(folder, 'blobs.bin')),
		meta: JSON.parse(readFileSync(resolve(folder, 'meta.json'), 'utf8')),
	};
}
