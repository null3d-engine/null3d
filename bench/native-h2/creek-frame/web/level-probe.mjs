// Shows how a GPU blends the mip levels of a texture. It writes a record that the replay app and
// the replay program draw as they draw a recorded frame, and it reads the picture that comes back.
//
//   node bench/native-h2/creek-frame/web/level-probe.mjs --out <record folder>
//   node bench/native-h2/creek-frame/web/level-probe.mjs --read <picture.png> [--json <file>]
//
// Each level of the probe's textures has one color: black for the even levels, white for the odd.
// Each row of the picture samples one texture in one way, and the level that the shader asks for
// rises from the left to the right. So a texel's brightness is the share of the odd level in the
// blend. A filter that blends two levels evenly, as WebGPU's linear mip filter does, draws a
// triangle wave. A filter that takes the nearest level draws hard steps.

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sha256, writeJson } from '../../runner/lib/util.mjs';
import { blendedReads, RAMP } from './blended-reads.mjs';
import { countCalls } from './counts.mjs';
import { describeRow, PER_LEVEL, rowOf, STEP } from './level-blend.mjs';
import { needsOf } from './needs.mjs';
import { engineBuild, loadPng, option } from './page.mjs';

const [WIDTH, HEIGHT] = [960, 540];
const SIZE = 512;
const LEVELS = 10;
const ROW = 11;

