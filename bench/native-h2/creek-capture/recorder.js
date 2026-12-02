// Runs in the page before the engine starts. It patches the methods of the real WebGPU objects in
// place, never replacing the objects themselves, because the browser brand-checks every object
// that reaches a WebGPU call. It keeps the calls of one steady frame so a benchmark can count a
// real scene's command mix; activity before that frame is counted separately. A page reads the
// result from `window.__h2GpuRecorder`.
(() => {
	const gpu = navigator.gpu;
	if (!gpu) {
		globalThis.__h2GpuRecorder = { ready: false, error: 'navigator.gpu is missing' };
		return;
	}

	const meta = new WeakMap();
	let nextId = 1;

	/** Remembers a GPU object by identity, so a call's arguments can name it. */
	function tag(object, kind, info) {
		if (object && (typeof object === 'object' || typeof object === 'function'))
			meta.set(object, { kind, id: nextId++, ...(info || {}) });
		return object;
	}

	/** The name and kind of a GPU object that a call named, or null for a plain number. */
	function nameOf(object) {
		const entry = object && typeof object === 'object' ? meta.get(object) : undefined;
		return entry ? { id: entry.id, kind: entry.kind, label: entry.label ?? null } : null;
	}

	/** A pipeline's labels and formats, which identify the pass that a draw belongs to. */
	function pipelineInfo(descriptor) {
		const targets = descriptor.fragment?.targets;
		return {
			label: descriptor.label ?? null,
			formats: targets ? targets.map((target) => (target ? (target.format ?? null) : null)) : [],
			depth: descriptor.depthStencil?.format ?? null,
			topology: descriptor.primitive?.topology ?? 'triangle-list',
			sampleCount: descriptor.multisample?.count ?? 1,
		};
	}

	const state = {
		ready: true,
		phase: 'idle',
		error: null,
		adapter: null,
		now: () => globalThis.performance?.now?.() ?? Date.now(),
		startedAt: 0,
		endedAt: 0,
		frameCalls: [],
		frame: null,
		/** What reached the GPU before the captured frame: setup and warm-up work. */
		before: {
			submits: 0,
			buffers: 0,
			textures: 0,
			samplers: 0,
			shaderModules: 0,
			bindGroups: 0,
			bindGroupLayouts: 0,
			pipelineLayouts: 0,
			renderPipelines: 0,
			computePipelines: 0,
			renderBundles: 0,
			querySets: 0,
			uploadCalls: 0,
			uploadBytes: 0,
		},
	};

	/** Counts one creation before the captured frame. */
	function countBefore(field) {
		if (state.phase !== 'recording' && state.phase !== 'done') state.before[field]++;
	}

	/** Keeps one call of the captured frame. */
	function note(call) {
		if (state.phase === 'recording') state.frameCalls.push(call);
	}

	/** Keeps one upload call in the captured frame, or counts it before the frame. */
	function noteUpload(call, bytes) {
		if (state.phase === 'recording') state.frameCalls.push(call);
		else if (state.phase !== 'done') {
			state.before.uploadCalls++;
			state.before.uploadBytes += bytes;
		}
	}

	/**
	 * Replaces one method on a real GPU object with `wrapped`, which receives a function that calls
	 * the original method on the same object. The object keeps its identity.
	 */
	function patch(object, name, wrapped) {
		const original = object[name];
		if (typeof original !== 'function') return false;
		const call = (...args) => original.apply(object, args);
		try {
			Object.defineProperty(object, name, {
				value: wrapped(call),
				configurable: true,
				writable: true,
			});
			return true;
		} catch (error) {
			state.error = `could not patch ${name}: ${String(error)}`;
			return false;
		}
	}

	/** A render pass encoder: every call is recorded, then carried out with its own arguments. */
	function patchRenderPass(real) {
		patch(real, 'setPipeline', (call) => (...args) => {
			note({ m: 'setPipeline', p: nameOf(args[0]) });
			return call(...args);
		});
		patch(real, 'setBindGroup', (call) => (...args) => {
			note({
				m: 'setBindGroup',
				index: args[0],
				group: nameOf(args[1]),
				dynamic: args[2]?.length ?? 0,
			});
			return call(...args);
		});
		patch(real, 'setVertexBuffer', (call) => (...args) => {
			note({
				m: 'setVertexBuffer',
				slot: args[0],
				buffer: nameOf(args[1]),
				offset: args[2] ?? 0,
				size: args[3] ?? null,
			});
			return call(...args);
		});
		patch(real, 'setIndexBuffer', (call) => (...args) => {
			note({
				m: 'setIndexBuffer',
				buffer: nameOf(args[0]),
				format: args[1],
				offset: args[2] ?? 0,
				size: args[3] ?? null,
			});
			return call(...args);
		});
		patch(real, 'draw', (call) => (...args) => {
			note({
				m: 'draw',
				count: args[0],
				ic: args[1] ?? 1,
				first: args[2] ?? 0,
				firstInstance: args[3] ?? 0,
			});
			return call(...args);
		});
		patch(real, 'drawIndexed', (call) => (...args) => {
			note({
				m: 'drawIndexed',
				count: args[0],
				ic: args[1] ?? 1,
				first: args[2] ?? 0,
				base: args[3] ?? 0,
				firstInstance: args[4] ?? 0,
			});
			return call(...args);
		});
		patch(real, 'drawIndirect', (call) => (...args) => {
			note({ m: 'drawIndirect', buffer: nameOf(args[0]), offset: args[1] ?? 0 });
			return call(...args);
		});
		patch(real, 'drawIndexedIndirect', (call) => (...args) => {
			note({ m: 'drawIndexedIndirect', buffer: nameOf(args[0]), offset: args[1] ?? 0 });
			return call(...args);
		});
		patch(real, 'executeBundles', (call) => (...args) => {
			note({ m: 'executeBundles', count: args[0]?.length ?? 0 });
			return call(...args);
		});
		patch(real, 'setViewport', (call) => (...args) => {
			note({ m: 'setViewport', x: args[0], y: args[1], width: args[2], height: args[3] });
			return call(...args);
		});
		patch(real, 'setScissorRect', (call) => (...args) => {
			note({ m: 'setScissorRect', x: args[0], y: args[1], width: args[2], height: args[3] });
			return call(...args);
		});
		patch(real, 'beginOcclusionQuery', (call) => (...args) => {
			note({ m: 'beginOcclusionQuery', index: args[0] });
			return call(...args);
		});
		patch(real, 'endOcclusionQuery', (call) => (...args) => {
			note({ m: 'endOcclusionQuery' });
			return call(...args);
		});
		patch(real, 'writeTimestamp', (call) => (...args) => {
			note({ m: 'writeTimestamp', queryIndex: args[0] });
			return call(...args);
		});
		patch(real, 'end', (call) => (...args) => {
			note({ m: 'endRenderPass' });
			return call(...args);
		});
		return real;
	}

	/** A compute pass encoder: dispatches are recorded, then carried out with its own arguments. */
	function patchComputePass(real) {
		patch(real, 'setPipeline', (call) => (...args) => {
			note({ m: 'setPipeline', p: nameOf(args[0]) });
			return call(...args);
		});
		patch(real, 'setBindGroup', (call) => (...args) => {
			note({
				m: 'setBindGroup',
				index: args[0],
				group: nameOf(args[1]),
				dynamic: args[2]?.length ?? 0,
			});
			return call(...args);
		});
		patch(real, 'dispatchWorkgroups', (call) => (...args) => {
			note({ m: 'dispatchWorkgroups', x: args[0], y: args[1], z: args[2] });
			return call(...args);
		});
		patch(real, 'dispatchWorkgroupsIndirect', (call) => (...args) => {
			note({
				m: 'dispatchWorkgroupsIndirect',
				buffer: nameOf(args[0]),
				offset: args[1],
			});
			return call(...args);
		});
		patch(real, 'writeTimestamp', (call) => (...args) => {
			note({ m: 'writeTimestamp', queryIndex: args[0] });
			return call(...args);
		});
		patch(real, 'end', (call) => (...args) => {
			note({ m: 'endComputePass' });
			return call(...args);
		});
		return real;
	}

	/** A bundle encoder: its draws are recorded in the frame that finishes the bundle. */
	function patchBundleEncoder(real) {
		patch(real, 'setPipeline', (call) => (...args) => {
			note({ m: 'setPipeline', p: nameOf(args[0]) });
			return call(...args);
		});
		patch(real, 'setBindGroup', (call) => (...args) => {
			note({
				m: 'setBindGroup',
				index: args[0],
				group: nameOf(args[1]),
				dynamic: args[2]?.length ?? 0,
			});
			return call(...args);
		});
		patch(real, 'setVertexBuffer', (call) => (...args) => {
			note({
				m: 'setVertexBuffer',
				slot: args[0],
				buffer: nameOf(args[1]),
				offset: args[2] ?? 0,
				size: args[3] ?? null,
			});
			return call(...args);
		});
		patch(real, 'setIndexBuffer', (call) => (...args) => {
			note({
				m: 'setIndexBuffer',
				buffer: nameOf(args[0]),
				format: args[1],
				offset: args[2] ?? 0,
				size: args[3] ?? null,
			});
			return call(...args);
		});
		patch(real, 'draw', (call) => (...args) => {
			note({
				m: 'draw',
				count: args[0],
				ic: args[1] ?? 1,
				first: args[2] ?? 0,
				firstInstance: args[3] ?? 0,
			});
			return call(...args);
		});
		patch(real, 'drawIndexed', (call) => (...args) => {
			note({
				m: 'drawIndexed',
				count: args[0],
				ic: args[1] ?? 1,
				first: args[2] ?? 0,
				base: args[3] ?? 0,
				firstInstance: args[4] ?? 0,
			});
			return call(...args);
		});
		patch(
			real,
			'finish',
			(call) =>
				(...args) =>
					tag(call(...args), 'renderBundle'),
		);
		return real;
	}

	/** A command encoder: passes and copies are recorded, then carried out with its own arguments. */
	function patchEncoder(real) {
		patch(real, 'beginRenderPass', (call) => (...args) => {
			const descriptor = args[0];
			const colors = descriptor.colorAttachments
				? descriptor.colorAttachments.filter(Boolean).length
				: 0;
			note({
				m: 'beginRenderPass',
				colors,
				depth: Boolean(descriptor.depthStencilAttachment),
				timestamp: Boolean(descriptor.timestampWrites),
			});
			return patchRenderPass(call(...args));
		});
		patch(real, 'beginComputePass', (call) => (...args) => {
			note({ m: 'beginComputePass', timestamp: Boolean(args[0]?.timestampWrites) });
			return patchComputePass(call(...args));
		});
		patch(real, 'finish', (call) => (...args) => {
			note({ m: 'finish' });
			return tag(call(...args), 'commandBuffer');
		});
		patch(real, 'copyBufferToBuffer', (call) => (...args) => {
			note({ m: 'copyBufferToBuffer', bytes: args[4] });
			return call(...args);
		});
		patch(real, 'copyTextureToBuffer', (call) => (...args) => {
			note({ m: 'copyTextureToBuffer' });
			return call(...args);
		});
		patch(real, 'copyBufferToTexture', (call) => (...args) => {
			note({ m: 'copyBufferToTexture' });
			return call(...args);
		});
		patch(real, 'copyTextureToTexture', (call) => (...args) => {
			note({ m: 'copyTextureToTexture' });
			return call(...args);
		});
		patch(real, 'clearBuffer', (call) => (...args) => {
			note({ m: 'clearBuffer', bytes: args[2] ?? null });
			return call(...args);
		});
		patch(real, 'resolveQuerySet', (call) => (...args) => {
			note({ m: 'resolveQuerySet' });
			return call(...args);
		});
		return real;
	}

	/** The queue: uploads are counted, and a submit marks the end of a frame. */
	function patchQueue(real) {
		patch(real, 'submit', (call) => (...args) => {
			const buffers = args[0]?.length ?? 0;
			if (state.phase === 'waiting') {
				state.phase = 'recording';
				state.startedAt = state.now();
				state.frameCalls = [];
				return call(...args);
			}
			if (state.phase === 'recording') {
				state.frameCalls.push({ m: 'submit', buffers });
				finishFrame();
				return call(...args);
			}
			state.before.submits++;
			return call(...args);
		});
		patch(real, 'writeBuffer', (call) => (...args) => {
			const data = args[2];
			const dataOffset = args[3];
			const size = args[4];
			const bytes = Math.max(0, size ?? (data?.byteLength ?? 0) - (dataOffset ?? 0));
			noteUpload({ m: 'writeBuffer', buffer: nameOf(args[0]), offset: args[1] ?? 0, bytes }, bytes);
			return call(...args);
		});
		patch(real, 'writeTexture', (call) => (...args) => {
			const layout = args[2];
			const size = args[3];
			const bytes =
				layout?.bytesPerRow && size?.height
					? layout.bytesPerRow * size.height * (size.depthOrArrayLayers ?? 1)
					: (args[1]?.byteLength ?? 0);
			noteUpload(
				{
					m: 'writeTexture',
					bytes,
					width: size?.width ?? null,
					height: size?.height ?? null,
					depth: size?.depthOrArrayLayers ?? 1,
				},
				bytes,
			);
			return call(...args);
		});
		patch(real, 'copyExternalImageToTexture', (call) => (...args) => {
			const size = args[2];
			const bytes = (size?.width ?? 0) * (size?.height ?? 0) * 4 * (size?.depthOrArrayLayers ?? 1);
			noteUpload(
				{
					m: 'copyExternalImageToTexture',
					bytes,
					width: size?.width ?? null,
					height: size?.height ?? null,
				},
				bytes,
			);
			return call(...args);
		});
		return real;
	}

	/** The device: creations are counted, and the encoder and queue calls are patched. */
	function patchDevice(real) {
		patch(
			real,
			'createCommandEncoder',
			(call) =>
				(...args) =>
					patchEncoder(call(...args)),
		);
		patch(
			real,
			'createRenderBundleEncoder',
			(call) =>
				(...args) =>
					patchBundleEncoder(call(...args)),
		);
		patch(real, 'createBuffer', (call) => (descriptor) => {
			countBefore('buffers');
			note({ m: 'createBuffer' });
			return tag(call(descriptor), 'buffer');
		});
		patch(real, 'createTexture', (call) => (descriptor) => {
			countBefore('textures');
			note({ m: 'createTexture' });
			return tag(call(descriptor), 'texture', { format: descriptor?.format ?? null });
		});
		patch(real, 'createSampler', (call) => (descriptor) => {
			countBefore('samplers');
			note({ m: 'createSampler' });
			return tag(call(descriptor), 'sampler');
		});
		patch(real, 'createShaderModule', (call) => (descriptor) => {
			countBefore('shaderModules');
			note({ m: 'createShaderModule' });
			return tag(call(descriptor), 'shaderModule', { label: descriptor?.label ?? null });
		});
		patch(real, 'createBindGroup', (call) => (descriptor) => {
			countBefore('bindGroups');
			note({ m: 'createBindGroup' });
			return tag(call(descriptor), 'bindGroup');
		});
		patch(real, 'createBindGroupLayout', (call) => (descriptor) => {
			countBefore('bindGroupLayouts');
			note({ m: 'createBindGroupLayout' });
			return tag(call(descriptor), 'bindGroupLayout');
		});
		patch(real, 'createPipelineLayout', (call) => (descriptor) => {
			countBefore('pipelineLayouts');
			note({ m: 'createPipelineLayout' });
			return tag(call(descriptor), 'pipelineLayout');
		});
		patch(real, 'createRenderPipeline', (call) => (descriptor) => {
			countBefore('renderPipelines');
			note({ m: 'createRenderPipeline' });
			return tag(call(descriptor), 'pipeline', pipelineInfo(descriptor));
		});
		patch(real, 'createComputePipeline', (call) => (descriptor) => {
			countBefore('computePipelines');
			note({ m: 'createComputePipeline' });
			return tag(call(descriptor), 'computePipeline', { label: descriptor?.label ?? null });
		});
		patch(real, 'createRenderPipelineAsync', (call) => async (descriptor) => {
			countBefore('renderPipelines');
			note({ m: 'createRenderPipeline' });
			return tag(await call(descriptor), 'pipeline', pipelineInfo(descriptor));
		});
		patch(real, 'createComputePipelineAsync', (call) => async (descriptor) => {
			countBefore('computePipelines');
			note({ m: 'createComputePipeline' });
			return tag(await call(descriptor), 'computePipeline', {
				label: descriptor?.label ?? null,
			});
		});
		patch(real, 'createQuerySet', (call) => (descriptor) => {
			countBefore('querySets');
			note({ m: 'createQuerySet' });
			return tag(call(descriptor), 'querySet');
		});
		patchQueue(real.queue);
		return real;
	}

	/** Ends the captured frame and builds its summary. */
	function finishFrame() {
		state.phase = 'done';
		state.endedAt = state.now();
		const calls = state.frameCalls;
		const byMethod = {};
		const passes = [];
		let current = null;
		let draws = 0;
		let instancedDraws = 0;
		let indirectDraws = 0;
		let instances = 0;
		let triangles = 0;
		let dispatches = 0;
		let uploadCalls = 0;
		let uploadBytes = 0;
		for (const call of calls) {
			byMethod[call.m] = (byMethod[call.m] || 0) + 1;
			switch (call.m) {
				case 'beginRenderPass':
					current = {
						index: passes.length,
						kind: 'render',
						colors: call.colors,
						depth: call.depth,
						timestamp: call.timestamp,
						draws: 0,
						instancedDraws: 0,
						indirectDraws: 0,
						instances: 0,
						triangles: 0,
						pipelines: [],
					};
					passes.push(current);
					break;
				case 'beginComputePass':
					current = {
						index: passes.length,
						kind: 'compute',
						timestamp: call.timestamp,
						dispatches: 0,
						pipelines: [],
					};
					passes.push(current);
					break;
				case 'endRenderPass':
				case 'endComputePass':
					current = null;
					break;
				case 'setPipeline':
					if (current && call.p) current.pipelines.push(call.p);
					break;
				case 'draw':
				case 'drawIndexed': {
					const copies = call.ic ?? 1;
					const tris = Math.floor(call.count / 3) * copies;
					draws++;
					instances += copies;
					triangles += tris;
					if (copies > 1) instancedDraws++;
					if (current) {
						current.draws++;
						current.instances += copies;
						current.triangles += tris;
						if (copies > 1) current.instancedDraws++;
					}
					break;
				}
				case 'drawIndirect':
				case 'drawIndexedIndirect':
					draws++;
					indirectDraws++;
					if (current) {
						current.draws++;
						current.indirectDraws++;
					}
					break;
				case 'dispatchWorkgroups':
				case 'dispatchWorkgroupsIndirect':
					dispatches++;
					if (current) current.dispatches++;
					break;
				case 'writeBuffer':
				case 'writeTexture':
				case 'copyExternalImageToTexture':
					uploadCalls++;
					uploadBytes += call.bytes ?? 0;
					break;
				default:
					break;
			}
		}
		// Each pass keeps one entry per pipeline it set, so a note does not repeat a label per draw.
		for (const pass of passes) {
			const seen = new Map();
			for (const pipeline of pass.pipelines) {
				const key = pipeline ? pipeline.id : 0;
				if (!seen.has(key)) seen.set(key, pipeline);
			}
			pass.pipelines = [...seen.values()];
		}
		state.frame = {
			durationMs: state.endedAt - state.startedAt,
			calls,
			summary: {
				calls: calls.length,
				byMethod,
				renderPasses: passes.filter((pass) => pass.kind === 'render').length,
				computePasses: passes.filter((pass) => pass.kind === 'compute').length,
				draws,
				instancedDraws,
				indirectDraws,
				instances,
				triangles,
				dispatches,
				uploadCalls,
				uploadBytes,
				passes,
			},
		};
		state.frameCalls = [];
	}

	const recorder = {
		ready: true,
		get phase() {
			return state.phase;
		},
		get error() {
			return state.error;
		},
		get adapter() {
			return state.adapter;
		},
		/** Starts recording at the next submit boundary, so one whole frame is kept. */
		arm() {
			if (state.phase !== 'idle') return false;
			state.phase = 'waiting';
			return true;
		},
		status() {
			return {
				ready: true,
				phase: state.phase,
				error: state.error,
				before: state.before,
				frameReady: state.frame !== null,
			};
		},
		take() {
			return { adapter: state.adapter, before: state.before, frame: state.frame };
		},
	};

	globalThis.__h2GpuRecorder = recorder;

	patch(gpu, 'requestAdapter', (call) => async (options) => {
		const adapter = await call(options);
		if (!adapter) return adapter;
		state.adapter = adapter.info
			? {
					vendor: adapter.info.vendor ?? null,
					architecture: adapter.info.architecture ?? null,
					device: adapter.info.device ?? null,
					description: adapter.info.description ?? null,
				}
			: null;
		patch(
			adapter,
			'requestDevice',
			(request) => async (descriptor) => patchDevice(await request(descriptor)),
		);
		return adapter;
	});
})();
