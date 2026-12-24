// Exercises the native network service against the local probe server. The host runner sets
// globalThis.__networkProbeConfig with the forwarded server origins, then waits for
// globalThis.__networkProbe to report completion.
(async () => {
	const config = globalThis.__networkProbeConfig || {};
	const base = config.primary || '';
	const secondary = config.secondary || '';
	const tls = config.tls || '';
	const keepalive = config.keepalive || '';
	const baseHost = base.replace(/^http:\/\//, '');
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
	const bytesHex = (bytes) => {
		let text = '';
		for (let index = 0; index < bytes.length; index++) {
			const value = bytes[index] & 255;
			text += (value < 16 ? '0' : '') + value.toString(16);
		}
		return text;
	};
	const readCounters = async () => {
		const response = await fetch(base + '/counters');
		assert(response.status === 200, 'counters status was ' + response.status);
		return await response.json();
	};
	const waitForCounter = async (key, minimum, timeout) => {
		const deadline = Date.now() + (timeout || 2500);
		let state = null;
		for (;;) {
			state = await readCounters();
			const value = state.counters && state.counters[key] ? state.counters[key] : 0;
			if (value >= minimum) return state;
			if (Date.now() >= deadline) {
				throw new Error('counter ' + key + ' stayed ' + value + ' below ' + minimum);
			}
			await sleep(50);
		}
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

	await check('bodies', async () => {
		const post = await fetch(base + '/echo', {
			method: 'POST',
			body: 'hello text',
			headers: { 'x-keep': 'yes' },
		});
		assert(post.status === 200, 'POST status was ' + post.status);
		const info = await post.json();
		assert(info.method === 'POST', 'POST method was ' + info.method);
		assert(info.bodyText === 'hello text', 'POST body was ' + info.bodyText);
		assert(info.bodyLength === 10, 'POST body length was ' + info.bodyLength);
		assert(
			info.headers['content-type'] === 'text/plain;charset=UTF-8',
			'POST default type was ' + info.headers['content-type'],
		);
		assert(info.headers['content-length'] === '10', 'POST content-length differs');
		assert(info.headers['x-keep'] === 'yes', 'POST lost x-keep');

		const binary = patternBytes(5, 37);
		const binaryResponse = await fetch(base + '/echo-body', {
			method: 'POST',
			body: binary,
			headers: { 'Content-Type': 'application/octet-stream' },
		});
		assert(binaryResponse.status === 200, 'binary status was ' + binaryResponse.status);
		const echoed = new Uint8Array(await binaryResponse.arrayBuffer());
		assert(bytesEqual(echoed, binary), 'binary echo bytes differ');

		const backing = patternBytes(0, 24);
		const view = backing.subarray(5, 17);
		const viewInfo = await (await fetch(base + '/echo', { method: 'PUT', body: view })).json();
		assert(viewInfo.method === 'PUT', 'PUT method was ' + viewInfo.method);
		assert(viewInfo.bodyLength === 12, 'view body length was ' + viewInfo.bodyLength);
		assert(viewInfo.bodyHex === bytesHex(view), 'view body bytes differ');
		assert(
			viewInfo.headers['content-type'] === undefined,
			'bytes got content-type ' + viewInfo.headers['content-type'],
		);
		assert(viewInfo.headers['content-length'] === '12', 'view content-length differs');

		const patchInfo = await (
			await fetch(base + '/echo', {
				method: 'PATCH',
				body: '{"x":1}',
				headers: { 'Content-Type': 'application/json; charset=utf-8' },
			})
		).json();
		assert(patchInfo.method === 'PATCH', 'PATCH method was ' + patchInfo.method);
		assert(
			patchInfo.headers['content-type'] === 'application/json; charset=utf-8',
			'PATCH script content-type was ' + patchInfo.headers['content-type'],
		);

		const paramsInfo = await (
			await fetch(base + '/echo', {
				method: 'POST',
				body: new URLSearchParams({ a: '1', b: 'two' }),
			})
		).json();
		assert(paramsInfo.bodyText === 'a=1&b=two', 'params body was ' + paramsInfo.bodyText);
		assert(
			paramsInfo.headers['content-type'] === 'application/x-www-form-urlencoded;charset=UTF-8',
			'params content-type was ' + paramsInfo.headers['content-type'],
		);

		const blobInfo = await (
			await fetch(base + '/echo', {
				method: 'POST',
				body: new Blob(['blob-body'], { type: 'text/x-blob' }),
			})
		).json();
		assert(blobInfo.bodyText === 'blob-body', 'blob body was ' + blobInfo.bodyText);
		assert(
			blobInfo.headers['content-type'] === 'text/x-blob',
			'blob content-type was ' + blobInfo.headers['content-type'],
		);

		const optionsInfo = await (
			await fetch(base + '/echo', { method: 'OPTIONS', body: 'opts' })
		).json();
		assert(optionsInfo.method === 'OPTIONS', 'OPTIONS method was ' + optionsInfo.method);
		assert(optionsInfo.bodyText === 'opts', 'OPTIONS body was ' + optionsInfo.bodyText);
		assert(
			optionsInfo.headers['content-type'] === 'text/plain;charset=UTF-8',
			'OPTIONS default type was ' + optionsInfo.headers['content-type'],
		);

		const deleteAbsentInfo = await (await fetch(base + '/echo', { method: 'DELETE' })).json();
		assert(deleteAbsentInfo.bodyLength === 0, 'absent DELETE body length differs');
		assert(
			deleteAbsentInfo.headers['content-length'] === undefined,
			'absent DELETE had content-length ' + deleteAbsentInfo.headers['content-length'],
		);
		const deleteEmptyInfo = await (
			await fetch(base + '/echo', { method: 'DELETE', body: '' })
		).json();
		assert(deleteEmptyInfo.bodyLength === 0, 'empty DELETE body length differs');
		assert(deleteEmptyInfo.headers['content-length'] === '0', 'empty DELETE had no content-length');
		const deleteBytesInfo = await (
			await fetch(base + '/echo', { method: 'DELETE', body: new Uint8Array(0) })
		).json();
		assert(deleteBytesInfo.bodyLength === 0, 'empty bytes DELETE body length differs');
		assert(
			deleteBytesInfo.headers['content-length'] === '0',
			'empty bytes DELETE had no content-length',
		);
		const postAbsentInfo = await (await fetch(base + '/echo', { method: 'POST' })).json();
		assert(postAbsentInfo.bodyLength === 0, 'absent POST body length differs');
		assert(postAbsentInfo.headers['content-length'] === '0', 'absent POST had no content-length');
	});

	await check('methods', async () => {
		await expectReject(
			'GET body',
			() => fetch(base + '/echo', { method: 'GET', body: 'hello' }),
			/request body/i,
		);
		await expectReject(
			'HEAD body',
			() => fetch(base + '/echo', { method: 'HEAD', body: 'hello' }),
			/request body/i,
		);
		for (const method of ['TRACE', 'trace', 'CONNECT', 'Track']) {
			await expectReject(method, () => fetch(base + '/echo', { method }), /forbidden/i);
		}
		await expectReject(
			'invalid method',
			() => fetch(base + '/echo', { method: 'BAD METHOD' }),
			/valid HTTP method/i,
		);
		await expectReject(
			'object body',
			() => fetch(base + '/echo', { method: 'POST', body: { a: 1 } }),
			/not supported/i,
		);
		const boundary = 'x'.repeat(65536);
		const boundaryResponse = await fetch(base + '/echo-body', {
			method: 'POST',
			body: boundary,
			keepalive: true,
		});
		assert(
			(await boundaryResponse.arrayBuffer()).byteLength === 65536,
			'keepalive 65536-byte body was not sent whole',
		);
		await expectReject(
			'keepalive cap',
			() =>
				fetch(base + '/echo', {
					method: 'POST',
					body: 'x'.repeat(65537),
					keepalive: true,
				}),
			/65536|limit/i,
		);
		const huge = new ArrayBuffer(64 * 1024 * 1024 + 1);
		await expectReject(
			'request body cap',
			() => fetch(base + '/echo', { method: 'POST', body: huge }),
			/67108864|limit/i,
		);
	});

	await check('headersAndDefaults', async () => {
		const response = await fetch(base + '/echo', {
			method: 'POST',
			body: 'hi',
			headers: {
				Cookie: 'sid=abc',
				Host: 'evil.test',
				'Content-Length': '999',
				Connection: 'close',
				Origin: 'https://game.example',
				'Accept-Encoding': 'identity',
				Authorization: 'Bearer token',
				'X-Keep': 'yes',
			},
		});
		const info = await response.json();
		assert(info.headers.cookie === undefined, 'cookie was sent: ' + info.headers.cookie);
		assert(info.headers.host === baseHost, 'host was ' + info.headers.host);
		assert(
			info.headers['content-length'] === '2',
			'content-length was ' + info.headers['content-length'],
		);
		assert(info.headers.connection !== 'close', 'script connection header was sent');
		assert(info.headers.origin === 'https://game.example', 'origin was ' + info.headers.origin);
		assert(
			info.headers['accept-encoding'] === 'identity',
			'accept-encoding was ' + info.headers['accept-encoding'],
		);
		assert(
			info.headers.authorization === 'Bearer token',
			'authorization was ' + info.headers.authorization,
		);
		assert(info.headers['x-keep'] === 'yes', 'x-keep was lost');

		const defaults = await (await fetch(base + '/echo')).json();
		assert(
			typeof defaults.headers['accept-encoding'] === 'string' &&
				defaults.headers['accept-encoding'].indexOf('gzip') >= 0,
			'default accept-encoding was ' + defaults.headers['accept-encoding'],
		);
		assert(defaults.headers.host === baseHost, 'default host was ' + defaults.headers.host);
		assert(
			typeof defaults.headers['user-agent'] === 'string' &&
				defaults.headers['user-agent'].indexOf('okhttp') >= 0,
			'default user-agent was ' + defaults.headers['user-agent'],
		);
		assert(defaults.headers.origin === undefined, 'default origin was ' + defaults.headers.origin);
		assert(defaults.headers.cookie === undefined, 'default cookie was ' + defaults.headers.cookie);
		assert(
			defaults.headers['content-type'] === undefined,
			'GET default content-type was ' + defaults.headers['content-type'],
		);

		const gzipDefault = await fetch(base + '/gzip');
		assert((await gzipDefault.text()) === 'gzip-plain-body', 'default gzip body differs');
		assert(
			gzipDefault.headers.get('content-encoding') === null,
			'default gzip left content-encoding ' + gzipDefault.headers.get('content-encoding'),
		);
		const gzipScript = await fetch(base + '/gzip', {
			headers: { 'Accept-Encoding': 'gzip' },
		});
		const gzipBytes = new Uint8Array(await gzipScript.arrayBuffer());
		assert(
			gzipBytes.length > 2 && gzipBytes[0] === 0x1f && gzipBytes[1] === 0x8b,
			'script Accept-Encoding did not disable transparent gzip',
		);
		assert(
			gzipScript.headers.get('content-encoding') === 'gzip',
			'script gzip content-encoding was ' + gzipScript.headers.get('content-encoding'),
		);
	});

	await check('redirects', async () => {
		const same = await fetch(base + '/redirect-same', {
			headers: {
				Authorization: 'Bearer same',
				Cookie: 'sid=same',
				Range: 'bytes=0-1',
				'X-Probe': 'keep',
			},
		});
		assert(same.status === 200, 'same redirect status was ' + same.status);
		assert(same.redirected === true, 'same redirect was not marked redirected');
		assert(same.url === base + '/echo?same=1', 'same final url was ' + same.url);
		const sameEcho = await same.json();
		assert(sameEcho.headers.authorization === 'Bearer same', 'same origin lost authorization');
		assert(
			sameEcho.headers.cookie === undefined,
			'same origin sent cookie: ' + sameEcho.headers.cookie,
		);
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
		assert(crossEcho.headers.cookie === undefined, 'cross origin sent cookie');
		assert(crossEcho.headers.range === 'bytes=2-3', 'cross origin lost range');
		assert(crossEcho.headers['x-probe'] === 'keep', 'cross origin lost x-probe');

		if (config.skipHostRedirect !== true) {
			const hostRedirect = await fetch(base + '/redirect-host', {
				headers: { Authorization: 'Bearer host' },
			});
			assert(hostRedirect.status === 200, 'host redirect status was ' + hostRedirect.status);
			assert(hostRedirect.redirected === true, 'host redirect was not marked redirected');
			const hostEcho = await hostRedirect.json();
			assert(
				hostEcho.headers.authorization === undefined,
				'host change kept authorization: ' + hostEcho.headers.authorization,
			);
		}

		const range = await fetch(base + '/redirect-range', {
			headers: { Range: 'bytes=100-199' },
		});
		assert(range.status === 206, 'redirect range status was ' + range.status);
		assert(range.redirected === true, 'redirect range was not marked redirected');
		const rangeBody = new Uint8Array(await range.arrayBuffer());
		assert(bytesEqual(rangeBody, patternBytes(100, 100)), 'redirect range body differs');

		const chain = await fetch(base + '/redirect-chain?n=20');
		assert(chain.status === 200, 'chain status was ' + chain.status);
		assert(chain.redirected === true, 'chain was not marked redirected');
		assert(chain.url === base + '/redirect-chain?n=0', 'chain final url was ' + chain.url);
		assert((await chain.text()) === 'chain-done', 'chain body differs');
		await expectReject('chain 21', () => fetch(base + '/redirect-chain?n=21'), /redirect/i);
		await expectReject('loop', () => fetch(base + '/loop-a'), /redirect/i);
		await expectReject('bad scheme', () => fetch(base + '/redirect-bad-scheme'), /scheme/i);

		const noLocation = await fetch(base + '/redirect-no-location');
		assert(noLocation.status === 302, 'no-location status was ' + noLocation.status);
		assert(noLocation.redirected === false, 'no-location was marked redirected');
		assert(noLocation.url === base + '/redirect-no-location', 'no-location url differs');
		assert((await noLocation.text()) === 'ordinary', 'no-location body differs');

		const bodyHeaders = {
			'Content-Type': 'text/plain;charset=UTF-8',
			'Content-Language': 'en',
			'Content-Encoding': 'identity',
			'Content-Location': '/x',
			'X-Keep': 'yes',
			Authorization: 'Bearer token',
		};
		for (const code of [301, 302]) {
			const redirected = await fetch(
				base + '/redirect-status?code=' + code + '&to=/echo?tag=' + code,
				{
					method: 'POST',
					headers: bodyHeaders,
					body: 'hello-body',
				},
			);
			assert(redirected.status === 200, code + ' final status was ' + redirected.status);
			assert(redirected.redirected === true, code + ' was not marked redirected');
			const info = await redirected.json();
			assert(info.method === 'GET', code + ' POST became ' + info.method);
			assert(info.bodyLength === 0, code + ' POST kept its body');
			assert(info.headers['content-type'] === undefined, code + ' POST kept content-type');
			assert(info.headers['content-language'] === undefined, code + ' POST kept content-language');
			assert(info.headers['content-encoding'] === undefined, code + ' POST kept content-encoding');
			assert(info.headers['content-location'] === undefined, code + ' POST kept content-location');
			assert(info.headers['content-length'] === undefined, code + ' POST kept content-length');
			assert(info.headers['x-keep'] === 'yes', code + ' POST lost x-keep');
			assert(info.headers.authorization === 'Bearer token', code + ' POST lost authorization');
		}

		const putRedirect = await fetch(base + '/redirect-status?code=302&to=/echo?tag=put302', {
			method: 'PUT',
			headers: bodyHeaders,
			body: 'hello-body',
		});
		const putInfo = await putRedirect.json();
		assert(putInfo.method === 'PUT', 'PUT 302 method was ' + putInfo.method);
		assert(putInfo.bodyText === 'hello-body', 'PUT 302 body was ' + putInfo.bodyText);
		assert(
			putInfo.headers['content-type'] === 'text/plain;charset=UTF-8',
			'PUT 302 lost content-type',
		);
		assert(putInfo.headers['x-keep'] === 'yes', 'PUT 302 lost x-keep');

		for (const code of [307, 308]) {
			const keep = await fetch(base + '/redirect-status?code=' + code + '&to=/echo?tag=' + code, {
				method: 'POST',
				headers: bodyHeaders,
				body: 'hello-body',
			});
			const keepInfo = await keep.json();
			assert(keepInfo.method === 'POST', code + ' method was ' + keepInfo.method);
			assert(keepInfo.bodyText === 'hello-body', code + ' body was ' + keepInfo.bodyText);
			assert(
				keepInfo.headers['content-type'] === 'text/plain;charset=UTF-8',
				code + ' lost content-type',
			);
		}

		const self = await fetch(base + '/self', { method: 'POST', body: 'self-body' });
		assert(self.status === 200, 'self status was ' + self.status);
		assert(self.redirected === true, 'self was not marked redirected');
		assert(self.url === base + '/self', 'self url was ' + self.url);
		assert((await self.text()) === 'self-get', 'self body differs');

		const head = await fetch(base + '/redirect-status?code=303&to=/record-method?tag=head303', {
			method: 'HEAD',
		});
		assert(head.status === 200, 'HEAD 303 status was ' + head.status);
		assert(head.redirected === true, 'HEAD 303 was not marked redirected');
		const headState = await readCounters();
		assert(headState.methods.head303 === 'HEAD', 'HEAD 303 became ' + headState.methods.head303);

		const errorMode = await expectReject(
			'redirect error',
			() =>
				fetch(base + '/redirect-error-target', {
					method: 'POST',
					body: 'hello',
					redirect: 'error',
				}),
			/redirect/i,
		);
		assert(errorMode && errorMode.name === 'TypeError', 'redirect error was not TypeError');
		const errorState = await readCounters();
		assert(
			errorState.counters.redirectErrorCount === 1,
			'redirect error mode sent ' + errorState.counters.redirectErrorCount + ' requests',
		);
		const errorNoLocation = await fetch(base + '/redirect-no-location', { redirect: 'error' });
		assert(errorNoLocation.status === 302, 'error-mode no-location status differs');
		assert((await errorNoLocation.text()) === 'ordinary', 'error-mode no-location body differs');
	});

	await check('no-repeat', async () => {
		let before = await readCounters();
		const first = await fetch(base + '/no-repeat-408', { method: 'POST', body: 'payload' });
		assert(first.status === 408, '408 status was ' + first.status);
		assert((await first.text()) === 'timeout', '408 body differs');
		let after = await readCounters();
		assert(
			(after.counters.status408 || 0) - (before.counters.status408 || 0) === 1,
			'408 was sent ' +
				((after.counters.status408 || 0) - (before.counters.status408 || 0)) +
				' times',
		);

		before = after;
		const busy = await fetch(base + '/no-repeat-503', { method: 'POST', body: 'payload' });
		assert(busy.status === 503, '503 status was ' + busy.status);
		assert(busy.headers.get('retry-after') === null, '503 kept Retry-After');
		assert((await busy.text()) === 'busy', '503 body differs');
		after = await readCounters();
		assert(
			(after.counters.status503 || 0) - (before.counters.status503 || 0) === 1,
			'503 was sent ' +
				((after.counters.status503 || 0) - (before.counters.status503 || 0)) +
				' times',
		);

		for (const kind of ['after', 'before']) {
			before = await readCounters();
			const warm = await fetch(keepalive + '/warm');
			assert(warm.status === 200, 'warm status was ' + warm.status);
			await warm.arrayBuffer();
			await expectReject('broken keepalive ' + kind, () =>
				fetch(keepalive + '/broken-' + kind, { method: 'POST', body: 'payload-body' }),
			);
			await sleep(150);
			after = await readCounters();
			assert(
				after.keepalive.connections - before.keepalive.connections === 1,
				'broken keepalive ' +
					kind +
					' opened ' +
					(after.keepalive.connections - before.keepalive.connections) +
					' connections',
			);
			assert(
				after.keepalive.requests - before.keepalive.requests === 2,
				'broken keepalive ' +
					kind +
					' sent ' +
					(after.keepalive.requests - before.keepalive.requests) +
					' requests',
			);
			if (kind === 'after') {
				assert(
					after.keepalive.brokenAfter - before.keepalive.brokenAfter === 1,
					'broken-after was not seen',
				);
			} else {
				assert(
					after.keepalive.brokenBefore - before.keepalive.brokenBefore === 1,
					'broken-before was not seen',
				);
			}
		}
	});

	await check('cancellation', async () => {
		const beforeCancel = await readCounters();
		const slowBodyBase = beforeCancel.counters.slowBodyClosed || 0;
		const slowHeadersBase = beforeCancel.counters.slowHeadersClosed || 0;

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
		await waitForCounter('slowBodyClosed', slowBodyBase + 1);

		const redirectController = new AbortController();
		const redirectStart = Date.now();
		setTimeout(() => redirectController.abort('stop redirect'), 120);
		await expectReject(
			'redirect abort',
			() => fetch(base + '/redirect-slow', { signal: redirectController.signal }),
			/stop redirect/,
		);
		assert(Date.now() - redirectStart < 2000, 'redirect abort was slow');
		await waitForCounter('slowHeadersClosed', slowHeadersBase + 1);

		const uploadController = new AbortController();
		const uploadStart = Date.now();
		setTimeout(() => uploadController.abort('stop upload'), 400);
		const uploadBaseState = await readCounters();
		const uploadRequestsBase = uploadBaseState.counters.slowUploadRequests || 0;
		await expectReject(
			'upload abort',
			() =>
				fetch(base + '/slow-upload', {
					method: 'POST',
					body: patternBytes(0, 4 * 1024 * 1024),
					signal: uploadController.signal,
				}),
			/stop upload/,
		);
		assert(Date.now() - uploadStart < 3000, 'upload abort was slow');
		const uploadAfterState = await readCounters();
		assert(
			(uploadAfterState.counters.slowUploadRequests || 0) - uploadRequestsBase >= 1,
			'upload abort did not reach the server',
		);
		await Promise.race([
			Promise.all(
				[0, 1, 2, 3].map(async () => {
					const alive = await fetch(base + '/data.bin');
					assert(alive.status === 200, 'worker was not free after upload abort');
					await alive.arrayBuffer();
				}),
			),
			sleep(3000).then(() => {
				throw new Error('network workers did not free after upload abort');
			}),
		]);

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
		await expectReject('cleartext', () => fetch('http://192.0.2.1/network-probe'), /cleartext/i);
	});

	await check('dns', async () => {
		await expectReject(
			'dns',
			() => fetch('https://null3d-probe.invalid/network-probe'),
			/(unknownhost|unable to resolve|resolve|dns|host)/i,
		);
	});

	await check('validation', async () => {
		await expectReject(
			'get body',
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

	await check('delayedUpload', async () => {
		const upload = patternBytes(17, 256 * 1024);
		const response = await fetch(base + '/delayed-upload', {
			method: 'POST',
			body: upload,
			headers: { 'Content-Type': 'application/octet-stream' },
		});
		assert(response.status === 200, 'delayed upload status was ' + response.status);
		const echoed = new Uint8Array(await response.arrayBuffer());
		assert(bytesEqual(echoed, upload), 'delayed upload echo differs');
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
