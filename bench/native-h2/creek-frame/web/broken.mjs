// Makes broken copies of a record, which every check of a run must refuse.
//
//   node bench/native-h2/creek-frame/web/broken.mjs [--record <folder>]   writes <folder>-broken-<name>
//
// Each entry of `breaks` gets the record's calls and gives the changed calls, with changed upload
// bytes where it needs them. `seen` says which result must refuse the copy.

import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { option, repo } from './page.mjs';

const isDraw = (op) => op[0].startsWith('draw');

/**
 * The main scene: its pass, and the positions of its draws. It has the most draws among the passes
 * whose color target has the size of the picture, which leaves out shadow maps and reflections.
 */
function sceneDraws({ ops, canvas }) {
	const made = (name) => new Map(ops.filter((op) => op[0] === name).map((op) => [op[1], op[2]]));
	const [textures, views] = [made('createTexture'), made('createView')];
	const hasPictureSize = ({ colorAttachments: [color] }) => {
		const size = color && textures.get(views.get(color.view.$))?.size;
		return size?.[0] === canvas.width && size[1] === canvas.height;
	};
	const passes = new Map();
	ops.forEach((op, i) => {
		if (op[0] === 'beginRenderPass' && hasPictureSize(op[3])) passes.set(op[1], []);
		if (isDraw(op)) passes.get(op[1])?.push(i);
	});
	return [...passes.entries()].sort((a, b) => b[1].length - a[1].length)[0];
}

/** An id that no object of the record has. */
const UNUSED = 10_000_000;

export const breaks = {
	'no-draws': { seen: 'picture', change: ({ ops }) => ({ ops: ops.filter((op) => !isDraw(op)) }) },
	'one-draw-fewer': {
		seen: 'counts',
		change: ({ ops, canvas }) => {
			const [, draws] = sceneDraws({ ops, canvas });
			const gone = draws[Math.floor(draws.length / 10)];
			return { ops: ops.filter((_, i) => i !== gone) };
		},
	},
	// The first value of the main scene's view matrix grows a little, so the camera's view widens.
	camera: {
		seen: 'picture',
		change: ({ ops, blobs, places, canvas }) => {
			const [pass] = sceneDraws({ ops, canvas });
			const [, , , group] = ops.find(
				(op) => op[0] === 'setBindGroup' && op[1] === pass && op[2] === 0,
			);
			const { entries } = ops.find((op) => op[0] === 'createBindGroup' && op[1] === group)[2];
			const frame = entries.find((entry) => entry.resource.buffer).resource.buffer.$;
			const write = ops.find((op) => op[0] === 'writeBuffer' && op[1] === frame);
			const changed = Buffer.from(blobs);
			const [at] = places[write[3]];
			changed.writeFloatLE(changed.readFloatLE(at) * 1.03, at);
			return { ops, blobs: changed };
		},
	},
	// The culling shader lists every visible instance as instance zero.
	culling: {
		seen: 'picture',
		change: ({ ops }) => {
			let broken = 0;
			const changed = ops.map((op) => {
				if (op[0] !== 'createShaderModule' || op[2].label !== 'cull') return op;
				const code = op[2].code.replace(
					/(\n\s*visible\[[^\n]*?\] = )([^;\n]+);/g,
					(_, to, value) => {
						broken++;
						return `${to}(${value}) * vec4<u32>(0u);`;
					},
				);
				return [op[0], op[1], { ...op[2], code }, ...op.slice(3)];
			});
			if (!broken) throw new Error('no write of a visible instance in the culling shader');
			return { ops: changed };
		},
	},
	'invalid-call': {
		seen: 'errors',
		change: ({ ops }) => {
			const at = ops.findIndex((op) => op[0] === 'createTexture');
			const [name, , texture, device] = ops[at];
			const invalid = [name, UNUSED, { ...texture, mipLevelCount: 99 }, device];
			return { ops: [...ops.slice(0, at), invalid, ...ops.slice(at)] };
		},
	},
	'broken-shader': {
		seen: 'errors',
		change: ({ ops }) => {
			const at = ops.findIndex((op) => op[0] === 'createShaderModule');
			const changed = [...ops];
			const [name, id, module, device] = ops[at];
			changed[at] = [name, id, { ...module, code: `${module.code}\nfn broken( {` }, device];
			return { ops: changed };
		},
	},
	'unknown-call': { seen: 'errors', change: ({ ops }) => ({ ops: [['noSuchCall', 1], ...ops] }) },
	'unknown-field': {
		seen: 'errors',
		change: ({ ops }) => {
			const at = ops.findIndex((op) => op[0] === 'createBuffer');
			const changed = [...ops];
			changed[at] = [...ops[at]];
			changed[at][2] = { ...ops[at][2], noSuchField: 1 };
			return { ops: changed };
		},
	},
};

/** Writes changed calls as a record. What did not change is a link to the record's own file. */
export function writeChanged(record, folder, { ops, blobs }) {
	rmSync(folder, { recursive: true, force: true });
	mkdirSync(folder, { recursive: true });
	writeFileSync(
		resolve(folder, 'trace.jsonl'),
		`${ops.map((op) => JSON.stringify(op)).join('\n')}\n`,
	);
	symlinkSync(resolve(record, 'meta.json'), resolve(folder, 'meta.json'));
	if (blobs) writeFileSync(resolve(folder, 'blobs.bin'), blobs);
	else symlinkSync(resolve(record, 'blobs.bin'), resolve(folder, 'blobs.bin'));
}

/** A record's calls, upload bytes with their places, and the size of its picture. */
export function readRecord(record) {
	const { blobs: places, canvas } = JSON.parse(readFileSync(resolve(record, 'meta.json'), 'utf8'));
	return {
		places,
		canvas,
		ops: readFileSync(resolve(record, 'trace.jsonl'), 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line)),
		blobs: readFileSync(resolve(record, 'blobs.bin')),
	};
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const record = resolve(option('--record', resolve(repo, 'target/native-h2/creek-frame/low')));
	const parts = readRecord(record);
	for (const [name, { change }] of Object.entries(breaks)) {
		writeChanged(record, `${record}-broken-${name}`, change(parts));
		console.log(`${record}-broken-${name}`);
	}
}
