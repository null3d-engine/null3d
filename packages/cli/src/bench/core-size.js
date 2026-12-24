// Compares the engine core's download from a deployed site with the size that Brotli's best level
// gives it. Many hosts compress on the fly at a quicker level, and some send WebAssembly as it is,
// which a page shows only as a slower start.
import { brotliCompressSync, constants } from 'node:zlib';

/** @import { RequestRecord } from './requests.js' */

/**
 * @typedef {object} CoreSize
 * @property {string} url
 * @property {string | null} encoding The compression that the host sent, or null for none.
 * @property {number} transferBytes What came over the network, headers included.
 * @property {number} bestBytes What Brotli's best level makes of the file.
 */

/** The share above Brotli's best that a host may send without a note. */
const ALLOWED_OVER = 0.05;

/**
 * The request that brought the engine core over the network, or undefined without one.
 *
 * @param {readonly RequestRecord[]} requests
 */
export function coreRequest(requests) {
	return requests
		.filter(({ url, cached }) => !cached && /\/null3d_bg[^/]*\.wasm(?:$|[?#])/.test(url))
		.sort((a, b) => b.transferBytes - a.transferBytes)[0];
}

/**
 * The core's size over the network and at Brotli's best level, or null where the start asked for no
 * core or the file does not download again.
 *
 * @param {readonly RequestRecord[]} requests
 * @returns {Promise<CoreSize | null>}
 */
export async function measureCore(requests) {
	const request = coreRequest(requests);
	if (!request) return null;
	const answer = await fetch(request.url).catch(() => null);
	if (!answer?.ok) return null;
	const best = brotliCompressSync(new Uint8Array(await answer.arrayBuffer()), {
		params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY },
	});
	const { url, encoding, transferBytes } = request;
	return { url, encoding, transferBytes, bestBytes: best.length };
}

/**
 * The summary's lines for the core's size.
 *
 * @param {CoreSize} size
 */
export function coreLines({ encoding, transferBytes, bestBytes }) {
	const kb = (/** @type {number} */ bytes) => `${(bytes / 1000).toFixed(0)} KB`;
	const sent = `The engine core came as ${kb(transferBytes)}${encoding ? ` with ${encoding}` : ' with no compression'}. Brotli at level 11 makes it ${kb(bestBytes)}`;
	const over = transferBytes / bestBytes - 1;
	return over <= ALLOWED_OVER
		? [`${sent}.`]
		: [
				`${sent}, so this host sends ${(over * 100).toFixed(0)}% more than it needs to. See getting-started/hosting, "Send the files with Brotli".`,
			];
}
