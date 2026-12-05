import { describe, expect, it } from 'bun:test';
import { extensionOf, RequestLog, summarizeRequests, waitForNetworkQuiet } from './requests.js';

/** The page's navigation, on the clock of 1970, in milliseconds. */
const ORIGIN = 1_700_000_000_000;
/** The monotonic clock's reading at the navigation, in seconds. */
const BASE = 5000;

/** A request's start, `ms` after the navigation, on both of the protocol's clocks. */
const sent = (requestId: string, url: string, ms: number, extra: object = {}) => ({
	requestId,
	request: { url, method: 'GET' },
	type: 'Fetch',
	wallTime: (ORIGIN + ms) / 1000,
	timestamp: BASE + ms / 1000,
	...extra,
});

/** An answer with its protocol and headers. */
const answer = (
	requestId: string,
	protocol: string,
	headers: Record<string, string> = {},
	status = 200,
) => ({ requestId, timestamp: 0, response: { status, protocol, headers } });

/** An event at `ms` after the navigation, on the monotonic clock. */
const at = (requestId: string, ms: number, extra: object = {}) => ({
	requestId,
	timestamp: BASE + ms / 1000,
	...extra,
});

describe('RequestLog', () => {
	it("records the page's and the workers' requests with their bytes, protocol, compression and times", () => {
		const log = new RequestLog('page');
		log.read(
			'Network.requestWillBeSent',
			sent('1', 'https://x.test/index.html', 0, { type: 'Document' }),
			'page',
		);
		log.read('Network.responseReceived', answer('1', 'h2', { 'Content-Encoding': 'br' }), 'page');
		log.read('Network.dataReceived', at('1', 20, { dataLength: 3000 }), 'page');
		log.read('Network.dataReceived', at('1', 30, { dataLength: 2000 }), 'page');
		log.read('Network.loadingFinished', at('1', 40, { encodedDataLength: 1300 }), 'page');
		log.read('Network.requestWillBeSent', sent('2', 'https://x.test/a/room.glb', 500), 'worker-1');
		log.read(
			'Network.responseReceived',
			answer('2', 'h2', { 'content-range': 'bytes 0-131071/400000' }, 206),
			'worker-1',
		);
		log.read('Network.dataReceived', at('2', 900, { dataLength: 131072 }), 'worker-1');
		expect(log.running).toBe(1);
		log.read(
			'Network.loadingFinished',
			at('2', 1000.25, { encodedDataLength: 131200 }),
			'worker-1',
		);
		expect(log.running).toBe(0);
		expect(log.records(ORIGIN)).toEqual([
			{
				url: 'https://x.test/index.html',
				method: 'GET',
				type: 'Document',
				thread: 'page',
				status: 200,
				protocol: 'h2',
				encoding: 'br',
				contentRange: null,
				cached: false,
				transferBytes: 1300,
				decodedBytes: 5000,
				startMs: 0,
				endMs: 40,
			},
			{
				url: 'https://x.test/a/room.glb',
				method: 'GET',
				type: 'Fetch',
				thread: 'worker',
				status: 206,
				protocol: 'h2',
				encoding: null,
				contentRange: 'bytes 0-131071/400000',
				cached: false,
				transferBytes: 131200,
				decodedBytes: 131072,
				startMs: 500,
				endMs: 1000.3,
			},
		]);
	});

	it('counts a request that two sessions report once, and leaves out addresses that are not HTTP', () => {
		const log = new RequestLog('page');
		log.read('Network.requestWillBeSent', sent('9', 'https://x.test/worker.js', 10), 'page');
		log.read('Network.requestWillBeSent', sent('9', 'https://x.test/worker.js', 10), 'worker-1');
		log.read('Network.dataReceived', at('9', 20, { dataLength: 100 }), 'page');
		log.read('Network.dataReceived', at('9', 20, { dataLength: 100 }), 'worker-1');
		log.read('Network.loadingFinished', at('9', 30, { encodedDataLength: 150 }), 'page');
		log.read('Network.requestWillBeSent', sent('10', 'data:text/plain,hi', 10), 'page');
		log.read('Network.requestWillBeSent', sent('11', 'blob:https://x.test/abc', 10), 'page');
		const records = log.records(ORIGIN);
		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ thread: 'page', decodedBytes: 100, transferBytes: 150 });
	});

	it("takes a worker script's answer from the worker's session, and adds its body to the headers' bytes", () => {
		const log = new RequestLog('page');
		log.read('Network.requestWillBeSent', sent('5', 'https://x.test/sketch-worker.js', 10), 'page');
		log.read(
			'Network.responseReceived',
			answer('5', 'http/1.1', { 'Content-Encoding': 'br', 'Content-Length': '80000' }),
			'worker-1',
		);
		log.read('Network.dataReceived', at('5', 30, { dataLength: 200_000 }), 'worker-1');
		// Another session's events of the request after its answer count nothing.
		log.read('Network.dataReceived', at('5', 30, { dataLength: 200_000 }), 'page');
		log.read('Network.loadingFinished', at('5', 40, { encodedDataLength: 111 }), 'worker-1');
		const [script] = log.records(ORIGIN);
		expect(script).toMatchObject({
			thread: 'page',
			status: 200,
			protocol: 'http/1.1',
			encoding: 'br',
			transferBytes: 80_111,
			decodedBytes: 200_000,
			endMs: 40,
		});
		expect(log.running).toBe(0);
	});

	it("keeps Chrome's count of bytes when it holds the body, and adds no body to a cached answer", () => {
		const log = new RequestLog('page');
		log.read('Network.requestWillBeSent', sent('6', 'https://x.test/core.wasm', 0), 'page');
		log.read('Network.responseReceived', answer('6', 'h2', { 'content-length': '5000' }), 'page');
		log.read('Network.loadingFinished', at('6', 9, { encodedDataLength: 5200 }), 'page');
		log.read('Network.requestWillBeSent', sent('7', 'https://x.test/logo.png', 0), 'page');
		log.read(
			'Network.responseReceived',
			{
				requestId: '7',
				timestamp: 0,
				response: {
					status: 200,
					protocol: 'h2',
					headers: { 'content-length': '900' },
					fromDiskCache: true,
				},
			},
			'page',
		);
		log.read('Network.loadingFinished', at('7', 2, { encodedDataLength: 0 }), 'page');
		expect(log.records(ORIGIN).map((record) => record.transferBytes)).toEqual([5200, 0]);
	});

	it('ends a redirected request at its redirect, and keeps a cached, a failed and a running one', () => {
		const log = new RequestLog('page');
		log.read('Network.requestWillBeSent', sent('1', 'https://x.test/old.js', 0), 'page');
		log.read(
			'Network.requestWillBeSent',
			sent('1', 'https://x.test/new.js', 50, {
				redirectResponse: { status: 301, protocol: 'h2', headers: {}, encodedDataLength: 90 },
			}),
			'page',
		);
		log.read('Network.loadingFinished', at('1', 80, { encodedDataLength: 400 }), 'page');
		log.read('Network.requestWillBeSent', sent('2', 'https://x.test/cached.js', 0), 'page');
		log.read('Network.requestServedFromCache', at('2', 1), 'page');
		log.read('Network.loadingFinished', at('2', 2, { encodedDataLength: 0 }), 'page');
		log.read('Network.requestWillBeSent', sent('3', 'https://x.test/gone.ktx2', 0), 'worker');
		log.read('Network.loadingFailed', at('3', 9, { errorText: 'net::ERR_FAILED' }), 'worker');
		log.read('Network.requestWillBeSent', sent('4', 'https://x.test/late.ktx2', 0), 'worker');
		const records = log.records(ORIGIN);
		expect(
			records.map(({ url, status, transferBytes, startMs, endMs }) => [
				url,
				status,
				transferBytes,
				startMs,
				endMs,
			]),
		).toEqual([
			['https://x.test/old.js', 301, 90, 0, 50],
			['https://x.test/new.js', null, 400, 50, 80],
			['https://x.test/cached.js', null, 0, 0, 2],
			['https://x.test/gone.ktx2', null, 0, 0, 9],
			['https://x.test/late.ktx2', null, 0, 0, null],
		]);
		expect(records[2]?.cached).toBe(true);
		expect(records[3]?.failed).toBe('net::ERR_FAILED');
		expect(log.running).toBe(1);
	});

	it('does not treat a request that answered but has not ended as awaiting an answer', () => {
		const log = new RequestLog('page');
		log.read('Network.requestWillBeSent', sent('9', 'https://x.test/events', 0), 'page');
		expect(log.running).toBe(1);
		expect(log.awaiting).toBe(1);
		expect(log.awaitingUrls).toEqual(['https://x.test/events']);
		// An event stream answers with its headers and then stays open.
		log.read('Network.responseReceived', answer('9', 'h2'), 'page');
		expect(log.running).toBe(1);
		expect(log.awaiting).toBe(0);
		expect(log.awaitingUrls).toEqual([]);
	});
});

