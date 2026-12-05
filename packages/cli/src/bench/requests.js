// The requests of a page's start, as Chrome's debugging protocol reports them from the page and from
// each of its workers: each request's address, its HTTP protocol and compression, the bytes that
// came over the network and the bytes of its body, and when it started and ended. A page's own
// resource timing lists only the requests of its own thread, and the engine fetches most of a
// scene's files in its workers, so the log reads the protocol's events of every thread.

/**
 * One request of a start.
 *
 * @typedef {object} RequestRecord
 * @property {string} url
 * @property {string} method
 * @property {string} type What asked for it, as Chrome names it, such as `Script` or `Fetch`.
 * @property {'page' | 'worker'} thread The thread whose request it was.
 * @property {number | null} status The HTTP status, or null for a request that got no answer.
 * @property {string | null} protocol The HTTP protocol of the answer, such as `http/1.1` or `h2`.
 * @property {string | null} encoding The answer's `Content-Encoding`, such as `br`, or null for none.
 * @property {string | null} contentRange The answer's `Content-Range`, for a part of a file.
 * @property {boolean} cached True when the browser's cache answered it.
 * @property {number} transferBytes The bytes that came over the network for it, headers included.
 * @property {number} decodedBytes The bytes of its body after the browser undid any compression.
 * @property {number} startMs When it started, in milliseconds from the page's navigation.
 * @property {number | null} endMs When it ended, or null for one that was still running.
 * @property {string} [failed] Why it failed, for a request that failed.
 */

/**
 * Totals of some requests.
 *
 * @typedef {object} RequestTotals
 * @property {number} requests
 * @property {number} transferBytes
 * @property {number} decodedBytes
 */

/**
 * The requests of a start, summed.
 *
 * @typedef {object} RequestSummary
 * @property {RequestTotals} all Every request.
 * @property {RequestTotals | null} beforeFirstFrame The requests that ended before the first frame,
 *   or null without a first frame.
 * @property {Record<string, RequestTotals & { files: number }>} byExtension The requests of each
 *   file extension, such as `ktx2`, with the files they fetched, each once. A file without an
 *   extension counts under `none`.
 * @property {Record<string, number>} protocols How many answers came over each HTTP protocol.
 * @property {Record<string, number>} encodings How many answers came with each compression, and
 *   `none` without one.
 */

/**
 * A request as the log keeps it, on the protocol's clocks: `wallTime` in seconds since 1970, and
 * the other times in seconds on the browser's monotonic clock.
 *
 * @typedef {object} LoggedRequest
 * @property {string} session The debugging session that reported it.
 * @property {string | null} answeredIn The session that reported its answer, or null before one.
 * @property {number | null} bodyBytes The answer's `Content-Length`, or null without one.
 * @property {Omit<RequestRecord, 'startMs' | 'endMs'>} record
 * @property {number} wallTime
 * @property {number} started
 * @property {number | null} ended
 */

/**
 * The fields of the debugging protocol's network events that the log reads.
 *
 * @typedef {{ requestId: string, timestamp: number, wallTime?: number, type?: string, request?: { url: string, method: string }, redirectResponse?: ResponseFields, response?: ResponseFields, dataLength?: number, encodedDataLength?: number, errorText?: string, canceled?: boolean }} NetworkEvent
 * @typedef {{ status: number, protocol?: string, headers: Record<string, string>, fromDiskCache?: boolean, fromServiceWorker?: boolean, fromPrefetchCache?: boolean, encodedDataLength?: number }} ResponseFields
 */

/** The network events that the log reads. */
export const NETWORK_EVENTS = /** @type {const} */ ([
	'Network.requestWillBeSent',
	'Network.responseReceived',
	'Network.dataReceived',
	'Network.loadingFinished',
	'Network.loadingFailed',
	'Network.requestServedFromCache',
]);

/**
 * A header of an answer, whatever the case of its name.
 *
 * @param {Record<string, string>} headers
 * @param {string} name In lower case.
 */
function header(headers, name) {
	for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value;
	return null;
}

/** The log of a start's requests, fed with the network events of every thread. */
export class RequestLog {
	/** @type {LoggedRequest[]} */
	#requests = [];
	/** @type {Map<string, LoggedRequest>} The request that each request ID names now. */
	#current = new Map();
	/** @type {string} */
	#page;