const SOLID = {
	rgba8unorm: (on) => Buffer.alloc(4, on ? 255 : 0),
	rgba16float: (on) => {
		const texel = Buffer.alloc(8);
		for (let at = 0; at < 8; at += 2) texel.writeUInt16LE(on ? 0x3c00 : 0, at);
		return texel;
	},
	// The individual mode with both halves at one color, and the modifiers that cannot leave it.
	'etc2-rgb8unorm-srgb': (on) =>
		on ? Buffer.from([255, 255, 255, 0, 0, 0, 0, 0]) : Buffer.from([0, 0, 0, 0, 255, 255, 0, 0]),
	// An alpha block whose multiplier is zero holds its base everywhere. The color block follows.
	'etc2-rgba8unorm-srgb': (on) =>
		Buffer.concat([
			Buffer.from([on ? 255 : 0, 0, 0, 0, 0, 0, 0, 0]),
			SOLID['etc2-rgb8unorm-srgb'](on),
		]),
	// A void-extent block: one color for all its texels.
	'astc-4x4-unorm': (on) =>
		Buffer.concat([
			Buffer.from([0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
			Buffer.alloc(8, on ? 255 : 0),
		]),
};
// Black and white are the same numbers in both color modes, so a pair of formats shares its bytes.
for (const [format, same] of [
	['rgba8unorm-srgb', 'rgba8unorm'],
	['etc2-rgb8unorm', 'etc2-rgb8unorm-srgb'],
	['etc2-rgba8unorm', 'etc2-rgba8unorm-srgb'],
	['astc-4x4-unorm-srgb', 'astc-4x4-unorm'],
])
	SOLID[format] = SOLID[same];
const BLOCK = { rgba8unorm: 1, 'rgba8unorm-srgb': 1, rgba16float: 1 };

const ISO = 'at * rate';
const SAMPLE = 'textureSample(map, filter_, uv, 0)';
const row = (name, format, read, change = {}) => ({
	name,
	format,
	read,
	uv: ISO,
	channel: 'r',
	view: '2d-array',
	...change,
});
const LEVEL = 'textureSampleLevel(map, filter_, uv, 0, level)';
const BIAS = 'textureSampleBias(map, filter_, uv, 0, 0.01)';
const GRAD = 'textureSampleGrad(map, filter_, uv, 0, vec2f(rate, 0), vec2f(0, rate))';
const MIXED =
	'mix(textureSampleLevel(map, filter_, uv, 0, floor(level)), textureSampleLevel(map, filter_, uv, 0, floor(level) + 1), fract(level))';
const LEAF = 'etc2-rgba8unorm-srgb';
const CUBE = 'textureSampleLevel(map, filter_, vec3f(uv - floor(uv), 1), level)';
const isotropy = (anisotropy) => (anisotropy ? `, anisotropy ${anisotropy}` : '');
/** The cases, from the top of the picture to the bottom. */
const ROWS = [
	...[
		'rgba8unorm',
		'rgba8unorm-srgb',
		'etc2-rgba8unorm',
		'etc2-rgba8unorm-srgb',
		'etc2-rgb8unorm',
		'etc2-rgb8unorm-srgb',
		'astc-4x4-unorm',
		'astc-4x4-unorm-srgb',
	].flatMap((format) => [
		row(format, format, SAMPLE),
		row(`${format}, anisotropy 2`, format, SAMPLE, { anisotropy: 2 }),
	]),
	row(`${LEAF}, alpha`, LEAF, SAMPLE, { channel: 'a' }),
	row(`${LEAF}, alpha, anisotropy 2`, LEAF, SAMPLE, { channel: 'a', anisotropy: 2 }),
	row('rgba16float', 'rgba16float', SAMPLE),
	row('rgba8unorm, level named', 'rgba8unorm', LEVEL),
	row(`${LEAF}, alpha, level named`, LEAF, LEVEL, { channel: 'a' }),
	row('astc-4x4-unorm, level named', 'astc-4x4-unorm', LEVEL),
	row(`${LEAF}, alpha, derivatives named`, LEAF, GRAD, { channel: 'a' }),
	row(`${LEAF}, alpha, blended in the shader`, LEAF, MIXED, { channel: 'a' }),
	row('rgba8unorm, edges clamped', 'rgba8unorm', SAMPLE, { address: 'clamp-to-edge' }),
	row(`${LEAF}, alpha, edges clamped`, LEAF, SAMPLE, { channel: 'a', address: 'clamp-to-edge' }),
	row('rgba8unorm, turned by 45 degrees', 'rgba8unorm', SAMPLE, {
		uv: 'vec2f(at.x - at.y, at.x + at.y) * rate * 0.70710678',
	}),
	row('rgba8unorm, four times as wide as high', 'rgba8unorm', SAMPLE, {
		uv: 'at * rate * vec2f(1, 0.25)',
	}),
	// Settings that might make a driver blend in full.
	row('rgba8unorm, anisotropy 4', 'rgba8unorm', SAMPLE, { anisotropy: 4 }),
	row('rgba8unorm, anisotropy 16', 'rgba8unorm', SAMPLE, { anisotropy: 16 }),
	row(`${LEAF}, alpha, anisotropy 16`, LEAF, SAMPLE, { channel: 'a', anisotropy: 16 }),
	row('rgba8unorm, a level bias of 0.01', 'rgba8unorm', BIAS),
	row('rgba8unorm, levels clamped to the chain', 'rgba8unorm', SAMPLE, { levels: [0, LEVELS - 1] }),
	row('rgba8unorm, levels clamped from 0.01', 'rgba8unorm', SAMPLE, { levels: [0.01, 8.99] }),
	row('rgba8unorm, nearest magnify filter', 'rgba8unorm', SAMPLE, { magnify: 'nearest' }),
	row('rgba8unorm, nearest texel filters', 'rgba8unorm', SAMPLE, { texel: 'nearest' }),
	row('rgba8unorm, a plain 2D view', 'rgba8unorm', SAMPLE.replace(', 0)', ')'), { view: '2d' }),
	row('rgba8unorm, a texture that can be drawn into', 'rgba8unorm', SAMPLE, { drawable: true }),
	// The kind of map that reflections read, and the blend that the shader makes.
	row('rgba8unorm cube, level named', 'rgba8unorm', CUBE, { view: 'cube' }),
	row('rgba8unorm cube, level named, blended', 'rgba8unorm', CUBE, { view: 'cube', way: 'both' }),
	...[undefined, 2, 16].map((anisotropy) =>
		row(`rgba8unorm${isotropy(anisotropy)}, blended`, 'rgba8unorm', SAMPLE, {
			anisotropy,
			way: 'both',
		}),
	),
	// One read at a level that is moved into the Galaxy S24's short ramp. Another GPU draws a blend
	// that is too narrow or too wide here, so only a GPU with that ramp can blend evenly.
	row('rgba8unorm cube, level named, in the window', 'rgba8unorm', CUBE, {
		view: 'cube',
		way: 'window',
	}),
	row(`${LEAF}, alpha, in the window`, LEAF, SAMPLE, { channel: 'a', way: 'window' }),
	...[undefined, 2, 16].map((anisotropy) =>
		row(`rgba8unorm${isotropy(anisotropy)}, in the window`, 'rgba8unorm', SAMPLE, {
			anisotropy,
			way: 'window',
		}),
	),
	row('control: the nearest mip filter', 'rgba8unorm', SAMPLE, { mip: 'nearest' }),
];

const MAP_TYPE = { '2d-array': 'texture_2d_array', '2d': 'texture_2d', cube: 'texture_cube' };
const source = ({
	read,
	uv,
	channel,
	view,
}) => `@group(0) @binding(0) var map: ${MAP_TYPE[view]}<f32>;
@group(0) @binding(1) var filter_: sampler;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
	return vec4f(f32(i & 1u) * 4 - 1, f32(i >> 1u) * 4 - 1, 0, 1);
}
@fragment fn fs(@builtin(position) place: vec4f) -> @location(0) vec4f {
	let at = place.xy;
	let level = floor(at.x / ${STEP}) * ${STEP} / ${PER_LEVEL};
	let rate = exp2(level) / ${SIZE};
	let uv = ${uv};
	let texel = ${read};
	return vec4f(vec3f(texel.${channel}), 1);
}`;
const shader = (each) =>
	each.way
		? blendedReads(source(each), () => each.anisotropy ?? 1, { way: each.way, ramp: RAMP }).code
		: source(each);

function build() {
	const ops = [];
	const parts = [];
	const places = [];
	let end = 0;
	let id = 0;
	const blob = (bytes) => {
		places.push([end, bytes.length]);
		const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
		parts.push(padded);
		end += padded.length;
		return places.length - 1;
	};
	const add = (name, ...rest) => {
		ops.push([name, ++id, ...rest]);
		return id;
	};
	const queue = 2;
	const device = add(
		'device',
		{
			requiredFeatures: [
				'core-features-and-limits',
				'texture-compression-astc',
				'texture-compression-etc2',
			],
			requiredLimits: { maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456 },
		},
		queue,
	);
	id = queue;
	ops.push(['configure', { device: { $: device }, format: 'rgba8unorm', alphaMode: 'opaque' }]);

	const textureOf = ({ format, view, drawable }) =>
		`${format} ${view}${drawable ? ' drawable' : ''}`;
	const views = new Map();
	for (const each of ROWS) {
		if (views.has(textureOf(each))) continue;
		const { format, view: dimension, drawable } = each;
		const layers = dimension === 'cube' ? 6 : 1;
		const size = [SIZE, SIZE, layers];
		const usage = 4 | 2 | (drawable ? 16 : 0);
		const texture = add('createTexture', { size, format, usage, mipLevelCount: LEVELS }, device);
		for (let level = 0; level < LEVELS; level++) {
			const block = BLOCK[format] ?? 4;
			const across = Math.ceil(Math.max(1, SIZE >> level) / block);
			const unit = SOLID[format](level % 2 === 1);
			const bytes = Buffer.alloc(unit.length * across * across * layers, unit);
			const layout = { offset: 0, bytesPerRow: unit.length * across, rowsPerImage: across };
			const extent = [across * block, across * block, layers];
			ops.push([
				'writeTexture',
				{ texture: { $: texture }, mipLevel: level },
				blob(bytes),
				layout,
				extent,
			]);
		}
		views.set(textureOf(each), add('createView', texture, { dimension }));
	}
	const layouts = new Map();
	for (const viewDimension of new Set(ROWS.map((each) => each.view))) {
		const entries = [
			{ binding: 0, visibility: 2, texture: { viewDimension } },
			{ binding: 1, visibility: 2, sampler: { type: 'filtering' } },
		];
		const group = add('createBindGroupLayout', { entries }, device);
		const pipeline = add('createPipelineLayout', { bindGroupLayouts: [{ $: group }] }, device);
		layouts.set(viewDimension, { group, pipeline });
	}
	const draws = ROWS.map((each) => {
		const address = each.address ?? 'repeat';
		const texel = each.texel ?? 'linear';
		const [lodMinClamp, lodMaxClamp] = each.levels ?? [0, 32];
		const layout = layouts.get(each.view);
		const sampler = add(
			'createSampler',
			{
				addressModeU: address,
				addressModeV: address,
				magFilter: each.magnify ?? texel,
				minFilter: texel,
				mipmapFilter: each.mip ?? 'linear',
				lodMinClamp,
				lodMaxClamp,
				maxAnisotropy: each.anisotropy ?? 1,
			},
			device,
		);
		const module = { $: add('createShaderModule', { code: shader(each) }, device) };
		const pipeline = add(
			'createRenderPipeline',
			{
				layout: { $: layout.pipeline },
				vertex: { module, entryPoint: 'vs' },
				fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
				primitive: { topology: 'triangle-list' },
			},
			device,
		);
		const entries = [
			{ binding: 0, resource: { $: views.get(textureOf(each)) } },
			{ binding: 1, resource: { $: sampler } },
		];
		const group = add('createBindGroup', { layout: { $: layout.group }, entries }, device);
		return { pipeline, group };
	});
	const encoder = add('createCommandEncoder', {}, device);
	const canvas = add('canvasTexture', 'rgba8unorm', [WIDTH, HEIGHT]);
	const view = add('createView', canvas, {});
	const colorAttachments = [
		{ view: { $: view }, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 1, 1] },
	];
	const pass = add('beginRenderPass', encoder, { colorAttachments });
	draws.forEach(({ pipeline, group }, i) => {
		ops.push(['setPipeline', pass, { $: pipeline }], ['setBindGroup', pass, 0, group, []]);
		ops.push(['setScissorRect', pass, 0, i * ROW, WIDTH, ROW], ['draw', pass, 3]);
	});
	ops.push(['end', pass]);
	const commands = add('finish', encoder);
	ops.push(['submit', [commands]], ['present']);
	return { ops, places, blobs: Buffer.concat(parts) };
}

/** How each row of a picture of the record blends. */
const readRows = ({ width, rgb }) =>
	ROWS.map(({ name }, i) => {
		const start = (i * ROW + (ROW >> 1)) * width;
		return rowOf(name, (x) => rgb[(start + x) * 3]);
	});

const read = option('--read');
if (read) {
	const rows = readRows(loadPng(resolve(read)));
	for (const row of rows) console.log(describeRow(row));
	if (option('--json')) writeJson(resolve(option('--json')), rows);
} else {
	const out = resolve(option('--out'));
	const { ops, places, blobs } = build();
	const trace = `${ops.map((op) => JSON.stringify(op)).join('\n')}\n`;
	mkdirSync(out, { recursive: true });
	writeFileSync(resolve(out, 'trace.jsonl'), trace);
	writeFileSync(resolve(out, 'blobs.bin'), blobs);
	const counts = { all: countCalls(ops), frame: countCalls(ops) };
	const meta = {
		canvas: { width: WIDTH, height: HEIGHT, format: 'rgba8unorm' },
		frames: 1,
		frameStart: 0,
		blobs: places,
		counts,
		needs: needsOf(ops),
		engine: engineBuild(),
		sha256: { trace: sha256(trace), blobs: sha256(blobs) },
		diagnostic: true,
	};
	writeFileSync(resolve(out, 'meta.json'), JSON.stringify(meta));
	console.log(
		`${ROWS.length} rows, ${ops.length} calls, ${blobs.length} bytes of texels, in ${out}`,
	);
}
