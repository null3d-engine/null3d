// Helper script for the shared host tests. It runs as a classic script in a worker JavaScriptCore
// context and answers the messages that tests/native/host.js sends.

// biome-ignore lint/suspicious/noRedundantUseStrict: the script runs as a classic script in JavaScriptCore
'use strict';

const host = globalThis.__null3dHost;
const workerName = globalThis.__null3dWorkerName;
let broadcastId = 0;
let logReplacement = null;
let logWrapped = false;
const startOptions =
	typeof globalThis.__null3dStartOptions === 'string' ? globalThis.__null3dStartOptions : null;

function fnv32(bytes) {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i++) {
		hash ^= bytes[i];
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return (hash >>> 0).toString(16).padStart(8, '0');
}

class Picture {
	closed = false;
	messageFields() {
		if (this.closed) throw new Error('closed ImageBitmap');
		return this;
	}
}
class Bytes {
	text() {
		return this.parts.join('');
	}
}
class MoveOnly {}
host.setMessageClasses([Picture, Bytes], MoveOnly);

if (workerName === 'fail') throw new Error('worker setup failed');

function handle(message) {
	if (message === null || typeof message !== 'object') {
		host.postToMain({ kind: 'echo', value: message });
		return;
	}
	switch (message.kind) {
		case 'echo':
			host.postToMain({ kind: 'echo', value: message.value });
			break;
		case 'blob-url': {
			const entry = host.blobUrlRead(message.url);
			host.postToMain({
				kind: 'blob-url',
				type: entry ? entry.type : null,
				bytes: entry ? new Uint8Array(entry.bytes).join(',') : null,
			});
			break;
		}
		case 'decoder-hooks': {
			let meshopt = null;
			let meshoptError = '';
			try {
				meshopt = host.meshoptDecode(
					message.source,
					message.count,
					message.stride,
					'ATTRIBUTES',
					'NONE',
				);
			} catch (error) {
				meshoptError = String(error?.message ?? error);
			}
			const ktx = new Uint8Array(
				host.ktx2Transcode(message.ktx, {
					format: 'cTFRGBA32',
					levels: 1,
					layers: 1,
					maxSize: 4096,
				}),
			);
			host.postToMain({
				kind: 'decoder-hooks',
				meshopt,
				meshoptLength: meshopt instanceof ArrayBuffer ? meshopt.byteLength : 0,
				meshoptError,
				ktxLength: ktx.length,
				ktxFirst: Array.from(ktx.slice(0, 16)),
				heapBytes: host.heapBytes(),
			});
			break;
		}
		case 'decoder-stress': {
			let meshoptFnv = '';
			let meshoptLength = 0;
			let ktxFnv = '';
			let ktxLength = 0;
			for (let round = 0; round < message.rounds; round++) {
				const meshopt = new Uint8Array(
					host.meshoptDecode(message.source, message.count, message.stride, 'ATTRIBUTES', 'NONE'),
				);
				meshoptFnv = fnv32(meshopt);
				meshoptLength = meshopt.length;
				const ktx = new Uint8Array(
					host.ktx2Transcode(message.ktx, {
						format: 'cTFRGBA32',
						levels: 1,
						layers: 1,
						maxSize: 4096,
					}),
				);
				ktxFnv = fnv32(ktx);
				ktxLength = ktx.length;
				if (host.heapBytes() !== 0) throw new Error('heapBytes is not zero');
			}
			host.postToMain({
				kind: 'decoder-stress',
				id: message.id,
				meshoptFnv,
				meshoptLength,
				ktxFnv,
				ktxLength,
			});
			break;
		}
		case 'transfer': {
			const bytes = new Uint8Array(message.value);
			host.postToMain(
				{
					kind: 'transfer-reply',
					buffer: message.value,
					view: message.view,
					before: Array.from(bytes.slice(0, 8)),
					sharedBefore: message.view.byteLength,
					isViewBuffer: message.view.buffer === message.value,
				},
				[message.value],
			);
			host.postToMain({
				kind: 'transfer-detached',
				bufferLength: message.value.byteLength,
				viewLength: message.view.byteLength,
			});
			break;
		}
		case 'undetached': {
			const buffer = new Uint8Array([7, 8, 9]).buffer;
			const view = new Uint8Array(buffer);
			host.postToMain({ kind: 'undetached', buffer, view, before: Array.from(view) }, [buffer]);
			host.postToMain({
				kind: 'undetached-detached',
				bufferLength: buffer.byteLength,
				viewLength: view.byteLength,
			});
			break;
		}
		case 'asset': {
			const bytes = host.readAsset('worker.js');
			let missing = '';
			try {
				host.readAsset('missing-worker-asset.js');
			} catch (error) {
				missing = String(error?.message ? error.message : error);
			}
			const range = Array.from(new Uint8Array(host.readAssetRange('worker.js', 0, 16)));
			host.postToMain({
				kind: 'asset',
				length: bytes.byteLength,
				missing,
				range,
			});
			break;
		}
		case 'text': {
			const encoded = host.utf8Encode('worker ✓');
			let fatalThrows = false;
			try {
				host.utf8Decode(new Uint8Array([0xff]).buffer, true);
			} catch (error) {
				fatalThrows = error instanceof TypeError;
			}
			host.postToMain({
				kind: 'text',
				encoded: Array.from(new Uint8Array(encoded)),
				decoded: host.utf8Decode(encoded),
				fatalThrows,
			});
			break;
		}
		case 'timer': {
			const order = [];
			host.queueMicrotask(() => order.push('micro'));
			Promise.resolve().then(() => order.push('promise'));
			host.setTimeout(() => {
				order.push('timeout');
				host.postToMain({ kind: 'timer', order });
			}, 0);
			break;
		}
		case 'interval': {
			let count = 0;
			const id = host.setInterval(() => {
				count += 1;
				host.postToMain({ kind: 'interval', count });
				if (count >= 3) host.clearInterval(id);
			}, 5);
			break;
		}
		case 'save': {
			const until = Date.now() + message.ms;
			while (Date.now() < until);
			host.postToMain({ kind: 'saved' });
			break;
		}
		case 'network-hold': {
			const request = {
				id: message.id,
				method: 'POST',
				url: 'https://example.test/worker-hold',
				headers: [],
			};
			if (message.body !== null && message.body !== undefined) {
				request.body = new Uint8Array(message.body).buffer;
			}
			if (message.keepalive === true) request.keepalive = true;
			host.network.networkFetch(request).then(
				async (response) => {
					if (message.save === true) {
						await host.saves.set(
							'net-worker-hold',
							'answer-' + message.id,
							'worker-' + response.status,
						);
					}
					host.postToMain({
						kind: 'network-done',
						id: message.id,
						status: response.status,
					});
				},
				(error) => {
					host.postToMain({
						kind: 'network-error',
						id: message.id,
						message: String((error && error.message) || error),
					});
				},
			);
			break;
		}
		case 'endless': {
			let count = 0;
			host.setInterval(() => {
				count += 1;
				host.postToMain({ kind: 'endless', count });
			}, 5);
			break;
		}
		case 'frame': {
			const id = host.requestFrame((time) => {
				host.postToMain({ kind: 'frame', time, type: typeof time });
			});
			host.postToMain({ kind: 'frame-requested', id });
			break;
		}
		case 'decode': {
			host.decodeImage(new Uint8Array([1, 2, 3, 4]).buffer, {}).then(
				(image) =>
					host.postToMain({
						kind: 'decode',
						width: image.width,
						height: image.height,
						format: image.format,
						pixels: Array.from(new Uint8Array(image.pixels)),
					}),
				(error) => host.postToMain({ kind: 'decode-error', message: String(error) }),
			);
			break;
		}
		case 'facts': {
			const facts = host.deviceFacts();
			host.postToMain({
				kind: 'facts',
				facts: {
					userAgent: facts.userAgent,
					hardwareConcurrency: facts.hardwareConcurrency,
					devicePixelRatio: facts.devicePixelRatio,
					screenWidth: facts.screenWidth,
					screenHeight: facts.screenHeight,
					locationHref: facts.locationHref,
					crossOriginIsolated: facts.crossOriginIsolated,
					pointerCoarse: facts.pointerCoarse,
					prefersReducedMotion: facts.prefersReducedMotion,
					colorScheme: facts.colorScheme,
				},
			});
			break;
		}
		case 'broadcast-open': {
			broadcastId = host.broadcastOpen(message.name, (data) => {
				host.postToMain({ kind: 'broadcast-delivery', value: data });
			});
			host.postToMain({ kind: 'broadcast-opened', id: broadcastId });
			break;
		}
		case 'broadcast-post':
			host.broadcastPost(broadcastId, message.value);
			break;
		case 'broadcast-close':
			host.broadcastClose(broadcastId);
			broadcastId = 0;
			host.postToMain({ kind: 'broadcast-closed' });
			break;
		case 'uncaught-mapped': {
			if (!logWrapped) {
				logWrapped = true;
				const originalLog = host.log;
				host.log = (level, text) => {
					let message = String(text);
					if (logReplacement !== null) {
						message = message.replace(logReplacement.raw, logReplacement.mapped);
					}
					originalLog.call(host, level, message);
				};
			}
			logReplacement = { raw: message.rawFrame, mapped: message.mappedFrame };
			host.setTimeout(() => {
				throw `${message.marker}\n${message.rawFrame}`;
			}, 0);
			break;
		}
		case 'throw':
			throw new Error('worker handler failed');
		default:
			host.postToMain({ kind: 'unknown', value: message.kind });
	}
}

