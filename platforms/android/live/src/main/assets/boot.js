// Starts the engine on the host page canvas once the sketch script has registered its module and
// installed the shared native page scope, waits for the first frame and then for the scene's model
// and plant loads to settle, and logs each stage.
(async () => {
	const hooks = globalThis.__null3dHost;
	const log = (level, message) => hooks.log(level, message);
	const startToken = globalThis.__null3dStartToken;
	const reportStart = (ok, error) => {
		if (typeof startToken !== 'number' || typeof hooks.reportStart !== 'function') return;
		try {
			hooks.reportStart(startToken, ok, error == null ? null : String(error));
		} catch (_) {}
	};
	let loadProbe = null;
	let readyAtMs = null;
	function withTimeout(promise, ms, message) {
		let timer;
		const timeout = new Promise((_, reject) => {
			timer = hooks.setTimeout(() => reject(new Error(message)), ms);
		});
		return Promise.race([promise, timeout]).finally(() => {
			if (timer !== undefined) hooks.clearTimeout(timer);
		});
	}
	try {
		log(
			'info',
			'NULL3D_CREEK_PAGE ' +
				JSON.stringify({
					window: typeof window,
					self: typeof self,
					document: typeof document,
					worker: typeof Worker,
					messageChannel: typeof MessageChannel,
					fetch: typeof fetch,
					url: typeof URL,
					createImageBitmap: typeof createImageBitmap,
				}),
		);
		// A typed array is named by its kind and length, as its elements would make a very long text.
		const shortenView = (_key, value) =>
			ArrayBuffer.isView(value)
				? `${Object.prototype.toString.call(value).slice(8, -1)}(${value.length ?? value.byteLength})`
				: value;
		const formatValue = (value) => {
			if (value && typeof value === 'object' && typeof value.message === 'string') {
				const code = value.code ? value.code + ': ' : '';
				return code + value.message + (value.stack ? '\n' + value.stack : '');
			}
			if (typeof value === 'string') return value;
			if (ArrayBuffer.isView(value)) return shortenView('', value);
			try {
				return JSON.stringify(value, shortenView);
			} catch {
				return Array.isArray(value) ? `Array(${value.length})` : String(value);
			}
		};
		console.error = (...args) =>
			log('error', 'NULL3D_CREEK_CONSOLE ' + args.map(formatValue).join(' '));
		if (!globalThis.Null3dSketch || typeof globalThis.Null3dSketch.createEngine !== 'function')
			throw new Error('sketch.js did not define Null3dSketch.createEngine');
		if (typeof document !== 'object' || typeof document.createElement !== 'function')
			throw new Error('the shared native page bootstrap did not install document');
		const canvas = document.createElement('canvas');
		const capture = globalThis.__null3dCapture;
		const hold =
			capture && typeof capture.hold === 'number' && Number.isFinite(capture.hold)
				? capture.hold
				: undefined;
		const before =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		let growing = null;
		const probeConfig = globalThis.__null3dLoadProbe;
		const steadyConfig = globalThis.__null3dSteadyProbe;
		if (probeConfig && probeConfig.enabled === true) {
			const start = hooks.now();
			const samples = [];
			let firstCallbackAtMs = null;
			let last = null;
			let frameId = 0;
			let active = true;
			const round = (value) => Math.round(value * 1000) / 1000;
			const tick = () => {
				if (!active) return;
				const now = hooks.now();
				if (firstCallbackAtMs === null) firstCallbackAtMs = now - start;
				else samples.push({ atMs: now - start, ms: now - last });
				last = now;
				frameId = hooks.requestFrame(tick);
			};
			frameId = hooks.requestFrame(tick);
			loadProbe = {
				mark: () => round(hooks.now() - start),
				stop(reason, extra) {
					if (!active) return;
					active = false;
					if (frameId) hooks.cancelFrame(frameId);
					const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
					const percentile = (fraction) => {
						if (sorted.length === 0) return null;
						const index = Math.min(
							sorted.length - 1,
							Math.max(0, Math.ceil(fraction * sorted.length) - 1),
						);
						return round(sorted[index]);
					};
					let longest = null;
					for (const sample of samples) {
						if (!longest || sample.ms > longest.ms) longest = sample;
					}
					const stallMs =
						typeof probeConfig.stallMs === 'number' && probeConfig.stallMs > 0
							? probeConfig.stallMs
							: 50;
					const stalls = samples
						.filter((sample) => sample.ms >= stallMs)
						.map((sample) => ({ atMs: round(sample.atMs), ms: round(sample.ms) }));
					const countOver = (threshold) =>
						samples.filter((sample) => sample.ms >= threshold).length;
					log(
						'info',
						'NULL3D_CREEK_LOAD_FRAMES ' +
							JSON.stringify({
								reason,
								inlineWorkers: probeConfig.inlineWorkers === true,
								frames: samples.length,
								startupToFirstCallbackMs:
									firstCallbackAtMs === null ? null : round(firstCallbackAtMs),
								durationMs: round(hooks.now() - start),
								sampledMs: last === null ? 0 : round(last - start - (firstCallbackAtMs ?? 0)),
								longestMs: longest ? round(longest.ms) : null,
								longestAtMs: longest ? round(longest.atMs) : null,
								meanMs: samples.length
									? round(samples.reduce((sum, sample) => sum + sample.ms, 0) / samples.length)
									: null,
								p50Ms: percentile(0.5),
								p95Ms: percentile(0.95),
								p99Ms: percentile(0.99),
								stallMs,
								stalls: stalls.length,
								over50Ms: countOver(50),
								over100Ms: countOver(100),
								over250Ms: countOver(250),
								stallSamples: stalls,
								...(extra || {}),
							}),
					);
				},
			};
		}
		const probePreset =
			steadyConfig &&
			(steadyConfig.preset === 'auto' ||
				steadyConfig.preset === 'medium' ||
				steadyConfig.preset === 'high' ||
				steadyConfig.preset === 'ultra')
				? steadyConfig.preset
				: 'low';
		const engine = await globalThis.Null3dSketch.createEngine({
			canvas,
			sketch: 'https://appassets.androidplatform.net/sketch.js',
			preset: probePreset,
			input: globalThis.__null3dCreekInput === true,
			...(hold !== undefined ? { hold, maxPixelRatio: 1 } : {}),
			onProgress: (stage, progress) => {
				log(
					'info',
					'NULL3D_CREEK_PROGRESS ' +
						stage +
						(progress === undefined ? '' : ' ' + JSON.stringify(progress)),
				);
			},
			onSketchMessage: (name, data) => {
				if (name === 'growing' && data && typeof data === 'object') growing = data;
				if (name === 'hud') {
					log('info', 'NULL3D_CREEK_MESSAGE hud visible=' + String(data && data.visible));
					return;
				}
				let text;
				try {
					text = JSON.stringify(data);
				} catch {
					text = String(data);
				}
				log('info', 'NULL3D_CREEK_MESSAGE ' + String(name) + ' ' + text);
			},
			onSketchError: (error) => {
				log('warn', 'NULL3D_CREEK_SKETCH_ERROR ' + formatValue(error));
			},
			onWorkerRetry: (role, script) => {
				log('warn', 'NULL3D_CREEK_WORKER_RETRY ' + String(role) + ' ' + String(script));
			},
		});
		log(
			'info',
			'NULL3D_CREEK_CREATED ' +
				JSON.stringify({
					mode: engine.mode,
					report: engine.report && {
						tier: engine.report.webgpu && engine.report.webgpu.available,
						webgl2: engine.report.webgl2 && engine.report.webgl2.available,
						screenMinEdge: engine.report.screenMinEdge,
						deviceMemoryGB: engine.report.deviceMemoryGB,
						coarsePointer: engine.report.coarsePointer,
					},
				}),
		);
		if (globalThis.__null3dCreekProbe && globalThis.__null3dCreekProbe.enabled === true) {
			const probeFrames = new Map();
			const cameraPose = () => {
				const probe = globalThis.__null3dCreekProbe;
				if (!probe || typeof probe.cameraPosition !== 'function') return null;
				const position = probe.cameraPosition();
				if (!Array.isArray(position) || position.length < 3) return null;
				return [Number(position[0]), Number(position[1]), Number(position[2])];
			};
			const poseDistance = (a, b) => {
				if (!a || !b) return null;
				return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
			};
			const sampleFrame = (frame, pose) => {
				const pixels = frame.pixels;
				const pixelCount = Math.floor(pixels.length / 4);
				const stride = Math.max(1, Math.floor(pixelCount / 4096));
				const luminance = new Float32Array(Math.ceil(pixelCount / stride));
				let count = 0;
				for (let p = 0; p < pixelCount; p += stride) {
					const i = p * 4;
					luminance[count++] = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
				}
				return {
					width: frame.width,
					height: frame.height,
					frame: frame.frame,
					count,
					luminance,
					pose,
				};
			};
			globalThis.__null3dCreekProbeKit = {
				waitFrames: (count) => {
					const wanted =
						typeof count === 'number' && Number.isFinite(count)
							? Math.max(1, Math.min(600, Math.floor(count)))
							: 1;
					return new Promise((resolve, reject) => {
						let seen = 0;
						let frameId = 0;
						let timer = 0;
						let done = false;
						const finish = (error) => {
							if (done) return;
							done = true;
							if (frameId) hooks.cancelFrame(frameId);
							if (timer) hooks.clearTimeout(timer);
							if (error) reject(error);
							else resolve(seen);
						};
						const tick = () => {
							frameId = 0;
							if (done) return;
							seen += 1;
							if (seen >= wanted) {
								finish();
								return;
							}
							try {
								frameId = hooks.requestFrame(tick);
							} catch (error) {
								finish(error);
							}
						};
						timer = hooks.setTimeout(() => {
							timer = 0;
							finish(new Error('no frame callback arrived for the probe wait'));
						}, 15000);
						try {
							frameId = hooks.requestFrame(tick);
						} catch (error) {
							finish(error);
						}
					});
				},
				frameDifference: async (delayMs) => {
					const waitMs =
						typeof delayMs === 'number' && delayMs >= 0 ? Math.min(delayMs, 5000) : 120;
					const first = await engine.captureFrame();
					const poseA = cameraPose();
					await new Promise((resolve) => hooks.setTimeout(resolve, waitMs));
					const second = await engine.captureFrame();
					const poseB = cameraPose();
					if (
						first.width !== second.width ||
						first.height !== second.height ||
						first.pixels.length !== second.pixels.length
					) {
						throw new Error('captureFrame changed size between frames');
					}
					const a = first.pixels;
					const b = second.pixels;
					const pixelCount = Math.floor(a.length / 4);
					const stride = Math.max(1, Math.floor(pixelCount / 4096));
					let total = 0;
					let max = 0;
					let count = 0;
					for (let p = 0; p < pixelCount; p += stride) {
						const i = p * 4;
						const la = a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114;
						const lb = b[i] * 0.299 + b[i + 1] * 0.587 + b[i + 2] * 0.114;
						const difference = Math.abs(la - lb);
						total += difference;
						if (difference > max) max = difference;
						count++;
					}
					return {
						mean: count > 0 ? total / count : 0,
						max,
						samples: count,
						frameA: first.frame,
						frameB: second.frame,
						width: first.width,
						height: first.height,
						poseA,
						poseB,
						poseDelta: poseDistance(poseA, poseB),
					};
				},
				saveFrame: async (name) => {
					const frame = await engine.captureFrame();
					const sample = sampleFrame(frame, cameraPose());
					probeFrames.set(String(name), sample);
					return {
						frame: sample.frame,
						width: sample.width,
						height: sample.height,
						samples: sample.count,
						pose: sample.pose,
						canvasWidth: canvas.width,
						canvasHeight: canvas.height,
						cssWidth: canvas.clientWidth,
						cssHeight: canvas.clientHeight,
						pixelRatio: globalThis.devicePixelRatio,
					};
				},
				compareFrames: (first, second) => {
					const a = probeFrames.get(String(first));
					const b = probeFrames.get(String(second));
					if (!a || !b) throw new Error('probe frame samples are missing');
					if (a.width !== b.width || a.height !== b.height || a.count !== b.count) {
						throw new Error('probe frame samples have different sizes');
					}
					let total = 0;
					let max = 0;
					for (let index = 0; index < a.count; index++) {
						const difference = Math.abs(a.luminance[index] - b.luminance[index]);
						total += difference;
						if (difference > max) max = difference;
					}
					return {
						mean: a.count > 0 ? total / a.count : 0,
						max,
						samples: a.count,
						frameA: a.frame,
						frameB: b.frame,
						width: a.width,
						height: a.height,
						poseA: a.pose,
						poseB: b.pose,
						poseDelta: poseDistance(a.pose, b.pose),
					};
				},
			};
		}
		let measureStartedAtMs = null;
		if (loadProbe && typeof engine.measure === 'function') {
			measureStartedAtMs = loadProbe.mark();
			const seconds =
				typeof probeConfig.measureSeconds === 'number' && probeConfig.measureSeconds > 0
					? probeConfig.measureSeconds
					: 100;
			const round = (value) => Math.round(value * 1000) / 1000;
			engine
				.measure(seconds, { slowMs: 50 })
				.then((result) => {
					const slow = Array.isArray(result.slow) ? result.slow : [];
					const simple = slow.map((frame) => {
						let busyMs = 0;
						const threads = (frame.threads || []).map((thread) => {
							busyMs = Math.max(busyMs, thread.busyMs || 0);
							return {
								name: thread.name,
								busyMs: round(thread.busyMs || 0),
								phases: (thread.phases || [])
									.filter((phase) => phase.ms >= 1)
									.map((phase) => ({ name: phase.name, ms: round(phase.ms) })),
							};
						});
						return {
							frame: frame.frame,
							atMs: round(frame.atMs),
							intervalMs: round(frame.intervalMs),
							gpuMs: frame.gpuMs === null ? null : round(frame.gpuMs),
							busyMs: round(busyMs),
							threads,
						};
					});
					const cutoff =
						readyAtMs === null || measureStartedAtMs === null
							? Number.POSITIVE_INFINITY
							: Math.max(0, readyAtMs - measureStartedAtMs);
					const loadSlow = simple.filter((frame) => frame.atMs <= cutoff + 500);
					const maxOf = (frames, key) =>
						frames.length ? Math.max(...frames.map((frame) => frame[key])) : null;
					const byInterval = loadSlow
						.slice()
						.sort((a, b) => b.intervalMs - a.intervalMs)
						.slice(0, 5);
					const byBusy = loadSlow
						.slice()
						.sort((a, b) => b.busyMs - a.busyMs)
						.slice(0, 5);
					log(
						'info',
						'NULL3D_CREEK_LOAD_MEASURE ' +
							JSON.stringify({
								inlineWorkers: probeConfig.inlineWorkers === true,
								seconds: round(result.seconds),
								frames: result.frames,
								cpuMs: result.cpuMs,
								intervalMs: result.intervalMs,
								gpuMs: result.gpuMs,
								slowFrames: simple.length,
								loadSlowFrames: loadSlow.length,
								loadIntervalMaxMs: maxOf(loadSlow, 'intervalMs'),
								loadBusyMaxMs: maxOf(loadSlow, 'busyMs'),
								loadBusyOver50Frames: loadSlow.filter((frame) => frame.busyMs >= 50).length,
								loadBusyOver100Frames: loadSlow.filter((frame) => frame.busyMs >= 100).length,
								loadBusyOver250Frames: loadSlow.filter((frame) => frame.busyMs >= 250).length,
								measureStartedAtMs,
								readyAtMs,
								loadCutoffMs: Number.isFinite(cutoff) ? round(cutoff) : null,
							}),
					);
					log(
						'info',
						'NULL3D_CREEK_LOAD_MEASURE_SLOW ' +
							JSON.stringify({
								inlineWorkers: probeConfig.inlineWorkers === true,
								byInterval,
								byBusy,
							}),
					);
				})
				.catch((error) => log('warn', 'NULL3D_CREEK_LOAD_MEASURE_FAIL ' + formatValue(error)));
		}
		await withTimeout(engine.firstFrame, 300000, 'the first frame did not finish within 300 s');
		const firstFrameAtMs = loadProbe ? loadProbe.mark() : null;
		log('info', 'NULL3D_CREEK_FIRST_FRAME');
		await new Promise((resolve) => hooks.setTimeout(resolve, 500));
		const after =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		const configuration =
			typeof canvas.getContext === 'function'
				? (() => {
						try {
							return canvas.getContext('webgpu').getConfiguration();
						} catch {
							return null;
						}
					})()
				: null;
		log(
			'info',
			'NULL3D_CREEK_INFO ' +
				JSON.stringify({
					before,
					after,
					canvas: {
						width: canvas.width,
						height: canvas.height,
						cssWidth: canvas.clientWidth,
						cssHeight: canvas.clientHeight,
					},
					configuration: configuration
						? { format: configuration.format, alphaMode: configuration.alphaMode }
						: null,
					mode: engine.mode,
					capabilities: engine.capabilities,
				}),
		);
		globalThis.__creekFirstFrame = true;
		reportStart(true, null);
		if (hold !== undefined) {
			const held = globalThis.__null3dHold;
			if (!held || held.ok !== true) {
				throw new Error('hold mode published no held frame: ' + formatValue(held));
			}
			if (held.time !== hold) {
				throw new Error(
					'the held frame time differs from the requested hold: ' +
						JSON.stringify({ requested: hold, held: held.time }),
				);
			}
			if (held.tier !== 'webgpu' && held.tier !== 'webgpu-compat') {
				throw new Error('the held frame did not draw on the WebGPU tier: ' + held.tier);
			}
			if (held.directDraws !== false) {
				throw new Error(
					'the held frame did not use the indirect draw path: directDraws=' +
						String(held.directDraws),
				);
			}
			const width = capture.width;
			const height = capture.height;
			const ratio = Number(globalThis.devicePixelRatio) || 1;
			if (
				held.width !== width ||
				held.height !== height ||
				canvas.width !== width ||
				canvas.height !== height ||
				ratio !== 1 ||
				canvas.clientWidth !== width ||
				canvas.clientHeight !== height
			) {
				throw new Error(
					'the held canvas does not match the capture size: ' +
						JSON.stringify({
							held: { width: held.width, height: held.height },
							canvas: { width: canvas.width, height: canvas.height },
							css: { width: canvas.clientWidth, height: canvas.clientHeight },
							ratio,
						}),
				);
			}
			const pixels = held.pixels;
			const expectedBytes = width * height * 4;
			if (!pixels || pixels.length !== expectedBytes) {
				throw new Error(
					'the held picture has the wrong byte length: ' +
						JSON.stringify({ expected: expectedBytes, length: pixels ? pixels.length : null }),
				);
			}
			let nonZero = 0;
			let distinct = 0;
			const seen = [-1, -1];
			for (let i = 0; i + 3 < pixels.length; i += 4) {
				const r = pixels[i];
				const g = pixels[i + 1];
				const b = pixels[i + 2];
				if (r !== 0 || g !== 0 || b !== 0) nonZero++;
				if (distinct < 2) {
					const color = (r << 16) | (g << 8) | b;
					if (distinct === 0) seen[0] = color;
					else if (color !== seen[0]) seen[1] = color;
					distinct = seen[1] === -1 ? 1 : 2;
				}
			}
			if (nonZero === 0) {
				throw new Error(
					'the held picture is blank: every pixel is black (' + width * height + ' pixels)',
				);
			}
			if (distinct < 2) {
				const color = seen[0];
				throw new Error(
					'the held picture is a solid colour: ' +
						JSON.stringify({
							color: [(color >> 16) & 255, (color >> 8) & 255, color & 255],
							nonZero,
							pixels: width * height,
						}),
				);
			}
			if (!hooks.gpu || typeof hooks.gpu.presentStats !== 'function') {
				throw new Error('the present statistics hook is missing');
			}
			const beforePresent = before || {
				frames: 0,
				surfacePresents: 0,
				surfacePresentFailures: 0,
			};
			const delta = (stats) => ({
				frames: stats.frames - beforePresent.frames,
				surfacePresents: stats.surfacePresents - beforePresent.surfacePresents,
				surfacePresentFailures: stats.surfacePresentFailures - beforePresent.surfacePresentFailures,
			});
			let present = hooks.gpu.presentStats();
			let presentDelta = delta(present);
			for (
				let attempt = 0;
				attempt < 100 &&
				presentDelta.surfacePresentFailures === 0 &&
				(presentDelta.frames < 1 || presentDelta.surfacePresents < 1);
				attempt++
			) {
				await new Promise((resolve) => hooks.setTimeout(resolve, 50));
				present = hooks.gpu.presentStats();
				presentDelta = delta(present);
			}
			if (
				presentDelta.frames < 1 ||
				presentDelta.surfacePresents < 1 ||
				presentDelta.surfacePresentFailures !== 0
			) {
				throw new Error(
					'the held frame did not present: ' +
						JSON.stringify({ before: beforePresent, present, delta: presentDelta }),
				);
			}
			log(
				'info',
				'NULL3D_CREEK_HOLD ' +
					JSON.stringify({
						hold,
						time: held.time,
						frame: held.frame,
						width: held.width,
						height: held.height,
						tier: held.tier,
						directDraws: held.directDraws,
						clusterPatches: held.clusterPatches,
						canvas: {
							width: canvas.width,
							height: canvas.height,
							cssWidth: canvas.clientWidth,
							cssHeight: canvas.clientHeight,
							ratio,
						},
						presentBefore: beforePresent,
						present,
						presentDelta,
						mode: engine.mode,
						capabilities: engine.capabilities,
					}),
			);
			if (capture.control === 'invalid-gpu-call') {
				globalThis.__creekControlReady = false;
				globalThis.__creekControlError = null;
				globalThis.__creekRunInvalidCallControl = async () => {
					try {
						const context = canvas.getContext('webgpu');
						const configuration =
							context && typeof context.getConfiguration === 'function'
								? context.getConfiguration()
								: null;
						const device = configuration ? configuration.device : null;
						if (
							!device ||
							typeof device.pushErrorScope !== 'function' ||
							typeof device.popErrorScope !== 'function'
						) {
							throw new Error(
								'the canvas WebGPU context has no device for the invalid-call control',
							);
						}
						let validationErrors = 0;
						device.pushErrorScope('validation');
						device.createTexture({
							label: 'null3d invalid-call control',
							size: [1, 1, 1],
							format: 'rgba8unorm',
							usage: GPUTextureUsage.TEXTURE_BINDING,
							mipLevelCount: 99,
						});
						const error = await device.popErrorScope();
						if (error) validationErrors++;
						const record = {
							control: capture.control,
							validationErrors,
							detected: validationErrors > 0,
							errorName: error && error.name ? String(error.name) : null,
							error: error && error.message ? String(error.message) : null,
						};
						log('info', 'NULL3D_CREEK_CONTROL ' + JSON.stringify(record));
						globalThis.__creekControl = record;
						if (validationErrors <= 0) {
							throw new Error('the invalid GPU call produced no validation error');
						}
						globalThis.__creekControlReady = true;
					} catch (error) {
						const message = formatValue(error);
						log('error', 'NULL3D_CREEK_CONTROL_FAIL ' + message);
						globalThis.__creekControlError = message;
					}
				};
			}
			if (loadProbe) {
				readyAtMs = loadProbe.mark();
				loadProbe.stop('hold', {
					firstFrameAtMs,
					readyAtMs,
					mode: engine.mode,
				});
			}
			globalThis.__creekReady = true;
			return;
		}

		log('info', 'NULL3D_CREEK_WAIT_SETTLED');
		await withTimeout(engine.settled, 600000, 'the scene did not settle within 600 s');
		if (!growing || growing.done !== growing.total) {
			throw new Error(
				'the garden and plants did not finish loading: ' +
					JSON.stringify(growing || { done: 0, total: 2 }),
			);
		}
		await new Promise((resolve) => hooks.setTimeout(resolve, 500));
		const settledStats =
			hooks.gpu && typeof hooks.gpu.presentStats === 'function' ? hooks.gpu.presentStats() : null;
		log(
			'info',
			'NULL3D_CREEK_SETTLED ' +
				JSON.stringify({
					present: settledStats,
					canvas: { width: canvas.width, height: canvas.height },
					growing,
					mode: engine.mode,
				}),
		);
		if (loadProbe) {
			readyAtMs = loadProbe.mark();
			loadProbe.stop('settled', {
				firstFrameAtMs,
				readyAtMs,
				mode: engine.mode,
			});
		}
		globalThis.__creekReady = true;
		if (steadyConfig && steadyConfig.enabled === true && typeof engine.measure === 'function') {
			const seconds =
				typeof steadyConfig.seconds === 'number' && steadyConfig.seconds > 0
					? steadyConfig.seconds
					: 10;
			const round = (value) => Math.round(value * 1000) / 1000;
			const summarize = (values) => {
				if (values.length === 0) return { count: 0 };
				const sorted = values.slice().sort((a, b) => a - b);
				const rank = (fraction) =>
					sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))];
				return {
					count: values.length,
					totalMs: round(values.reduce((sum, value) => sum + value, 0)),
					medianMs: round(rank(0.5)),
					p95Ms: round(rank(0.95)),
					maxMs: round(sorted[sorted.length - 1]),
				};
			};
			const waitForProbeFlag = (name) =>
				new Promise((resolve, reject) => {
					const deadline = hooks.now() + 30000;
					const check = () => {
						if (globalThis[name] === true) resolve();
						else if (hooks.now() >= deadline) {
							reject(new Error('the memory probe handshake timed out: ' + name));
						} else hooks.setTimeout(check, 5);
					};
					check();
				});
			globalThis.__creekSteadyStarted = false;
			globalThis.__creekSteadyStartCaptured = false;
			globalThis.__creekSteadyMeasured = false;
			globalThis.__creekSteadyEndCaptured = false;
			globalThis.__creekSteadyDone = false;
			globalThis.__creekSteadyError = null;
			const doc = typeof document === 'object' && document !== null ? document : null;
			let visibilityChanges = 0;
			let visibilityHiddenAtStart = false;
			const visibilityListener = () => {
				visibilityChanges++;
			};
			let inputProbe = null;
			let inputProbeError = null;
			let stopInputProbe = () => {};
			let jsProfile = null;
			let profileError = null;
			let restoreProfile = null;
			if (hooks.gpu && typeof hooks.gpu.setReplayProfile === 'function') {
				hooks.gpu.setReplayProfile(true);
			}
			try {
				const context =
					typeof canvas.getContext === 'function' ? canvas.getContext('webgpu') : null;
				const configuration =
					context && typeof context.getConfiguration === 'function'
						? context.getConfiguration()
						: null;
				const device = configuration && configuration.device ? configuration.device : null;
				const queue = device && device.queue ? device.queue : null;
				if (
					device &&
					queue &&
					typeof device.createCommandEncoder === 'function' &&
					typeof queue.submit === 'function' &&
					typeof queue.onSubmittedWorkDone === 'function'
				) {
					const samples = { recording: [], finish: [], submit: [], workDone: [] };
					const clock = () => hooks.now();
					const createEncoder = device.createCommandEncoder;
					const originalSubmit = queue.submit;
					const originalDone = queue.onSubmittedWorkDone;
					let profiling = true;
					restoreProfile = () => {
						profiling = false;
						device.createCommandEncoder = createEncoder;
						queue.submit = originalSubmit;
						queue.onSubmittedWorkDone = originalDone;
					};
					device.createCommandEncoder = (...args) => {
						const encoder = createEncoder.apply(device, args);
						try {
							if (encoder && typeof encoder.finish === 'function') {
								const started = clock();
								const finish = encoder.finish;
								encoder.finish = (...finishArgs) => {
									const finishStart = clock();
									const result = finish.apply(encoder, finishArgs);
									const finishEnd = clock();
									if (profiling) {
										samples.recording.push(finishStart - started);
										samples.finish.push(finishEnd - finishStart);
									}
									return result;
								};
							}
						} catch (error) {
							profileError = formatValue(error);
						}
						return encoder;
					};
					queue.submit = (...args) => {
						const started = clock();
						const result = originalSubmit.apply(queue, args);
						if (profiling) samples.submit.push(clock() - started);
						return result;
					};
					queue.onSubmittedWorkDone = (...args) => {
						const started = clock();
						const promise = originalDone.apply(queue, args);
						if (!promise || typeof promise.then !== 'function') return promise;
						return promise.then(
							(value) => {
								if (profiling) samples.workDone.push(clock() - started);
								return value;
							},
							(error) => {
								if (profiling) samples.workDone.push(clock() - started);
								throw error;
							},
						);
					};
					jsProfile = samples;
				}
			} catch (error) {
				profileError = formatValue(error);
			}
			globalThis.__creekSteadyStarted = true;
			visibilityHiddenAtStart = doc ? doc.hidden === true : null;
			if (doc && typeof doc.addEventListener === 'function')
				doc.addEventListener('visibilitychange', visibilityListener);
			if (
				steadyConfig.inputProbe === true &&
				hooks.input &&
				typeof hooks.input.observeScene === 'function'
			) {
				try {
					const token = typeof hooks.sceneCanvasToken === 'function' ? hooks.sceneCanvasToken() : 1;
					const pending = [];
					const delays = [];
					let running = true;
					let tickFrame = 0;
					const flushPending = () => {
						const now = hooks.now();
						while (pending.length > 0) {
							const at = pending.shift();
							if (delays.length < 4096) delays.push(now - at);
						}
					};
					const unsubscribe = hooks.input.observeScene(token, () => {
						if (running && pending.length < 4096) pending.push(hooks.now());
					});
					const tick = () => {
						if (!running) return;
						flushPending();
						tickFrame = hooks.requestFrame(tick);
					};
					tickFrame = hooks.requestFrame(tick);
					inputProbe = { delays };
					stopInputProbe = () => {
						running = false;
						if (tickFrame) hooks.cancelFrame(tickFrame);
						tickFrame = 0;
						flushPending();
						if (typeof unsubscribe === 'function') unsubscribe();
					};
				} catch (error) {
					inputProbe = null;
					inputProbeError = formatValue(error);
				}
			}
			const cameraPosition = () => {
				const probe = globalThis.__null3dCreekProbe;
				if (!probe || typeof probe.cameraPosition !== 'function') return null;
				try {
					const pose = probe.cameraPosition();
					if (!Array.isArray(pose) || pose.length < 3) return null;
					const values = [Number(pose[0]), Number(pose[1]), Number(pose[2])];
					return values.every((value) => Number.isFinite(value)) ? values : null;
				} catch (error) {
					return null;
				}
			};
			const cameraDelta = (before, after) =>
				before && after
					? Math.max(
							Math.abs(before[0] - after[0]),
							Math.abs(before[1] - after[1]),
							Math.abs(before[2] - after[2]),
						)
					: null;
			try {
				await waitForProbeFlag('__creekSteadyStartCaptured');
				const cameraBefore = cameraPosition();
				// A long run at the engine's choice measures its start and its end, and only draws between
				// them, because the records of a measurement would count as growth in memory.
				const edgeSeconds = 60;
				const measuresEdges = steadyConfig.preset === 'auto' && seconds > 2 * edgeSeconds;
				if (measuresEdges) {
					const first = await engine.measure(edgeSeconds, { slowMs: 50 });
					log(
						'info',
						'NULL3D_CREEK_RUN_START ' +
							JSON.stringify({
								secondsExact: first.seconds,
								frames: first.frames,
								presentedFps: round(first.presentedFps),
								refreshHz: first.refreshHz,
								slowMs: 50,
								slowFrames: first.slow ? first.slow.length : null,
								preset: engine.mode.preset,
							}),
					);
					await new Promise((resolve) =>
						hooks.setTimeout(resolve, (seconds - 2 * edgeSeconds) * 1000),
					);
				}
				const result = await engine.measure(measuresEdges ? edgeSeconds : seconds, { slowMs: 50 });
				const cameraAfter = cameraPosition();
				stopInputProbe();
				stopInputProbe = () => {};
				globalThis.__creekSteadyMeasured = true;
				await waitForProbeFlag('__creekSteadyEndCaptured');
				const nativeProfile =
					hooks.gpu && typeof hooks.gpu.replayProfile === 'function'
						? hooks.gpu.replayProfile()
						: null;
				const rect =
					typeof canvas.getBoundingClientRect === 'function'
						? canvas.getBoundingClientRect()
						: null;
				let hostView = null;
				if (hooks.view && typeof hooks.view.info === 'function') {
					try {
						hostView = hooks.view.info();
					} catch (error) {
						hostView = null;
					}
				}
				const view = {
					canvasWidth: canvas.width,
					canvasHeight: canvas.height,
					cssWidth: canvas.clientWidth,
					cssHeight: canvas.clientHeight,
					rectWidth: rect ? round(rect.width) : null,
					rectHeight: rect ? round(rect.height) : null,
					pixelRatio: globalThis.devicePixelRatio,
					innerWidth: globalThis.innerWidth,
					innerHeight: globalThis.innerHeight,
					hidden: doc ? doc.hidden === true : null,
					hostVisible: hostView ? hostView.visible === true : null,
					hostFocused: hostView ? hostView.focused === true : null,
				};
				log(
					'info',
					'NULL3D_CREEK_STEADY ' +
						JSON.stringify({
							inlineWorkers: steadyConfig.inlineWorkers === true,
							inputProbe: steadyConfig.inputProbe === true,
							urlOptions:
								typeof globalThis.__null3dStartOptions === 'string'
									? globalThis.__null3dStartOptions
									: null,
							userAgent:
								typeof navigator === 'object' && navigator
									? String(navigator.userAgent ?? '')
									: null,
							seconds: round(result.seconds),
							secondsExact: result.seconds,
							frameTimeMs:
								result.frames > 0 ? round((result.seconds * 1000) / result.frames) : null,
							frames: result.frames,
							presentedFrames: result.intervalMs ? result.intervalMs.count : null,
							presentedFps: round(result.presentedFps),
							updatedFps: round(result.updatedFps),
							cpuMs: result.cpuMs,
							intervalMs: result.intervalMs,
							gpuMs: result.gpuMs,
							gpuLatencyMs: result.gpuLatencyMs,
							refreshHz: result.refreshHz,
							drawCalls: result.drawCalls,
							triangles: result.triangles,
							uploadBytes: result.uploadBytes,
							slowMs: 50,
							slowFrames: result.slow ? result.slow.length : null,
							gpuLosses: result.gpuLosses,
							updateErrors: result.updateErrors,
							perSecond: result.perSecond,
							phases: result.threads && result.threads.main ? result.threads.main.phases : null,
							view,
							visibility: {
								hiddenAtStart: visibilityHiddenAtStart,
								changes: visibilityChanges,
								hiddenAtEnd: doc ? doc.hidden === true : null,
							},
							inputProbeStats: inputProbe ? summarize(inputProbe.delays) : null,
							inputProbeError,
							mainThread: result.mainThread ?? null,
							mode: engine.mode,
							capabilities: engine.capabilities,
							camera: {
								before: cameraBefore,
								after: cameraAfter,
								delta: cameraDelta(cameraBefore, cameraAfter),
							},
						}),
				);
				log(
					'info',
					'NULL3D_CREEK_REPLAY_PROFILE ' +
						JSON.stringify({
							inlineWorkers: steadyConfig.inlineWorkers === true,
							jsWrapped: jsProfile !== null,
							error: profileError,
							recording: summarize(jsProfile ? jsProfile.recording : []),
							finish: summarize(jsProfile ? jsProfile.finish : []),
							submitCall: summarize(jsProfile ? jsProfile.submit : []),
							onSubmittedWorkDone: summarize(jsProfile ? jsProfile.workDone : []),
							native: nativeProfile,
						}),
				);
				globalThis.__creekSteadyDone = true;
			} catch (error) {
				const message = formatValue(error);
				globalThis.__creekSteadyError = message;
				log('warn', 'NULL3D_CREEK_STEADY_FAIL ' + message);
				globalThis.__creekSteadyDone = true;
			} finally {
				stopInputProbe();
				stopInputProbe = () => {};
				if (doc && typeof doc.removeEventListener === 'function')
					doc.removeEventListener('visibilitychange', visibilityListener);
				if (restoreProfile) {
					restoreProfile();
					restoreProfile = null;
				}
				if (jsProfile) {
					for (const values of Object.values(jsProfile)) values.length = 0;
				}
				jsProfile = null;
				if (hooks.gpu && typeof hooks.gpu.setReplayProfile === 'function') {
					hooks.gpu.setReplayProfile(false);
				}
			}
		}
	} catch (error) {
		const message = error && error.stack ? String(error) + '\n' + error.stack : String(error);
		if (loadProbe) loadProbe.stop('error', { error: message });
		reportStart(false, message);
		log('error', 'NULL3D_CREEK_BOOT_FAIL ' + message);
		globalThis.__creekError = message;
	}
})();