	/** @param {string} page The debugging session of the page; the others are its workers'. */
	constructor(page) {
		this.#page = page;
	}

	/**
	 * Reads one network event of a session. A request that two sessions report belongs to the first,
	 * so its bytes count once. The answer to a worker's own script reaches the worker's session, not
	 * the session that asked for the worker, so a request's first answer may come from any session,
	 * and its later events count from that session alone.
	 *
	 * @param {(typeof NETWORK_EVENTS)[number]} method
	 * @param {NetworkEvent} event
	 * @param {string} session
	 */
	read(method, event, session) {
		const known = this.#current.get(event.requestId);
		if (method === 'Network.requestWillBeSent') {
			if (known && known.session !== session) return;
			const { request, wallTime, timestamp } = event;
			if (!request || wallTime === undefined || !/^https?:/.test(request.url)) return;
			// A redirect reuses its request's ID: the answer that redirected ends the request before.
			if (known && event.redirectResponse) {
				this.#answer(known, event.redirectResponse);
				known.record.transferBytes += event.redirectResponse.encodedDataLength ?? 0;
				known.ended = timestamp;
			}
			const logged = {
				session,
				answeredIn: null,
				bodyBytes: null,
				record: {
					url: request.url,
					method: request.method,
					type: event.type ?? 'Other',
					thread: /** @type {'page' | 'worker'} */ (session === this.#page ? 'page' : 'worker'),
					status: null,
					protocol: null,
					encoding: null,
					contentRange: null,
					cached: false,
					transferBytes: 0,
					decodedBytes: 0,
				},
				wallTime,
				started: timestamp,
				ended: null,
			};
			this.#requests.push(logged);
			this.#current.set(event.requestId, logged);
			return;
		}
		if (!known) return;
		if (method === 'Network.responseReceived') {
			if (known.answeredIn !== null || !event.response) return;
			known.answeredIn = session;
			this.#answer(known, event.response);
			return;
		}
		if (session !== (known.answeredIn ?? known.session)) return;
		if (method === 'Network.dataReceived') known.record.decodedBytes += event.dataLength ?? 0;
		else if (method === 'Network.requestServedFromCache') known.record.cached = true;
		else if (method === 'Network.loadingFinished') {
			// For a worker's own script, Chrome counts the answer's headers alone, so the body's length
			// from its headers is added to them. An answer from the cache came over no network.
			const counted = event.encodedDataLength ?? known.record.transferBytes;
			const body = known.record.cached ? 0 : (known.bodyBytes ?? 0);
			known.record.transferBytes = counted < body ? counted + body : counted;
			known.ended = event.timestamp;
		} else if (method === 'Network.loadingFailed') {
			known.record.failed = event.canceled ? 'canceled' : (event.errorText ?? 'failed');
			known.ended = event.timestamp;
		}
	}

	/**
	 * @param {LoggedRequest} logged
	 * @param {ResponseFields} response
	 */
	#answer(logged, response) {
		const { record } = logged;
		const length = Number(header(response.headers, 'content-length') ?? Number.NaN);
		logged.bodyBytes = Number.isInteger(length) && length >= 0 ? length : null;
		record.status = response.status;
		record.protocol = response.protocol ?? null;
		record.encoding = header(response.headers, 'content-encoding');
		record.contentRange = header(response.headers, 'content-range');
		record.cached ||= !!(
			response.fromDiskCache ||
			response.fromServiceWorker ||
			response.fromPrefetchCache
		);
	}

	/** How many requests have not ended yet. */
	get running() {
		return this.#requests.filter((logged) => logged.ended === null).length;
	}

	/**
	 * How many requests wait for an answer: no response and no failure yet, and still running. A
	 * request that has answered but stays open, such as an event stream or a long poll, has a
	 * protocol and does not wait, so it never holds a post-start settle.
	 */
	get awaiting() {
		return this.#waiting().length;
	}

	/** The addresses of the requests that wait for an answer, in the order they started. */
	get awaitingUrls() {
		return this.#waiting().map((logged) => logged.record.url);
	}

