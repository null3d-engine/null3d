// Runs in the page before any of its scripts. It records every WebGPU call that makes or changes
// GPU state, from the request for the device onward, with its whole descriptor and the bytes of
// each upload. A replay of the record draws the same frames in another WebGPU implementation.
//
// It patches the interfaces' prototypes and leaves every object as it is, because the browser
// refuses a wrapped object. Two things differ from an unrecorded page: textures and the canvas
// also allow copies out of them, so that the recorder can read the texels of a decoded image and
// the picture of the last frame. The record keeps the page's own usage flags.
//
// `globalThis.__recorderProfile` narrows what the page sees of the adapter, so that a record made
// on a desktop GPU asks only for what the phones that replay it offer.
(() => {
	const profile = globalThis.__recorderProfile ?? {};
	const ids = new WeakMap();
	let nextId = 1;
	/** The record: one array per call, its name first. */
	const ops = [];
	/** Upload bytes, which the calls name by index. */
	const blobs = [];
	/** Reads of image texels that the GPU has not answered yet. */
	const pending = [];
	const problems = [];
	const state = { submits: 0, presents: 0, lastPresentAt: 0 };

	const define = (object) => {
		const id = nextId++;
		ids.set(object, id);
		return id;
	};
	const idOf = (object) => {
		const id = ids.get(object);
		if (id === undefined) {
			problems.push(`an object the recorder never saw: ${Object.prototype.toString.call(object)}`);
			return 0;
		}
		return id;
	};

	/** Keeps a copy of some bytes and returns the blob's index. */
	const keep = (bytes) => blobs.push(bytes) - 1;

	/** The bytes that an upload call reads from `data`, with its offset and size in elements. */
	const bytesOf = (data, offset = 0, size = undefined) => {
		const view = ArrayBuffer.isView(data);
		const unit = view && data.BYTES_PER_ELEMENT ? data.BYTES_PER_ELEMENT : 1;
		const start = (view ? data.byteOffset : 0) + offset * unit;
		const length = size === undefined ? data.byteLength - offset * unit : size * unit;
		return new Uint8Array(view ? data.buffer : data, start, length).slice();
	};

	/** Copies a descriptor as plain data. A GPU object becomes a reference to its id. */
	const plain = (value) => {
		if (value === null || typeof value !== 'object') return value;
		if (ids.has(value)) return { $: ids.get(value) };
		if (value instanceof GPUDevice || value instanceof GPUTexture || value instanceof GPUBuffer)
			return { $: idOf(value) };
		if (typeof value[Symbol.iterator] === 'function') return Array.from(value, plain);
		const copy = {};
		for (const key in value) {
			const field = value[key];
			if (field !== undefined && typeof field !== 'function') copy[key] = plain(field);
		}
		return copy;
	};

	const original = new Map();
	/** Replaces a prototype's method; `make` gets the original and returns the new method. */
	const patch = (type, name, make) => {
		const method = type?.prototype?.[name];
		if (typeof method !== 'function') return;
		original.set(`${type.name}.${name}`, method);
		type.prototype[name] = make(method);
	};
	const call = (name, object, ...args) => original.get(name).apply(object, args);

	// --- The adapter, the device and the canvas ---

	if (profile.canvasFormat) GPU.prototype.getPreferredCanvasFormat = () => profile.canvasFormat;

	const features = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, 'features');
	if (profile.features)
		Object.defineProperty(GPUAdapter.prototype, 'features', {
			get() {
				const offered = features.get.call(this);
				return new Set(profile.features.filter((name) => offered.has(name)));
			},
		});
	const limits = Object.getOwnPropertyDescriptor(GPUAdapter.prototype, 'limits');
	if (profile.limits)
		Object.defineProperty(GPUAdapter.prototype, 'limits', {
			get() {
				const offered = limits.get.call(this);
				const capped = {};
				for (const name in offered)
					if (typeof offered[name] === 'number')
						capped[name] = Math.min(
							offered[name],
							profile.limits[name] ?? Number.POSITIVE_INFINITY,
						);
				return capped;
			},
		});

	patch(
		GPUAdapter,
		'requestDevice',
		(method) =>
			async function (descriptor) {
				const recorded = plain(descriptor ?? {});
				const device = await method.call(this, descriptor);
				const queue = device.queue;
				ops.push(['device', define(device), recorded, define(queue)]);
				queueDevice.set(queue, device);
				device.addEventListener('uncapturederror', (event) =>
					problems.push(`uncaptured error: ${event.error.message}`),
				);
				return device;
			},
	);
	const queueDevice = new WeakMap();

	/** The canvas's state: its texture now, and the copy of the last presented one. */
	const canvas = { device: null, texture: null, format: '', copy: null, width: 0, height: 0 };
	patch(
		GPUCanvasContext,
		'configure',
		(method) =>
			function (descriptor) {
				canvas.device = descriptor.device;
				canvas.format = descriptor.format;
				ops.push(['configure', plain(descriptor)]);
				const usage =
					(descriptor.usage ?? GPUTextureUsage.RENDER_ATTACHMENT) | GPUTextureUsage.COPY_SRC;
				return method.call(this, { ...descriptor, usage });
			},
	);
	patch(
		GPUCanvasContext,
		'getCurrentTexture',
		(method) =>
			function () {
				const texture = method.call(this);
				if (!ids.has(texture)) {
					const size = [texture.width, texture.height];
					ops.push(['canvasTexture', define(texture), texture.format, size]);
					canvas.texture = texture;
				}
				return texture;
			},
	);

	const ROW = 256;
	const paddedRow = (bytes) => Math.ceil(bytes / ROW) * ROW;

	/** Copies the canvas's texture into a buffer that `picture` reads later. */
	const copyCanvas = () => {
		const { texture, device } = canvas;
		const row = paddedRow(texture.width * 4);
		if (!canvas.copy || canvas.width !== texture.width || canvas.height !== texture.height) {
			canvas.copy?.destroy();
			canvas.width = texture.width;
			canvas.height = texture.height;
			canvas.copy = call('GPUDevice.createBuffer', device, {
				size: row * texture.height,
				usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
			});
		}
		const encoder = call('GPUDevice.createCommandEncoder', device);
		call(
			'GPUCommandEncoder.copyTextureToBuffer',
			encoder,
			{ texture },
			{ buffer: canvas.copy, bytesPerRow: row },
			[texture.width, texture.height],
		);
		call('GPUQueue.submit', device.queue, [call('GPUCommandEncoder.finish', encoder)]);
	};

	/** Reads a buffer's bytes back, through a buffer that can be mapped. */
	const readBuffer = async (device, buffer, size) => {
		const read = call('GPUDevice.createBuffer', device, {
			size,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
		});
		const encoder = call('GPUDevice.createCommandEncoder', device);
		call('GPUCommandEncoder.copyBufferToBuffer', encoder, buffer, 0, read, 0, size);
		call('GPUQueue.submit', device.queue, [call('GPUCommandEncoder.finish', encoder)]);
		await call('GPUBuffer.mapAsync', read, GPUMapMode.READ);
		const bytes = new Uint8Array(call('GPUBuffer.getMappedRange', read)).slice();
		read.destroy();
		return bytes;
	};

	// --- Making objects ---

	const creators = [
		'createTexture',
		'createSampler',
		'createShaderModule',
		'createBindGroupLayout',
		'createPipelineLayout',
		'createBindGroup',
		'createRenderPipeline',
		'createComputePipeline',
		'createQuerySet',
		'createCommandEncoder',
		'createRenderBundleEncoder',
	];
	for (const name of creators)
		patch(
			GPUDevice,
			name,
			(method) =>
				function (descriptor) {
					const recorded = plain(descriptor ?? {});
					let wanted = descriptor;
					if (
						name === 'createTexture' &&
						!(descriptor.usage & (GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0))
					)
						wanted = Object.assign(Object.create(descriptor), {
							usage: descriptor.usage | GPUTextureUsage.COPY_SRC,
						});
					const object = method.call(this, wanted);
					ops.push([name, define(object), recorded, idOf(this)]);
					return object;
				},
		);
	for (const name of ['createRenderPipelineAsync', 'createComputePipelineAsync'])
		patch(
			GPUDevice,
			name,
			(method) =>
				function (descriptor) {
					// The record makes the pipeline at the call, so it stands before anything uses it.
					const id = nextId++;
					ops.push([name.replace('Async', ''), id, plain(descriptor), idOf(this)]);
					return method.call(this, descriptor).then((pipeline) => {
						ids.set(pipeline, id);
						return pipeline;
					});
				},
		);
	for (const type of [GPURenderPipeline, GPUComputePipeline])
		patch(
			type,
			'getBindGroupLayout',
			(method) =>
				function (index) {
					const layout = method.call(this, index);
					ops.push(['getBindGroupLayout', define(layout), idOf(this), index]);
					return layout;
				},
		);
	patch(
		GPUTexture,
		'createView',
		(method) =>
			function (descriptor) {
				const view = method.call(this, descriptor);
				ops.push(['createView', define(view), idOf(this), plain(descriptor ?? {})]);
				return view;
			},
	);
	for (const type of [GPUTexture, GPUBuffer, GPUQuerySet])
		patch(
			type,
			'destroy',
			(method) =>
				function () {
					if (ids.has(this)) ops.push(['destroy', ids.get(this)]);
					return method.call(this);
				},
		);

	// --- Buffers that the page maps to write ---

	const mapped = new WeakMap();
	patch(
		GPUDevice,
		'createBuffer',
		(method) =>
			function (descriptor) {
				const recorded = plain(descriptor);
				const buffer = method.call(this, descriptor);
				ops.push(['createBuffer', define(buffer), recorded, idOf(this)]);
				if (descriptor.mappedAtCreation) mapped.set(buffer, []);
				return buffer;
			},
	);
	patch(
		GPUBuffer,
		'mapAsync',
		(method) =>
			function (mode, offset, size) {
				if (mode & GPUMapMode.WRITE) mapped.set(this, []);
				return method.call(this, mode, offset, size);
			},
	);
	patch(
		GPUBuffer,
		'getMappedRange',
		(method) =>
			function (offset, size) {
				const range = method.call(this, offset, size);
				mapped.get(this)?.push([offset ?? 0, range]);
				return range;
			},
	);
	patch(
		GPUBuffer,
		'unmap',
		(method) =>
			function () {
				const ranges = mapped.get(this);
				if (ranges) {
					mapped.delete(this);
					const writes = ranges.map(([offset, range]) => [offset, keep(bytesOf(range))]);
					ops.push(['mapWrite', idOf(this), writes]);
				}
				return method.call(this);
			},
	);

	// --- The queue ---

	patch(
		GPUQueue,
		'writeBuffer',
		(method) =>
			function (buffer, offset, data, dataOffset, size) {
				ops.push(['writeBuffer', idOf(buffer), offset, keep(bytesOf(data, dataOffset, size))]);
				return method.call(this, buffer, offset, data, dataOffset, size);
			},
	);
	/** An extent as its three numbers. */
	const extent = (size) =>
		typeof size[Symbol.iterator] === 'function'
			? [size[0], size[1] ?? 1, size[2] ?? 1]
			: [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
	patch(
		GPUQueue,
		'writeTexture',
		(method) =>
			function (destination, data, layout, size) {
				const [, height, depth] = extent(size);
				const rows = layout.rowsPerImage ?? height;
				const all = data.byteLength - (layout.offset ?? 0);
				const wanted = layout.bytesPerRow ? layout.bytesPerRow * rows * depth : all;
				const start = new Uint8Array(
					ArrayBuffer.isView(data) ? data.buffer : data,
					(ArrayBuffer.isView(data) ? data.byteOffset : 0) + (layout.offset ?? 0),
					Math.min(wanted, all),
				);
				const recorded = { ...plain(layout), offset: 0 };
				ops.push(['writeTexture', plain(destination), keep(start.slice()), recorded, extent(size)]);
				return method.call(this, destination, data, layout, size);
			},
	);
	const TEXEL_BYTES = { rgba8unorm: 4, 'rgba8unorm-srgb': 4, bgra8unorm: 4, 'bgra8unorm-srgb': 4 };
	patch(
		GPUQueue,
		'copyExternalImageToTexture',
		(method) =>
			function (source, destination, size) {
				method.call(this, source, destination, size);
				// The decoded texels come back from the texture, so the replay needs no image decoder.
				const texel = TEXEL_BYTES[destination.texture.format];
				if (!texel) {
					problems.push(`an image copied into ${destination.texture.format}`);
					return;
				}
				const device = queueDevice.get(this);
				const [width, height, depth] = extent(size);
				const row = paddedRow(width * texel);
				const buffer = call('GPUDevice.createBuffer', device, {
					size: row * height * depth,
					usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
				});
				const encoder = call('GPUDevice.createCommandEncoder', device);
				const { texture, mipLevel, origin, aspect } = destination;
				call(
					'GPUCommandEncoder.copyTextureToBuffer',
					encoder,
					{ texture, mipLevel, origin, aspect },
					{ buffer, bytesPerRow: row, rowsPerImage: height },
					[width, height, depth],
				);
				call('GPUQueue.submit', this, [call('GPUCommandEncoder.finish', encoder)]);
				const blob = keep(null);
				const { colorSpace, premultipliedAlpha, ...target } = plain(destination);
				ops.push([
					'writeTexture',
					target,
					blob,
					{ offset: 0, bytesPerRow: row, rowsPerImage: height },
					[width, height, depth],
					'image',
				]);
				pending.push(
					readBuffer(device, buffer, row * height * depth).then((bytes) => {
						blobs[blob] = bytes;
						buffer.destroy();
					}),
				);
			},
	);
	patch(
		GPUQueue,
		'submit',
		(method) =>
			function (buffers) {
				const list = Array.from(buffers);
				ops.push(['submit', list.map(idOf)]);
				const result = method.call(this, list);
				state.submits++;
				if (canvas.texture && queueDevice.get(this) === canvas.device) {
					copyCanvas();
					canvas.texture = null;
					state.presents++;
					state.lastPresentAt = performance.now();
					ops.push(['present']);
				}
				return result;
			},
	);

	// --- Encoders ---

	patch(
		GPUCommandEncoder,
		'beginRenderPass',
		(method) =>
			function (descriptor) {
				const recorded = plain(descriptor);
				const pass = method.call(this, descriptor);
				ops.push(['beginRenderPass', define(pass), idOf(this), recorded]);
				return pass;
			},
	);
	patch(
		GPUCommandEncoder,
		'beginComputePass',
		(method) =>
			function (descriptor) {
				const recorded = plain(descriptor ?? {});
				const pass = method.call(this, descriptor);
				ops.push(['beginComputePass', define(pass), idOf(this), recorded]);
				return pass;
			},
	);
	for (const type of [GPUCommandEncoder, GPURenderBundleEncoder])
		patch(
			type,
			'finish',
			(method) =>
				function (descriptor) {
					const result = method.call(this, descriptor);
					ops.push(['finish', define(result), idOf(this)]);
					return result;
				},
		);
	/** Records a call by its name, the object it is on and its arguments as plain data. */
	const passOn = (type, names) => {
		for (const name of names)
			patch(
				type,
				name,
				(method) =>
					function (...args) {
						ops.push([name, idOf(this), ...args.map(plain)]);
						return method.apply(this, args);
					},
			);
	};
	passOn(GPUCommandEncoder, [
		'copyBufferToBuffer',
		'copyBufferToTexture',
		'copyTextureToBuffer',
		'copyTextureToTexture',
		'clearBuffer',
		'resolveQuerySet',
	]);
	const draws = [
		'setPipeline',
		'setVertexBuffer',
		'setIndexBuffer',
		'draw',
		'drawIndexed',
		'drawIndirect',
		'drawIndexedIndirect',
	];
	passOn(GPURenderBundleEncoder, draws);
	passOn(GPURenderPassEncoder, [
		...draws,
		'setViewport',
		'setScissorRect',
		'setBlendConstant',
		'setStencilReference',
		'beginOcclusionQuery',
		'endOcclusionQuery',
		'executeBundles',
		'end',
	]);
	passOn(GPUComputePassEncoder, [
		'setPipeline',
		'dispatchWorkgroups',
		'dispatchWorkgroupsIndirect',
		'end',
	]);
	for (const type of [GPURenderPassEncoder, GPUComputePassEncoder, GPURenderBundleEncoder])
		patch(
			type,
			'setBindGroup',
			(method) =>
				function (index, group, offsets, start, length) {
					let list = [];
					if (offsets !== undefined)
						list = Array.from(
							start === undefined ? offsets : offsets.subarray(start, start + length),
						);
					ops.push(['setBindGroup', idOf(this), index, group ? idOf(group) : 0, list]);
					return length === undefined
						? method.call(this, index, group, offsets)
						: method.call(this, index, group, offsets, start, length);
				},
		);

	/** Calls that the record would lose. A page that makes one ends the recording. */
	const refuse = (type, names) => {
		for (const name of names)
			patch(
				type,
				name,
				(method) =>
					function (...args) {
						problems.push(`a call that the recorder does not keep: ${type.name}.${name}`);
						return method.apply(this, args);
					},
			);
	};
	refuse(GPUDevice, ['importExternalTexture']);

	globalThis.__recorder = {
		status: () => ({
			...state,
			idleMs: state.presents ? performance.now() - state.lastPresentAt : 0,
			ops: ops.length,
			blobs: blobs.length,
			pending: pending.length,
			problems: problems.slice(0, 20),
		}),
		/** The calls as text, one to a line, once every image's texels are in. */
		async take() {
			await Promise.all(pending);
			const picture = await readBuffer(
				canvas.device,
				canvas.copy,
				paddedRow(canvas.width * 4) * canvas.height,
			);
			const row = paddedRow(canvas.width * 4);
			const tight = new Uint8Array(canvas.width * 4 * canvas.height);
			for (let y = 0; y < canvas.height; y++)
				tight.set(picture.subarray(y * row, y * row + canvas.width * 4), y * canvas.width * 4);
			globalThis.__recorderParts = {
				ops: ops.map((op) => JSON.stringify(op)).join('\n'),
				blobs,
				picture: tight,
			};
			return {
				width: canvas.width,
				height: canvas.height,
				format: canvas.format,
				blobBytes: blobs.map((blob) => blob.byteLength),
				opsLength: globalThis.__recorderParts.ops.length,
				problems,
			};
		},
	};
})();
