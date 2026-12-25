// Lists what a record needs from a GPU: the features and limits that the page asked for, and the
// largest sizes and the texture formats that its calls use. A replay checks the list before it
// starts, and never changes a call to suit a GPU.
//
//   node bench/native-h2/creek-frame/web/needs.mjs --record <folder>   writes the list to meta.json

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { option } from './page.mjs';

const UNIFORM = 0x40;

/** The needs of a list of calls. */
export function needsOf(ops) {
	const device = ops.find((op) => op[0] === 'device')[2];
	const buffers = new Map();
	const formats = {};
	const limits = { ...device.requiredLimits };
	const atLeast = (name, value) => {
		limits[name] = Math.max(limits[name] ?? 0, value);
	};
	const draws = { indirect: 0, direct: 0 };
	for (const op of ops) {
		const [name, id, descriptor] = op;
		if (name === 'createBuffer') {
			buffers.set(id, descriptor);
			atLeast('maxBufferSize', descriptor.size);
		} else if (name === 'createTexture') {
			const { size, format, dimension } = descriptor;
			const [width, height = 1, layers = 1] = Array.isArray(size)
				? size
				: [size.width, size.height, size.depthOrArrayLayers];
			if (dimension === '3d') atLeast('maxTextureDimension3D', Math.max(width, height, layers));
			else {
				atLeast('maxTextureDimension2D', Math.max(width, height));
				atLeast('maxTextureArrayLayers', layers);
			}
			formats[format] = (formats[format] ?? 0) + 1;
		} else if (name === 'createBindGroup') {
			for (const { resource } of descriptor.entries) {
				const buffer = buffers.get(resource.buffer?.$);
				if (!buffer) continue;
				const size = resource.size ?? buffer.size - (resource.offset ?? 0);
				atLeast(
					buffer.usage & UNIFORM ? 'maxUniformBufferBindingSize' : 'maxStorageBufferBindingSize',
					size,
				);
			}
		} else if (name.startsWith('draw')) draws[name.endsWith('Indirect') ? 'indirect' : 'direct']++;
	}
	return { features: device.requiredFeatures, limits, formats, draws };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const record = resolve(option('--record'));
	const ops = readFileSync(resolve(record, 'trace.jsonl'), 'utf8')
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line));
	const path = resolve(record, 'meta.json');
	const needs = needsOf(ops);
	writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), needs }));
	console.log(JSON.stringify(needs, null, '\t'));
}
