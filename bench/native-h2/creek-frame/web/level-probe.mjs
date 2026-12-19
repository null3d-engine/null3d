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
import { countCalls } from './counts.mjs';
import { needsOf } from './needs.mjs';
import { engineBuild, loadPng, option } from './page.mjs';

const [WIDTH, HEIGHT] = [960, 540];
const SIZE = 512;
const LEVELS = 10;
/** The columns that one level takes. The picture's width then covers six levels. */
const PER_LEVEL = 160;
/** Columns of one quad width share a level, so the derivatives inside a quad are exact. */
const STEP = 2;
const ROW = 18;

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
	...change,
});
const LEVEL = 'textureSampleLevel(map, filter_, uv, 0, level)';
const GRAD = 'textureSampleGrad(map, filter_, uv, 0, vec2f(rate, 0), vec2f(0, rate))';
const MIXED =
	'mix(textureSampleLevel(map, filter_, uv, 0, floor(level)), textureSampleLevel(map, filter_, uv, 0, floor(level) + 1), fract(level))';
const LEAF = 'etc2-rgba8unorm-srgb';
/** The cases, from the top of the picture to the bottom. */
export const ROWS = [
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
	row('control: the nearest mip filter', 'rgba8unorm', SAMPLE, { mip: 'nearest' }),
];

const shader = ({ read, uv, channel }) => `@group(0) @binding(0) var map: texture_2d_array<f32>;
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

	const views = new Map();
	for (const format of new Set(ROWS.map((each) => each.format))) {
		const size = [SIZE, SIZE, 1];
		const usage = 4 | 2;
		const texture = add('createTexture', { size, format, usage, mipLevelCount: LEVELS }, device);
		for (let level = 0; level < LEVELS; level++) {
			const block = BLOCK[format] ?? 4;
			const across = Math.ceil(Math.max(1, SIZE >> level) / block);
			const unit = SOLID[format](level % 2 === 1);
			const bytes = Buffer.alloc(unit.length * across * across, unit);
			const layout = { offset: 0, bytesPerRow: unit.length * across, rowsPerImage: across };
			const extent = [across * block, across * block, 1];
			ops.push([
				'writeTexture',
				{ texture: { $: texture }, mipLevel: level },
				blob(bytes),
				layout,
				extent,
			]);
		}
		views.set(format, add('createView', texture, { dimension: '2d-array' }));
	}
	const layout = add(
		'createBindGroupLayout',
		{
			entries: [
				{ binding: 0, visibility: 2, texture: { viewDimension: '2d-array' } },
				{ binding: 1, visibility: 2, sampler: { type: 'filtering' } },
			],
		},
		device,
	);
	const pipelineLayout = add('createPipelineLayout', { bindGroupLayouts: [{ $: layout }] }, device);
	const draws = ROWS.map((each) => {
		const address = each.address ?? 'repeat';
		const texel = each.texel ?? 'linear';
		const sampler = add(
			'createSampler',
			{
				addressModeU: address,
				addressModeV: address,
				magFilter: texel,
				minFilter: texel,
				mipmapFilter: each.mip ?? 'linear',
				lodMinClamp: 0,
				lodMaxClamp: 32,
				maxAnisotropy: each.anisotropy ?? 1,
			},
			device,
		);
		const module = { $: add('createShaderModule', { code: shader(each) }, device) };
		const pipeline = add(
			'createRenderPipeline',
			{
				layout: { $: pipelineLayout },
				vertex: { module, entryPoint: 'vs' },
				fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
				primitive: { topology: 'triangle-list' },
			},
			device,
		);
		const entries = [
			{ binding: 0, resource: { $: views.get(each.format) } },
			{ binding: 1, resource: { $: sampler } },
		];
		return { pipeline, group: add('createBindGroup', { layout: { $: layout }, entries }, device) };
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

/** A row follows the standard when no share is this far from an even blend. */
const EVEN = 0.05;
/** A row takes one level when its whole blend fits in this part of the way between two levels. */
const SNAP = 0.1;
const verdict = (apart, width) => ({
	verdict: apart <= EVEN ? 'blends evenly' : width <= SNAP ? 'takes one level' : 'blends in part',
});

/**
 * How one row blends: the share of the farther level at each fraction between two levels, as the
 * mean over the levels, and the part of the way over which the blend changes.
 */
export function readRows({ width, rgb }) {
	return ROWS.map(({ name }, i) => {
		const y = i * ROW + ROW / 2;
		const sums = new Array(PER_LEVEL / STEP).fill(0);
		const counts = sums.map(() => 0);
		for (let x = 0; x < PER_LEVEL * 5; x += STEP) {
			const level = Math.floor(x / PER_LEVEL);
			const value = rgb[(y * width + x) * 3] / 255;
			const at = (x % PER_LEVEL) / STEP;
			sums[at] += level % 2 ? 1 - value : value;
			counts[at]++;
		}
		const curve = sums.map((sum, at) => sum / counts[at]);
		const first = curve.findIndex((share) => share > 0.02);
		const last = curve.findIndex((share) => share > 0.98);
		const at = (index) => (index < 0 ? 1 : index / curve.length);
		const apart = Math.max(...curve.map((share, k) => Math.abs(share - k / curve.length)));
		return {
			name,
			...verdict(apart, at(last) - at(first)),
			apart,
			blendFrom: at(first),
			blendTo: at(last),
			curve,
		};
	});
}

const read = option('--read');
if (read) {
	const rows = readRows(loadPng(resolve(read)));
	for (const { name, verdict, apart, blendFrom, blendTo, curve } of rows) {
		const tenths = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => curve[k * 8].toFixed(2)).join(' ');
		console.log(
			`${name.padEnd(52)} ${verdict.padEnd(15)} apart ${apart.toFixed(2)}, from ${blendFrom.toFixed(2)} to ${blendTo.toFixed(2)} | ${tenths}`,
		);
	}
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
