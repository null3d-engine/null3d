// Writes a record of one plain tiled floor that runs to the horizon, so that a person can look at how
// a GPU moves from one mip level to the next. The replay app and the replay program draw the record
// as they draw a recorded frame. It is a diagnostic, and no run can pass by it.
//
//   node bench/native-h2/creek-frame/web/floor-record.mjs --out <folder> [--anisotropy <n>]

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256 } from '../../runner/lib/util.mjs';
import { countCalls } from './counts.mjs';
import { needsOf } from './needs.mjs';
import { adapterProfile, engineBuild, option } from './page.mjs';

const [WIDTH, HEIGHT] = [960, 540];
const SIZE = 512;
/** The texels from one joint between tiles to the next, and the width of a joint. */
const [TILE, JOINT] = [128, 4];

// A camera at eye height looks a little down. The floor repeats its texture every two meters.
const SHADER = `@group(0) @binding(0) var map: texture_2d_array<f32>;
@group(0) @binding(1) var filter_: sampler;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
	return vec4f(f32(i & 1u) * 4 - 1, f32(i >> 1u) * 4 - 1, 0, 1);
}
@fragment fn fs(@builtin(position) place: vec4f) -> @location(0) vec4f {
	let at = (place.xy - vec2f(${WIDTH / 2}, ${HEIGHT / 2})) * ${(2 * Math.tan(Math.PI / 7.2)) / HEIGHT};
	let pitch = 0.3;
	let down = at.y * cos(pitch) + sin(pitch);
	let ahead = cos(pitch) - at.y * sin(pitch);
	let reach = 1.6 / max(down, 0.001);
	let uv = vec2f(at.x, ahead) * reach * 0.5;
	let floor_ = textureSample(map, filter_, uv, 0).rgb;
	let light = select(vec3f(0.32, 0.42, 0.54), floor_, down > 0.001);
	// The canvas stores the bytes as they come, so the shader encodes them as sRGB.
	return vec4f(select(1.055 * pow(light, vec3f(1 / 2.4)) - 0.055, light * 12.92, light <= vec3f(0.0031308)), 1);
}`;

const toLinear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toByte = (light) =>
	Math.round(255 * (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055));

/** The same numbers from 0 to 1 at every run. */
function numbers(seed) {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** The floor's largest level: grey stone tiles with grain, dark joints and one tint for each tile. */
function stoneTiles() {
	const next = numbers(7);
	const across = SIZE / TILE;
	const tints = Array.from({ length: across * across }, () => 0.42 + 0.22 * next());
	const light = new Float32Array(SIZE * SIZE * 3);
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++) {
			const joint = x % TILE < JOINT || y % TILE < JOINT;
			const tint = tints[Math.floor(y / TILE) * across + Math.floor(x / TILE)];
			const value = joint ? 0.16 : tint + 0.24 * (next() - 0.5);
			for (const [channel, warmth] of [1.04, 1, 0.93].entries())
				light[(y * SIZE + x) * 3 + channel] = toLinear(value * warmth);
		}
	return light;
}

/** Each level of the floor as RGBA bytes. A texel is the mean light of the four texels above it. */
function floorLevels() {
	const levels = [];
	let light = stoneTiles();
	for (let size = SIZE; ; size /= 2) {
		const bytes = Buffer.alloc(size * size * 4, 255);
		for (let i = 0; i < size * size; i++)
			for (let channel = 0; channel < 3; channel++)
				bytes[i * 4 + channel] = toByte(light[i * 3 + channel]);
		levels.push({ size, bytes });
		if (size === 1) return levels;
		const half = new Float32Array((size * size * 3) / 4);
		for (let i = 0; i < light.length; i++) {
			const texel = Math.floor(i / 3);
			const [x, y] = [texel % size, Math.floor(texel / size)];
			half[((y >> 1) * (size / 2) + (x >> 1)) * 3 + (i % 3)] += light[i] / 4;
		}
		light = half;
	}
}

