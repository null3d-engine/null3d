// The start-up probe of how a WebGPU device writes the packed small float scene color. The format
// has 6 mantissa bits for red and green and 5 for blue, so its steps are coarse enough to band a
// smooth light, and the scene shaders dither their writes into it. The dither differs by half a
// step between a device that truncates and one that rounds to nearest, so the shaders need the
// device's answer. A color a quarter of a step above a representable value tells the two apart.
//
// The format is not copy-compatible, so the probe samples the cleared texel into a half-float
// target of the same size and reads that back.

/**
 * The values that each conversion gives for the write below: a color a quarter of a step above a
 * representable value, with 6 mantissa bits in red and green and 5 in blue.
 */
import {
	GPUBufferUsage,
	GPUMapMode,
	GPUShaderStage,
	GPUTextureUsage,
} from '../../host/services/gpu';
import { logWarn } from '../../host/services/log';
import { setTimeout } from '../../host/services/timers';

const TRUNCATED = [1, 1, 1.3125] as const;
const ROUNDED = [1.015625, 1.015625, 1.34375] as const;

const PROBE_WGSL = `
@group(0) @binding(0) var source: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    var corners = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(corners[index], 0.0, 1.0);
}

@fragment
fn fragment() -> @location(0) vec4f {
    return textureLoad(source, vec2u(0u, 0u), 0);
}
`;

// The value goes through a fragment shader's write, which is how the scene shaders write the
// format: a texture clear may convert the value by another path.
const WRITE_WGSL = `
@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    var corners = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(corners[index], 0.0, 1.0);
}

@fragment
fn fragment() -> @location(0) vec4f {
    return vec4f(1.008, 1.008, 1.33, 1.0);
}
`;

/** A half float as a number, for the bytes that the readback gives. */
function halfToFloat(half: number): number {
	const sign = half & 0x8000 ? -1 : 1;
	const exponent = (half >> 10) & 0x1f;
	const mantissa = half & 0x3ff;
	if (exponent === 0) return sign * 2 ** -14 * (mantissa / 1024);
	if (exponent === 31) return mantissa === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
	return sign * 2 ** (exponent - 15) * (1 + mantissa / 1024);
}

/** True when `pixel`'s three channels are the values that `want` gives, within half's rounding. */
function matches(pixel: readonly number[], want: readonly number[]): boolean {
	return want.every((value, channel) => Math.abs((pixel[channel] as number) - value) <= 1e-3);
}

/**
 * How `device` writes the packed small float format: `'toward-zero'` where it truncates, as Apple
 * GPUs do, or `'nearest'`. Null where the device cannot draw into the format, or the readback
 * matches neither conversion.
 */
export async function probeSceneColorRounding(
	device: GPUDevice,
): Promise<'toward-zero' | 'nearest' | null> {
	if (!device.features.has('rg11b10ufloat-renderable')) {
		logWarn('the scene color rounding probe has no packed render target');
		return null;
	}
	const small = device.createTexture({
		size: [1, 1],
		format: 'rg11b10ufloat',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
	});
	const wide = device.createTexture({
		size: [1, 1],
		format: 'rgba16float',
		usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
	});
	const buffer = device.createBuffer({
		size: 256,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
	});
	try {
		device.pushErrorScope('validation');
		const encoder = device.createCommandEncoder();
		const writer = device.createShaderModule({ code: WRITE_WGSL });
		const writerPipeline = device.createRenderPipeline({
			layout: 'auto',
			vertex: { module: writer, entryPoint: 'vertex' },
			fragment: { module: writer, entryPoint: 'fragment', targets: [{ format: 'rg11b10ufloat' }] },
			primitive: { topology: 'triangle-list' },
		});
		const write = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: small.createView(),
					loadOp: 'clear',
					storeOp: 'store',
					clearValue: { r: 0, g: 0, b: 0, a: 1 },
				},
			],
		});
		write.setPipeline(writerPipeline);
		write.draw(3);
		write.end();
		const module = device.createShaderModule({ code: PROBE_WGSL });
		// The packed format is not filterable, so its texel reads through an unfilterable binding.
		const layout = device.createBindGroupLayout({
			entries: [
				{
					binding: 0,
					visibility: GPUShaderStage.FRAGMENT,
					texture: { sampleType: 'unfilterable-float' },
				},
			],
		});
		const pipeline = device.createRenderPipeline({
			layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
			vertex: { module, entryPoint: 'vertex' },
			fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba16float' }] },
			primitive: { topology: 'triangle-list' },
		});
		const bindGroup = device.createBindGroup({
			layout,
			entries: [{ binding: 0, resource: small.createView() }],
		});
		const sample = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: wide.createView(),
					loadOp: 'clear',
					storeOp: 'store',
					clearValue: { r: 0, g: 0, b: 0, a: 1 },
				},
			],
		});
		sample.setPipeline(pipeline);
		sample.setBindGroup(0, bindGroup);
		sample.draw(3);
		sample.end();
		encoder.copyTextureToBuffer({ texture: wide }, { buffer, bytesPerRow: 256 }, [1, 1]);
		device.queue.submit([encoder.finish()]);
		const invalid = await device.popErrorScope();
		if (invalid) {
			logWarn(`the scene color rounding probe drew nothing: ${invalid.message}`);
			return null;
		}
		// A copy that a validation dropped leaves the map pending for good, so the probe gives up.
		const mapped = await Promise.race([
			buffer.mapAsync(GPUMapMode.READ).then(() => true),
			new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
		]);
		if (!mapped) return null;
		const bytes = new DataView(buffer.getMappedRange());
		const pixel = [0, 2, 4].map((at) => halfToFloat(bytes.getUint16(at, true)));
		buffer.unmap();
		if (matches(pixel, TRUNCATED)) return 'toward-zero';
		if (matches(pixel, ROUNDED)) return 'nearest';
		logWarn(`the scene color rounding probe read ${pixel.join(', ')}`);
		return null;
	} catch (error) {
		logWarn(`the scene color rounding probe failed: ${String(error)}`);
		await device.popErrorScope().catch(() => undefined);
		return null;
	} finally {
		small.destroy();
		wide.destroy();
		buffer.destroy();
	}
}
