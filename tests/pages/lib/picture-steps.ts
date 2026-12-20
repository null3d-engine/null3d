// Records the steps of each picture that the page's own thread draws into a canvas, by the size that
// each step draws into, such as '160x90'. A new GPU device, or a WebGL2 context that comes back,
// starts a new record.

/** The pictures of one device: how many it drew, and the steps of its first and its newest one. */
export interface DevicePictures {
	drawn: number;
	first: string[];
	last: string[];
}

const MULTI_DRAWS = [
	'multiDrawArraysWEBGL',
	'multiDrawElementsWEBGL',
	'multiDrawArraysInstancedWEBGL',
	'multiDrawElementsInstancedWEBGL',
] as const;

const sizeOf = (width: number, height: number) => `${Math.round(width)}x${Math.round(height)}`;

/** Puts `around` before each call of a method of `target`. */
function before<T extends object>(
	target: T,
	name: keyof T,
	around: (self: T, args: never) => void,
) {
	const own = target[name] as unknown as (...args: unknown[]) => unknown;
	target[name] = function (this: T, ...args: unknown[]) {
		around(this, args as never);
		return own.apply(this, args);
	} as unknown as T[keyof T];
}

/** Records the pictures of each device that draws into `canvas` from here on. */
export function recordPictures(canvas: HTMLCanvasElement): DevicePictures[] {
	const records: DevicePictures[] = [];
	const picture = (record: DevicePictures, steps: string[]) => {
		if (record.drawn++ === 0) record.first = steps;
		record.last = steps;
	};
	const begin = () => {
		const record: DevicePictures = { drawn: 0, first: [], last: [] };
		records.push(record);
		return record;
	};
	if (typeof GPUQueue !== 'undefined') recordWebGpu(begin, picture);
	recordWebGl2(canvas, begin, picture);
	return records;
}

type Begin = () => DevicePictures;
type Picture = (record: DevicePictures, steps: string[]) => void;

/** On WebGPU a picture is the submit that follows the canvas's texture, and a step a render pass. */
function recordWebGpu(begin: Begin, picture: Picture): void {
	const devices = new Map<GPUQueue, DevicePictures>();
	const views = new WeakMap<object, string>();
	const open = new WeakMap<GPURenderPassEncoder, string>();
	let steps: string[] = [];
	let toCanvas = false;
	before(GPUCanvasContext.prototype, 'getCurrentTexture', () => {
		toCanvas = true;
	});
	const { createView } = GPUTexture.prototype;
	GPUTexture.prototype.createView = function (descriptor) {
		const view = createView.call(this, descriptor);
		const level = descriptor?.baseMipLevel ?? 0;
		views.set(view, sizeOf(Math.max(1, this.width >> level), Math.max(1, this.height >> level)));
		return view;
	};
	const { beginRenderPass } = GPUCommandEncoder.prototype;
	GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
		const pass = beginRenderPass.call(this, descriptor);
		const color = [...descriptor.colorAttachments].find((attachment) => attachment)?.view;
		open.set(pass, views.get((color ?? descriptor.depthStencilAttachment?.view) as object) ?? '?');
		return pass;
	};
	before(
		GPURenderPassEncoder.prototype,
		'setViewport',
		(pass, [, , width, height]: [number, number, number, number]) => {
			open.set(pass, sizeOf(width, height));
		},
	);
	before(GPURenderPassEncoder.prototype, 'end', (pass) => {
		steps.push(open.get(pass) ?? '?');
	});
	before(GPUQueue.prototype, 'submit', (queue) => {
		if (toCanvas) {
			let record = devices.get(queue);
			if (!record) {
				record = begin();
				devices.set(queue, record);
			}
			picture(record, steps);
		}
		toCanvas = false;
		steps = [];
	});
}

/**
 * On WebGL2 a step is the draws into one framebuffer, and a picture ends at the first display frame
 * after a draw into the canvas.
 */
function recordWebGl2(canvas: HTMLCanvasElement, begin: Begin, picture: Picture): void {
	let record: DevicePictures | undefined;
	let steps: string[] = [];
	let viewport = '';
	let toCanvas = false;
	let bound = false;
	let intoCanvas = true;
	const gl = WebGL2RenderingContext.prototype;
	const draw = (context: WebGL2RenderingContext) => {
		if (context.canvas !== canvas || context.isContextLost()) return;
		if (intoCanvas) toCanvas = true;
		if (!bound) return;
		bound = false;
		steps.push(viewport);
	};
	before(
		gl,
		'bindFramebuffer',
		(context, [target, framebuffer]: [number, WebGLFramebuffer | null]) => {
			if (context.canvas !== canvas || target === context.READ_FRAMEBUFFER) return;
			bound = true;
			intoCanvas = framebuffer === null;
		},
	);
	before(gl, 'viewport', (context, [, , width, height]: [number, number, number, number]) => {
		if (context.canvas === canvas) viewport = sizeOf(width, height);
	});
	for (const name of [
		'drawArrays',
		'drawElements',
		'drawArraysInstanced',
		'drawElementsInstanced',
	] as const)
		before(gl, name, draw);
	const { getExtension } = gl;
	const wrapped = new WeakSet<object>();
	gl.getExtension = function (this: WebGL2RenderingContext, name: string) {
		const extension: object | null = getExtension.call(this, name as never);
		if (name === 'WEBGL_multi_draw' && extension && !wrapped.has(extension)) {
			wrapped.add(extension);
			const own = extension as Record<string, (...args: unknown[]) => unknown>;
			for (const method of MULTI_DRAWS) {
				const call = own[method];
				own[method] = (...args) => {
					draw(this);
					return call?.apply(extension, args);
				};
			}
		}
		return extension;
	} as typeof getExtension;
	canvas.addEventListener('webglcontextrestored', () => {
		record = undefined;
		steps = [];
		toCanvas = false;
	});
	const tick = () => {
		if (toCanvas) {
			record ??= begin();
			picture(record, steps);
			steps = [];
			toCanvas = false;
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}