const out = resolve(option('--out'));
const anisotropy = Number(option('--anisotropy', '1'));
const levels = floorLevels();

const [device, queue] = [1, 2];
const { features: requiredFeatures, limits: requiredLimits } = adapterProfile;
const ops = [
	['device', device, { requiredFeatures, requiredLimits }, queue],
	['configure', { device: { $: device }, format: 'rgba8unorm', alphaMode: 'opaque' }],
];
let last = queue;
const add = (name, ...rest) => {
	ops.push([name, ++last, ...rest]);
	return last;
};
const texture = add(
	'createTexture',
	{ size: [SIZE, SIZE, 1], format: 'rgba8unorm-srgb', usage: 6, mipLevelCount: levels.length },
	device,
);
const places = [];
let end = 0;
for (const [mipLevel, { size, bytes }] of levels.entries()) {
	const layout = { offset: 0, bytesPerRow: size * 4, rowsPerImage: size };
	ops.push([
		'writeTexture',
		{ texture: { $: texture }, mipLevel },
		mipLevel,
		layout,
		[size, size, 1],
	]);
	places.push([end, bytes.length]);
	end += bytes.length;
}
const map = add('createView', texture, { dimension: '2d-array' });
const sampler = add(
	'createSampler',
	{
		addressModeU: 'repeat',
		addressModeV: 'repeat',
		magFilter: 'linear',
		minFilter: 'linear',
		mipmapFilter: 'linear',
		maxAnisotropy: anisotropy,
	},
	device,
);
const entries = [
	{ binding: 0, visibility: 2, texture: { viewDimension: '2d-array' } },
	{ binding: 1, visibility: 2, sampler: { type: 'filtering' } },
];
const group = add('createBindGroupLayout', { entries }, device);
const layout = add('createPipelineLayout', { bindGroupLayouts: [{ $: group }] }, device);
const module = { $: add('createShaderModule', { code: SHADER }, device) };
const pipeline = add(
	'createRenderPipeline',
	{
		layout: { $: layout },
		vertex: { module, entryPoint: 'vs' },
		fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
		primitive: { topology: 'triangle-list' },
	},
	device,
);
const bound = add(
	'createBindGroup',
	{
		layout: { $: group },
		entries: [
			{ binding: 0, resource: { $: map } },
			{ binding: 1, resource: { $: sampler } },
		],
	},
	device,
);
const encoder = add('createCommandEncoder', {}, device);
const canvas = add('canvasTexture', 'rgba8unorm', [WIDTH, HEIGHT]);
const view = add('createView', canvas, {});
const pass = add('beginRenderPass', encoder, {
	colorAttachments: [
		{ view: { $: view }, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
	],
});
ops.push(
	['setPipeline', pass, { $: pipeline }],
	['setBindGroup', pass, 0, bound, []],
	['draw', pass, 3],
	['end', pass],
);
ops.push(['submit', [add('finish', encoder)]], ['present']);

const trace = `${ops.map((op) => JSON.stringify(op)).join('\n')}\n`;
const blobs = Buffer.concat(levels.map(({ bytes }) => bytes));
const counts = countCalls(ops);
mkdirSync(out, { recursive: true });
writeFileSync(resolve(out, 'trace.jsonl'), trace);
writeFileSync(resolve(out, 'blobs.bin'), blobs);
writeFileSync(
	resolve(out, 'meta.json'),
	JSON.stringify({
		canvas: { width: WIDTH, height: HEIGHT, format: 'rgba8unorm' },
		frames: 1,
		frameStart: 0,
		blobs: places,
		counts: { all: counts, frame: counts },
		needs: needsOf(ops),
		engine: engineBuild(),
		sha256: { trace: sha256(trace), blobs: sha256(blobs) },
		diagnostic: true,
	}),
);
console.log(`${levels.length} levels, ${blobs.length} bytes of texels, in ${out}`);