describe('summarizeRequests', () => {
	const request = (url: string, transferBytes: number, endMs: number | null, more = {}) => ({
		url,
		method: 'GET',
		type: 'Fetch',
		thread: 'worker' as const,
		status: 200,
		protocol: 'h2',
		encoding: 'br',
		contentRange: null,
		cached: false,
		transferBytes,
		decodedBytes: transferBytes * 2,
		startMs: 0,
		endMs,
		...more,
	});

	it('sums every request, those that ended by the first frame, and each extension with its files', () => {
		const summary = summarizeRequests(
			[
				request('https://x.test/', 1000, 10, { encoding: null, protocol: 'http/1.1' }),
				request('https://x.test/a.ktx2', 500, 100),
				request('https://x.test/a.ktx2', 500, 300),
				request('https://x.test/B.KTX2?v=2', 200, 200),
				request('https://x.test/c.glb', 4000, null),
				request('https://x.test/d.js', 0, 50, { status: null }),
			],
			200,
		);
		expect(summary.all).toEqual({ requests: 6, transferBytes: 6200, decodedBytes: 12400 });
		expect(summary.beforeFirstFrame).toEqual({
			requests: 4,
			transferBytes: 1700,
			decodedBytes: 3400,
		});
		expect(summary.byExtension).toEqual({
			none: { requests: 1, transferBytes: 1000, decodedBytes: 2000, files: 1 },
			ktx2: { requests: 3, transferBytes: 1200, decodedBytes: 2400, files: 2 },
			glb: { requests: 1, transferBytes: 4000, decodedBytes: 8000, files: 1 },
			js: { requests: 1, transferBytes: 0, decodedBytes: 0, files: 1 },
		});
		expect(summary.protocols).toEqual({ 'http/1.1': 1, h2: 4 });
		expect(summary.encodings).toEqual({ none: 1, br: 4 });
		expect(summarizeRequests([], null).beforeFirstFrame).toBeNull();
	});

	it("names a file's extension in lower case, and none for a path without one", () => {
		expect(extensionOf('https://x.test/models/Room.GLB?x=1#y')).toBe('glb');
		expect(extensionOf('https://x.test/models/')).toBe('none');
		expect(extensionOf('https://x.test/.hidden')).toBe('none');
		expect(extensionOf('https://x.test/v1.2/data')).toBe('none');
	});
});