function install() {
	host.setWorkerMessageHandler(handle);
	host.postToMain({
		kind: 'ready',
		name: workerName,
		startOptions,
		api: {
			now: typeof host.now,
			requestFrame: typeof host.requestFrame,
			cancelFrame: typeof host.cancelFrame,
			setTimeout: typeof host.setTimeout,
			clearTimeout: typeof host.clearTimeout,
			setInterval: typeof host.setInterval,
			clearInterval: typeof host.clearInterval,
			queueMicrotask: typeof host.queueMicrotask,
			log: typeof host.log,
			readAsset: typeof host.readAsset,
			readAssetRange: typeof host.readAssetRange,
			utf8Encode: typeof host.utf8Encode,
			utf8Decode: typeof host.utf8Decode,
			deviceFacts: typeof host.deviceFacts,
			decodeImage: typeof host.decodeImage,
			meshoptDecode: typeof host.meshoptDecode,
			meshoptSimplify: typeof host.meshoptSimplify,
			meshoptCacheOrder: typeof host.meshoptCacheOrder,
			meshoptBuildMeshlets: typeof host.meshoptBuildMeshlets,
			ktx2Transcode: typeof host.ktx2Transcode,
			heapBytes: typeof host.heapBytes,
			postToMain: typeof host.postToMain,
			setWorkerMessageHandler: typeof host.setWorkerMessageHandler,
			broadcastOpen: typeof host.broadcastOpen,
			broadcastPost: typeof host.broadcastPost,
			broadcastClose: typeof host.broadcastClose,
			startWorker: typeof host.startWorker,
			postToWorker: typeof host.postToWorker,
			terminateWorker: typeof host.terminateWorker,
		},
	});
}

if (workerName === 'delayed') {
	host.queueMicrotask(() => {
		host.setTimeout(install, 10);
	});
} else {
	install();
}