	#waiting() {
		return this.#requests.filter(
			(logged) =>
				logged.ended === null &&
				logged.record.protocol === null &&
				logged.record.failed === undefined,
		);
	}

	/** How many requests the log holds, ended or not. */
	get count() {
		return this.#requests.length;
	}

	/**
	 * Every request so far, in the order they started, with times in milliseconds from the page's
	 * navigation, given as the page's `performance.timeOrigin`.
	 *
	 * @param {number} timeOrigin Milliseconds since 1970.
	 * @returns {RequestRecord[]}
	 */
	records(timeOrigin) {
		const round = (/** @type {number} */ ms) => Math.round(ms * 10) / 10;
		return this.#requests.map(({ record, wallTime, started, ended }) => {
			const startMs = wallTime * 1000 - timeOrigin;
			return {
				...record,
				startMs: round(startMs),
				endMs: ended === null ? null : round(startMs + (ended - started) * 1000),
			};
		});
	}
}

/**
 * Waits until the page's network has settled: no request waits for an answer and no request has
 * started for `quietMs`. A request that starts restarts the quiet time, so a lazy request that
 * begins after the last mark is followed to its answer instead of being read mid-flight. A request
 * that has answered but stays open, such as an event stream, does not wait. Returns true when the
 * network settled within `maxMs`, and false when that limit passed with a request still waiting or
 * one just started. `now` and `sleep` are given for tests.
 *
 * @param {{ readonly count: number, readonly awaiting: number }} log
 * @param {{ quietMs: number, maxMs: number, pollMs?: number, now?: () => number, sleep?: (ms: number) => Promise<void> }} options
 * @returns {Promise<boolean>}
 */
export async function waitForNetworkQuiet(
	log,
	{
		quietMs,
		maxMs,
		pollMs = 100,
		now = Date.now,
		sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	},
) {
	const until = now() + maxMs;
	let counted = log.count;
	let quietSince = now();
	for (;;) {
		if (log.awaiting === 0 && now() - quietSince >= quietMs) return true;
		if (now() >= until) return false;
		await sleep(pollMs);
		if (log.count !== counted) {
			counted = log.count;
			quietSince = now();
		}
	}
}

/** The extension of an address's file, such as `ktx2`, or `none`. */
export function extensionOf(/** @type {string} */ url) {
	const name = new URL(url).pathname.split('/').pop() ?? '';
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : 'none';
}

/** @returns {RequestTotals} */
const noRequests = () => ({ requests: 0, transferBytes: 0, decodedBytes: 0 });

/**
 * @param {RequestTotals} totals
 * @param {RequestRecord} request
 */
function add(totals, request) {
	totals.requests++;
	totals.transferBytes += request.transferBytes;
	totals.decodedBytes += request.decodedBytes;
}

/**
 * The totals of a start's requests: all of them, those that ended before the first frame, those of
 * each file extension, and the protocols and compressions of their answers.
 *
 * @param {readonly RequestRecord[]} requests
 * @param {number | null} firstFrameMs The first frame's mark, or null without one.
 * @returns {RequestSummary}
 */
export function summarizeRequests(requests, firstFrameMs) {
	const all = noRequests();
	const before = noRequests();
	/** @type {Map<string, { totals: RequestTotals, files: Set<string> }>} */
	const groups = new Map();
	/** @type {Record<string, number>} */
	const protocols = {};
	/** @type {Record<string, number>} */
	const encodings = {};
	for (const request of requests) {
		add(all, request);
		if (firstFrameMs !== null && request.endMs !== null && request.endMs <= firstFrameMs)
			add(before, request);
		const extension = extensionOf(request.url);
		const group = groups.get(extension) ?? { totals: noRequests(), files: new Set() };
		groups.set(extension, group);
		add(group.totals, request);
		group.files.add(request.url.split('#')[0] ?? request.url);
		if (request.status === null) continue;
		const protocol = request.protocol ?? 'unknown';
		protocols[protocol] = (protocols[protocol] ?? 0) + 1;
		const encoding = request.encoding ?? 'none';
		encodings[encoding] = (encodings[encoding] ?? 0) + 1;
	}
	return {
		all,
		beforeFirstFrame: firstFrameMs === null ? null : before,
		byExtension: Object.fromEntries(
			[...groups].map(([extension, { totals, files }]) => [
				extension,
				{ ...totals, files: files.size },
			]),
		),
		protocols,
		encodings,
	};
}