describe('waitForNetworkQuiet', () => {
	/**
	 * A network whose state changes at the script's times, in milliseconds from the wait's start:
	 * `count` requests seen, `awaiting` of them without an answer. The clock moves only when the
	 * wait sleeps.
	 */
	const scripted = (script: { at: number; count: number; awaiting: number }[]) => {
		let time = 0;
		let index = 0;
		let count = 0;
		let awaiting = 0;
		const advance = () => {
			while (index < script.length && (script[index]?.at ?? Infinity) <= time) {
				count = script[index]?.count ?? count;
				awaiting = script[index]?.awaiting ?? awaiting;
				index++;
			}
		};
		advance();
		return {
			log: {
				get count() {
					return count;
				},
				get awaiting() {
					return awaiting;
				},
			},
			now: () => time,
			sleep: async (step: number) => {
				time += step;
				advance();
			},
			time: () => time,
		};
	};
	const QUIET = { quietMs: 250, maxMs: 5000, pollMs: 100 };

	it('settles once nothing runs and no request has started for the quiet time', async () => {
		const network = scripted([
			{ at: 0, count: 1, awaiting: 1 },
			{ at: 400, count: 1, awaiting: 0 },
		]);
		const settled = await waitForNetworkQuiet(network.log, {
			...QUIET,
			now: network.now,
			sleep: network.sleep,
		});
		expect(settled).toBe(true);
		expect(network.time()).toBe(400);
	});

	it('follows a request that starts after the last mark to its answer', async () => {
		const network = scripted([
			{ at: 300, count: 1, awaiting: 1 },
			{ at: 900, count: 1, awaiting: 0 },
		]);
		const settled = await waitForNetworkQuiet(network.log, {
			...QUIET,
			now: network.now,
			sleep: network.sleep,
		});
		expect(settled).toBe(true);
		expect(network.time()).toBe(900);
	});

	it('restarts the quiet time when another request starts', async () => {
		const network = scripted([
			{ at: 0, count: 1, awaiting: 1 },
			{ at: 200, count: 1, awaiting: 0 },
			{ at: 300, count: 2, awaiting: 1 },
			{ at: 500, count: 2, awaiting: 0 },
		]);
		const settled = await waitForNetworkQuiet(network.log, {
			...QUIET,
			now: network.now,
			sleep: network.sleep,
		});
		expect(settled).toBe(true);
		expect(network.time()).toBe(600);
	});

	it('does not wait for a request that has answered and stays open', async () => {
		const network = scripted([{ at: 0, count: 1, awaiting: 0 }]);
		const settled = await waitForNetworkQuiet(network.log, {
			...QUIET,
			now: network.now,
			sleep: network.sleep,
		});
		expect(settled).toBe(true);
		expect(network.time()).toBe(300);
	});

	it('fails at its limit while a request waits for an answer', async () => {
		const network = scripted([{ at: 0, count: 1, awaiting: 1 }]);
		const settled = await waitForNetworkQuiet(network.log, {
			quietMs: 250,
			maxMs: 1000,
			pollMs: 100,
			now: network.now,
			sleep: network.sleep,
		});
		expect(settled).toBe(false);
		expect(network.time()).toBe(1000);
	});
});
