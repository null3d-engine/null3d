// The reads of textures' first levels that draw lists ask for (`ReadImage`) on the WebGPU path,
// which load with the first read. An 8-bit RGBA array copies its layer into a buffer as stored. Any other format, such as a block
// format that takes no copies out, draws its layer texel by texel into a target of its own first:
// an sRGB target for an sRGB source, whose sampling decodes the texels and whose target encodes
// them again. The buffer maps once the frame's commands are submitted, and its rows go to the
// sketch's thread through the image table in bands, a few megabytes a frame. Reads happen while a
// mesh plans its levels, never in every frame, so each read makes its own buffer and frees it.

import type { ImageTable } from '../../shared/images';
import type { ReadHelpers } from '../texel-reads';

/** WebGPU copies texture rows into buffers at offsets aligned to this many bytes. */
const ROW_ALIGNMENT = 256;

/** One read under way: its buffer, its size and what the sketch's thread knows it by. */
interface ImageRead {
	id: number;
	buffer: GPUBuffer;
	width: number;
	height: number;
	alignedRow: number;
	/** The texels so far, once the buffer has mapped. */
	data?: Uint8Array;
	/** The next row to copy out of the mapped buffer. */
	row: number;
}

/** The format that a draw of `source` goes to, which keeps the source's stored values. */
function readFormat(source: GPUTextureFormat): GPUTextureFormat {
	return source.endsWith('-srgb') ? 'rgba8unorm-srgb' : 'rgba8unorm';
}

/** True when a layer of `source` copies into a buffer as 8-bit RGBA without a draw. */
function copiesOut(source: GPUTexture): boolean {
	return (
		(source.format === 'rgba8unorm' || source.format === 'rgba8unorm-srgb') &&
		(source.usage & GPUTextureUsage.COPY_SRC) !== 0
	);
}

/** The reads of a WebGPU backend's frames, from their commands to their texels' hand-over. */
export class ImageReads {
	/** The reads that this frame's commands fill, which map once they are submitted. */
	private readonly queued: ImageRead[] = [];
	/** The reads whose buffers have mapped, whose rows go out a band a frame. */
	private readonly mapped: ImageRead[] = [];
	/**
	 * The targets that this frame's reads drew into, which go once the frame's commands are
	 * submitted: a texture destroyed before the submit that uses it voids the whole submit.
	 */
	private readonly targets: GPUTexture[] = [];

	constructor(
		private readonly images: ImageTable,
		private readonly helpers: ReadHelpers,
	) {}

	/**
	 * Copies `layer` of the first level of `source` into a new buffer that `start` maps. A format
	 * that `copiesOut` refuses draws into a new target first, with the pipeline that `copyPipeline`
	 * gives for the target's format: the mipmap shader's copy. A texture that has gone, or a shader
	 * that does not build, answers the read with why.
	 */
	read(
		device: GPUDevice,
		encoder: GPUCommandEncoder,
		copyPipeline: (format: GPUTextureFormat) => GPURenderPipeline,
		source: GPUTexture | undefined,
		layer: number,
		width: number,
		height: number,
		id: number,
	): void {
		if (!source) {
			this.images.sendTexels(id, 'the texture was destroyed before its texels were read');
			return;
		}
		let pipeline: GPURenderPipeline | undefined;
		try {
			if (!copiesOut(source)) pipeline = copyPipeline(readFormat(source.format));
		} catch (error) {
			this.images.sendTexels(
				id,
				`the texel copy shader did not build: ${this.helpers.messageOf(error)}`,
			);
			return;
		}
		const alignedRow = Math.ceil((width * 4) / ROW_ALIGNMENT) * ROW_ALIGNMENT;
		const buffer = device.createBuffer({
			label: 'texel read',
			size: alignedRow * height,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
		});
		const layout = { buffer, bytesPerRow: alignedRow, rowsPerImage: height };
		if (pipeline === undefined) {
			encoder.copyTextureToBuffer({ texture: source, mipLevel: 0, origin: [0, 0, layer] }, layout, {
				width,
				height,
			});
		} else {
			const target = device.createTexture({
				label: 'texel read',
				size: [width, height],
				format: readFormat(source.format),
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
			});
			const pass = encoder.beginRenderPass({
				colorAttachments: [
					{
						view: target.createView({ usage: GPUTextureUsage.RENDER_ATTACHMENT }),
						loadOp: 'clear',
						storeOp: 'store',
					},
				],
			});
			pass.setPipeline(pipeline);
			pass.setBindGroup(
				0,
				device.createBindGroup({
					layout: pipeline.getBindGroupLayout(0),
					entries: [
						{
							binding: 0,
							resource: source.createView({
								dimension: '2d-array',
								baseMipLevel: 0,
								mipLevelCount: 1,
								usage: GPUTextureUsage.TEXTURE_BINDING,
							}),
						},
					],
				}),
			);
			pass.draw(3, 1, 0, layer);
			pass.end();
			encoder.copyTextureToBuffer({ texture: target }, layout, { width, height });
			this.targets.push(target);
		}
		this.queued.push({ id, buffer, width, height, alignedRow, row: 0 });
	}

	/**
	 * Runs at the end of each frame's commands, after their submit: frees the frame's draw targets,
	 * maps the buffers of the reads that the commands filled, and copies one band of rows out of each
	 * buffer that has mapped.
	 */
	start(): void {
		for (const target of this.targets) target.destroy();
		this.targets.length = 0;
		for (const read of this.queued)
			read.buffer.mapAsync(GPUMapMode.READ).then(
				() => {
					read.data = this.helpers.texelStore(read.width * read.height * 4);
					this.mapped.push(read);
				},
				(error: unknown) => {
					read.buffer.destroy();
					this.images.sendTexels(
						read.id,
						`the GPU could not read the texture: ${this.helpers.messageOf(error)}`,
					);
				},
			);
		this.queued.length = 0;
		const { mapped } = this;
		let kept = 0;
		for (const read of mapped) if (!this.copyBand(read)) mapped[kept++] = read;
		mapped.length = kept;
	}

	/** Copies the next band of a mapped read's rows, tightly packed, and hands over a finished read. */
	private copyBand(read: ImageRead): boolean {
		const { buffer, width, height, alignedRow, data } = read;
		if (!data) return false;
		const rowBytes = width * 4;
		const end = this.helpers.bandEnd(read.row, height, rowBytes);
		const begin = read.row * alignedRow;
		const mapped = new Uint8Array(buffer.getMappedRange(begin, (end - read.row) * alignedRow));
		if (alignedRow === rowBytes) data.set(mapped, read.row * rowBytes);
		else
			for (let y = read.row; y < end; y++) {
				const from = (y - read.row) * alignedRow;
				data.set(mapped.subarray(from, from + rowBytes), y * rowBytes);
			}
		read.row = end;
		if (end < height) return false;
		buffer.unmap();
		buffer.destroy();
		this.images.sendTexels(read.id, { width, height, data });
		return true;
	}

	/** Frees the reads under way, whose texels never come: the backend stops. */
	destroy(): void {
		for (const read of [...this.queued, ...this.mapped]) read.buffer.destroy();
		for (const target of this.targets) target.destroy();
		this.queued.length = 0;
		this.mapped.length = 0;
		this.targets.length = 0;
	}
}
