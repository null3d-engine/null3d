// Runs in an empty page. It carries a record out on this browser's own WebGPU, which shows that
// the record is whole: the picture must equal the recorded one byte for byte. With `passes`, it
// also reads back what each render pass wrote, as the native replay does, so the two compare pass
// by pass. That mode takes the trace that passes.mjs reorders. `buffers` names buffers to read back
// after the last frame.

/** The bytes of one texel, or of one block, in each format that a pass writes. */
const TEXEL_BYTES = {
	rgba8unorm: 4,
	'rgba8unorm-srgb': 4,
	rg11b10ufloat: 4,
	rgba16float: 8,
	r32float: 4,
	depth32float: 4,
	depth16unorm: 2,
};

globalThis.replay = async (lines, blobFile, places, { passes = false, buffers = [] } = {}) => {
	const ops = lines
		.split('\n')
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const objects = new Map();
	/** What a view shows: its texture, mip level and first layer. */
	const views = new Map();
	const errors = [];
	const written = [];
	let device;
	let canvas;
	let renderPass;

	const live = (value) => {
		if (value === null || typeof value !== 'object') return value;
		if (Array.isArray(value)) return value.map(live);
		if ('$' in value) return objects.get(value.$);
		const copy = {};
		for (const key in value) copy[key] = live(value[key]);
		return copy;
	};
	const blob = (index) => new Uint8Array(blobFile, places[index][0], places[index][1]);

	const read = async (buffer, size) => {
		const copy = device.createBuffer({
			size,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
		});
		const encoder = device.createCommandEncoder();
		encoder.copyBufferToBuffer(buffer, 0, copy, 0, size);
		device.queue.submit([encoder.finish()]);
		await copy.mapAsync(GPUMapMode.READ);
		const bytes = new Uint8Array(copy.getMappedRange()).slice();
		copy.destroy();
		return bytes;
	};
	/** Reads a texture's level and layer back as tight rows. */
	const readTexture = async (texture, mipLevel, layer) => {
		const texel = TEXEL_BYTES[texture.format];
		const width = Math.max(1, texture.width >> mipLevel);
		const height = Math.max(1, texture.height >> mipLevel);
		const row = Math.ceil((width * texel) / 256) * 256;
		const buffer = device.createBuffer({
			size: row * height,
			usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
		});
		const encoder = device.createCommandEncoder();
		encoder.copyTextureToBuffer(
			{ texture, mipLevel, origin: [0, 0, layer] },
			{ buffer, bytesPerRow: row },
			[width, height],
		);
		device.queue.submit([encoder.finish()]);
		const padded = await read(buffer, row * height);
		buffer.destroy();
		const tight = new Uint8Array(width * texel * height);
		for (let y = 0; y < height; y++)
			tight.set(padded.subarray(y * row, y * row + width * texel), y * width * texel);
		return { width, height, format: texture.format, bytes: tight };
	};

	for (const op of ops) {
		const [name, first] = op;
		switch (name) {
			case 'device': {
				const adapter = await navigator.gpu.requestAdapter({ featureLevel: 'compatibility' });
				device = await adapter.requestDevice(op[2]);
				device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
				objects.set(first, device);
				break;
			}
			case 'configure':
			case 'present':
				break;
			case 'canvasTexture':
				canvas = device.createTexture({
					format: op[2],
					size: op[3],
					usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
				});
				objects.set(first, canvas);
				break;
			case 'createView': {
				const texture = objects.get(op[2]);
				objects.set(first, texture.createView(live(op[3])));
				views.set(first, [texture, op[3].baseMipLevel ?? 0, op[3].baseArrayLayer ?? 0]);
				break;
			}
			case 'getBindGroupLayout':
				objects.set(first, objects.get(op[2]).getBindGroupLayout(op[3]));
				break;
			case 'createTexture': {
				const transient = op[2].usage & (GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0);
				const usage = op[2].usage | (passes && !transient ? GPUTextureUsage.COPY_SRC : 0);
				objects.set(first, device.createTexture({ ...op[2], usage }));
				break;
			}
			case 'createBuffer': {
				const usage = op[2].usage | (buffers.includes(first) ? GPUBufferUsage.COPY_SRC : 0);
				objects.set(first, device.createBuffer({ ...op[2], usage }));
				break;
			}
			case 'destroy':
				objects.get(first).destroy();
				break;
			case 'mapWrite': {
				const buffer = objects.get(first);
				if (buffer.mapState === 'unmapped') await buffer.mapAsync(GPUMapMode.WRITE);
				const range = new Uint8Array(buffer.getMappedRange());
				for (const [offset, index] of op[2]) range.set(blob(index), offset);
				buffer.unmap();
				break;
			}
			case 'writeBuffer':
				device.queue.writeBuffer(objects.get(first), op[2], blob(op[3]));
				break;
			case 'writeTexture':
				device.queue.writeTexture(live(first), blob(op[2]), op[3], op[4]);
				break;
			case 'submit':
				device.queue.submit(first.map((id) => objects.get(id)));
				break;
			case 'finish':
				objects.set(first, objects.get(op[2]).finish());
				break;
			case 'beginRenderPass':
			case 'beginComputePass':
				objects.set(first, objects.get(op[2])[name](live(op[3])));
				renderPass = name === 'beginRenderPass' ? op : undefined;
				break;
			case 'end': {
				objects.get(first).end();
				if (!passes || !renderPass) break;
				// The pass runs now, so that its targets can be read before the next one changes them.
				const encoder = renderPass[2];
				device.queue.submit([objects.get(encoder).finish()]);
				const { colorAttachments, depthStencilAttachment: depth } = renderPass[3];
				for (const target of [...colorAttachments, ...(depth ? [depth] : [])]) {
					if ((target.storeOp ?? target.depthStoreOp) !== 'store') continue;
					written.push({ pass: first, ...(await readTexture(...views.get(target.view.$))) });
				}
				objects.set(encoder, device.createCommandEncoder());
				break;
			}
			case 'setBindGroup':
				objects.get(first).setBindGroup(op[2], op[3] ? objects.get(op[3]) : null, op[4]);
				break;
			default:
				if (name.startsWith('create')) objects.set(first, device[name](live(op[2])));
				else objects.get(first)[name](...op.slice(2).map(live));
		}
	}
	const picture = await readTexture(canvas, 0, 0);
	const contents = [];
	for (const id of buffers) {
		const buffer = objects.get(id);
		contents.push(await read(buffer, buffer.size));
	}
	await device.queue.onSubmittedWorkDone();
	return { picture, written, contents, errors };
};
