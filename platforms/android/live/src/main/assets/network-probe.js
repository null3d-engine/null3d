// Exercises the native network and range service against the local probe server. The host runner
// sets globalThis.__networkProbeConfig with the forwarded server origins, then waits for
// globalThis.__networkProbe to report completion.
(async () => {
	const config = globalThis.__networkProbeConfig || {};
	const base = config.primary || '';
	const secondary = config.secondary || '';
	const tls = config.tls || '';
	const results = {};
	const failures = [];
	const log = (level, message) => __null3dHost.log(level, 'NULL3D_NETWORK_PROBE ' + message);
	const assert = (condition, message) => {
		if (!condition) throw new Error(message);
	};
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const expectReject = async (label, call, pattern) => {
		let error = null;
		try {
			await call();
		} catch (caught) {
			error = caught;
		}
		assert(error !== null, label + ': the call did not reject');
		const text = String(error && error.message !== undefined ? error.message : error);
		if (pattern) assert(pattern.test(text), label + ': unexpected error: ' + text);
		return error;
	};
	const patternBytes = (start, length) => {
		const bytes = new Uint8Array(length);
		for (let index = 0; index < length; index++) {
			bytes[index] = ((start + index) * 7 + 13) & 255;
		}
		return bytes;
	};
	const bytesEqual = (first, second) => {
		if (first.length !== second.length) return false;
		for (let index = 0; index < first.length; index++) {
			if (first[index] !== second[index]) return false;
		}
		return true;
	};
	const check = async (name, run) => {
		try {
			await run();
			results[name] = true;
			log('info', 'check ' + name);
		} catch (error) {
			const message = error && error.message ? String(error.message) : '';
			const stack = error && error.stack ? String(error.stack) : String(error);
			const text = message && !stack.includes(message) ? message + '\n' + stack : stack;
			results[name] = false;
			failures.push(name + ': ' + text);
			log('error', 'check failed ' + name + ': ' + text);
		}
	};

	await check('get', async () => {
		const response = await fetch(base + '/data.bin', { headers: { 'x-probe': 'get' } });
		assert(response.status === 200, 'GET status was ' + response.status);
		assert(response.ok === true, 'GET was not ok');
		assert(response.redirected === false, 'GET marked redirected');
		assert(response.url === base + '/data.bin', 'GET url was ' + response.url);
		assert(
			response.headers.get('content-type') === 'application/octet-stream',
			'GET content-type was ' + response.headers.get('content-type'),
		);
		assert(
			response.headers.get('content-length') === '4096',
			'GET content-length was ' + response.headers.get('content-length'),
		);
		const body = new Uint8Array(await response.arrayBuffer());
		assert(body.length === 4096, 'GET body length was ' + body.length);
		assert(bytesEqual(body, patternBytes(0, 4096)), 'GET body bytes differ');
		const missing = await fetch(base + '/missing');
		assert(missing.status === 404, 'missing status was ' + missing.status);
		assert(missing.ok === false, 'missing response was ok');
		assert((await missing.text()) === 'missing', 'missing body differs');
	});

	await check('head', async () => {
		const response = await fetch(base + '/data.bin', { method: 'HEAD' });
		assert(response.status === 200, 'HEAD status was ' + response.status);
		assert(
			response.headers.get('content-length') === '4096',
			'HEAD content-length was ' + response.headers.get('content-length'),
		);
		const body = await response.arrayBuffer();
		assert(body.byteLength === 0, 'HEAD body length was ' + body.byteLength);
	});

	await check('range', async () => {
		const response = await fetch(base + '/range', { headers: { Range: 'bytes=100-199' } });
		assert(response.status === 206, 'range status was ' + response.status);
		assert(
			response.headers.get('content-range') === 'bytes 100-199/4096',
			'range content-range was ' + response.headers.get('content-range'),
		);
		assert(
			response.headers.get('accept-ranges') === 'bytes',
			'range accept-ranges was ' + response.headers.get('accept-ranges'),
		);
		const body = new Uint8Array(await response.arrayBuffer());
		assert(bytesEqual(body, patternBytes(100, 100)), 'range body bytes differ');
		const missing = await fetch(base + '/range', { headers: { Range: 'bytes=9000-9100' } });
		assert(missing.status === 416, 'range 416 status was ' + missing.status);
		assert(
			missing.headers.get('content-range') === 'bytes */4096',
			'range 416 content-range was ' + missing.headers.get('content-range'),
		);
		await missing.arrayBuffer();
	});

	await check('redirects', async () => {
		const headers = {
			Authorization: 'Bearer same',
			Cookie: 'sid=same',
			Range: 'bytes=0-1',
			'X-Probe': 'keep',
		};
		const same = await fetch(base + '/redirect-same', { headers });
		assert(same.status === 200, 'same redirect status was ' + same.status);
		assert(same.redirected === true, 'same redirect was not marked redirected');
		assert(same.url === base + '/echo?same=1', 'same final url was ' + same.url);
		const sameEcho = await same.json();
		assert(sameEcho.headers.authorization === 'Bearer same', 'same origin lost authorization');
		assert(sameEcho.headers.cookie === 'sid=same', 'same origin lost cookie');
		assert(sameEcho.headers.range === 'bytes=0-1', 'same origin lost range');
		assert(sameEcho.headers['x-probe'] === 'keep', 'same origin lost x-probe');

		const cross = await fetch(base + '/redirect-cross', {
			headers: {
				Authorization: 'Bearer cross',
				Cookie: 'sid=cross',
				Range: 'bytes=2-3',
				'X-Probe': 'keep',
			},
		});
		assert(cross.status === 200, 'cross redirect status was ' + cross.status);
		assert(cross.redirected === true, 'cross redirect was not marked redirected');
		assert(cross.url === secondary + '/echo?cross=1', 'cross final url was ' + cross.url);
		const crossEcho = await cross.json();
		assert(
			crossEcho.headers.authorization === undefined,
			'cross origin kept authorization: ' + crossEcho.headers.authorization,
		);
		assert(
			crossEcho.headers.cookie === undefined,
			'cross origin kept cookie: ' + crossEcho.headers.cookie,
		);
		assert(crossEcho.headers.range === 'bytes=2-3', 'cross origin lost range');
		assert(crossEcho.headers['x-probe'] === 'keep', 'cross origin lost x-probe');

		const range = await fetch(base + '/redirect-range', {
			headers: { Range: 'bytes=100-199' },
		});
		assert(range.status === 206, 'redirect range status was ' + range.status);
		assert(range.redirected === true, 'redirect range was not marked redirected');
		const rangeBody = new Uint8Array(await range.arrayBuffer());
		assert(bytesEqual(rangeBody, patternBytes(100, 100)), 'redirect range body differs');

		const chain = await fetch(base + '/redirect-chain?n=5');
		assert(chain.status === 200, 'chain status was ' + chain.status);
		assert(chain.redirected === true, 'chain was not marked redirected');
		assert(chain.url === base + '/redirect-chain?n=0', 'chain final url was ' + chain.url);
		assert((await chain.text()) === 'chain-done', 'chain body differs');

		await expectReject('chain 6', () => fetch(base + '/redirect-chain?n=6'), /redirect/i);
		await expectReject('loop', () => fetch(base + '/loop-a'), /loop/i);
		await expectReject('bad scheme', () => fetch(base + '/redirect-bad-scheme'), /scheme/i);
		await expectReject('no location', () => fetch(base + '/redirect-no-location'), /location/i);
	});

	await check('cancellation', async () => {
		const headerController = new AbortController();
		const headerStart = Date.now();
		setTimeout(() => headerController.abort('stop headers'), 50);
		await expectReject(
			'headers abort',
			() => fetch(base + '/slow-headers', { signal: headerController.signal }),
			/stop headers/,
		);
		assert(Date.now() - headerStart < 2000, 'header abort was slow');

		const bodyController = new AbortController();
		const bodyStart = Date.now();
		setTimeout(() => bodyController.abort('stop body'), 150);
		await expectReject(
			'body abort',
			() => fetch(base + '/slow-body', { signal: bodyController.signal }),
			/stop body/,
		);
		assert(Date.now() - bodyStart < 2000, 'body abort was slow');

		const earlyId = 900003;
		const earlyPromise = __null3dHost.network.networkFetch({
			id: earlyId,
			method: 'GET',
			url: base + '/slow-headers',
			headers: [],
		});
		__null3dHost.network.networkCancel(earlyId);
		const early = await earlyPromise;
		assert(early.cancelled === true, 'early hook cancellation result was not cancelled');

		const headersId = 900004;
		const headersPromise = __null3dHost.network.networkFetch({
			id: headersId,
			method: 'GET',
			url: base + '/slow-headers',
			headers: [],
		});
		await sleep(120);
		__null3dHost.network.networkCancel(headersId);
		const headersCancelled = await headersPromise;
		assert(
			headersCancelled.cancelled === true,
			'header hook cancellation result was not cancelled',
		);

		const hookId = 900001;
		const hookPromise = __null3dHost.network.networkFetch({
			id: hookId,
			method: 'GET',
			url: base + '/slow-body',
			headers: [],
		});
		await sleep(150);
		__null3dHost.network.networkCancel(hookId);
		const cancelled = await hookPromise;
		assert(cancelled.cancelled === true, 'hook cancellation result was not cancelled');
		__null3dHost.network.networkCancel(hookId);

		const doneId = 900002;
		const completed = await __null3dHost.network.networkFetch({
			id: doneId,
			method: 'GET',
			url: base + '/data.bin',
			headers: [],
		});
		assert(completed.status === 200, 'completed hook status was ' + completed.status);
		__null3dHost.network.networkCancel(doneId);
	});

	await check('limits', async () => {
		await expectReject('declared limit', () => fetch(base + '/oversize-header'), /exceeds/i);
		await expectReject('received limit', () => fetch(base + '/oversize-stream'), /exceeds/i);
	});

	await check('tls', async () => {
		await expectReject(
			'tls',
			() => fetch(tls + '/secure'),
			/(ssl|tls|cert|certificate|trust|handshake|pkix)/i,
		);
	});

	await check('cleartext', async () => {
		await expectReject(
			'cleartext',
			() => fetch('http://example.invalid/network-probe'),
			/cleartext/i,
		);
	});

	await check('validation', async () => {
		await expectReject('post', () => fetch(base + '/echo', { method: 'POST' }), /not supported/i);
		await expectReject(
			'body',
			() => fetch(base + '/echo', { method: 'GET', body: 'hello' }),
			/request body/i,
		);
		await expectReject('scheme', () => fetch('ftp://example.test/file'), /http and https/i);
		await expectReject('malformed', () => fetch('http://['), /invalid network URL/i);
	});

	await check('concurrency', async () => {
		const responses = await Promise.all([
			fetch(base + '/data.bin'),
			fetch(base + '/data.bin'),
			fetch(base + '/data.bin'),
			fetch(base + '/data.bin'),
		]);
		const bodies = await Promise.all(responses.map((response) => response.arrayBuffer()));
		for (let index = 0; index < responses.length; index++) {
			assert(responses[index].status === 200, 'concurrent status was ' + responses[index].status);
			assert(
				bytesEqual(new Uint8Array(bodies[index]), patternBytes(0, 4096)),
				'concurrent body differs at ' + index,
			);
		}
	});

	const ok = failures.length === 0;
	if (ok) {
		__null3dHost.log('info', 'NULL3D_NETWORK_PROBE_OK ' + JSON.stringify(results));
	} else {
		__null3dHost.log('error', 'NULL3D_NETWORK_PROBE_FAIL ' + JSON.stringify(failures));
	}
	globalThis.__networkProbe = { done: true, ok, results, failures };
})().catch((error) => {
	const text = error && error.stack ? String(error.stack) : String(error);
	globalThis.__networkProbe = { done: true, ok: false, results: {}, failures: [text] };
	__null3dHost.log('error', 'NULL3D_NETWORK_PROBE_FAIL ' + JSON.stringify([text]));
});
