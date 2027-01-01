import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fixture } from '../../../tools/lib/fixture';
import { manifestRelativeTo } from '../../vite-plugin/src/start-files.ts';
import {
	parsePipelineListFile,
	recordedPipelineList,
	recordedSketchName,
	writePipelineLists,
} from './pipeline-lists.js';
import { parseRecordArgs } from './shaders/record.js';

const COMMAND = {
	op: 7,
	template: { key: 'material', place: 0 },
	operands: [0, 1, 2, 1, 0, 3, 0, 0],
};
const CONDITIONS = '["webgl2",0,"high"]';
const SKETCH = '0123abcd';

describe('the pipeline list file', () => {
	it('writes and reads lists by their conditions, joining equal commands once', () => {
		const file = join(fixture({ 'package.json': '{}' }), 'pipeline-lists.json');
		const first = writePipelineLists(file, [
			{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [COMMAND] } },
		]);
		expect(first).toEqual({ lists: 1, commands: 1, added: 1 });
		const again = writePipelineLists(file, [
			{
				sketch: SKETCH,
				conditions: CONDITIONS,
				list: { commands: [COMMAND, { ...COMMAND, operands: [1, 1, 2, 1, 0, 3, 0, 0] }] },
			},
		]);
		expect(again).toEqual({ lists: 1, commands: 2, added: 1 });
		const read = parsePipelineListFile(readFileSync(file, 'utf8'), file);
		expect(read.lists.find((entry) => entry.conditions === CONDITIONS)?.list.commands).toHaveLength(
			2,
		);
	});

	it('replaces the recorded lists alone with replace', () => {
		const file = join(fixture({ 'package.json': '{}' }), 'pipeline-lists.json');
		writePipelineLists(file, [
			{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [COMMAND] } },
		]);
		const other = { ...COMMAND, template: { key: 'other', place: 0 } };
		expect(
			writePipelineLists(
				file,
				[{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [other] } }],
				{
					replace: true,
				},
			),
		).toEqual({
			lists: 1,
			commands: 1,
			added: 1,
		});
		const read = parsePipelineListFile(readFileSync(file, 'utf8'), file);
		expect(
			read.lists.find((entry) => entry.conditions === CONDITIONS)?.list.commands[0]?.template,
		).toEqual({
			key: 'other',
			place: 0,
		});
	});

	it('keeps the late-code bits that the starts asked for, and refuses a value out of range', () => {
		const file = join(fixture({ 'package.json': '{}' }), 'pipeline-lists.json');
		writePipelineLists(file, [
			{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [COMMAND], lateCode: 1 } },
		]);
		expect(
			writePipelineLists(file, [
				{
					sketch: SKETCH,
					conditions: CONDITIONS,
					list: { commands: [COMMAND], lateCode: 96 },
				},
			]),
		).toEqual({ lists: 1, commands: 1, added: 0 });
		const read = parsePipelineListFile(readFileSync(file, 'utf8'), file);
		expect(read.lists[0]?.list).toEqual({ commands: [COMMAND], lateCode: 97 });
		writePipelineLists(
			file,
			[{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [COMMAND] } }],
			{ replace: true },
		);
		expect(parsePipelineListFile(readFileSync(file, 'utf8'), file).lists[0]?.list).toEqual({
			commands: [COMMAND],
		});
		for (const lateCode of [-1, 1.5, 0x100, 'one']) {
			const bad = JSON.stringify({
				version: 1,
				lists: [{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [], lateCode } }],
			});
			expect(() => parsePipelineListFile(bad, 'bad.json')).toThrow(/is not a pipeline list/);
		}
	});

	it('keeps the lists of two sketches apart under the same conditions', () => {
		const file = join(fixture({ 'package.json': '{}' }), 'pipeline-lists.json');
		const other = { ...COMMAND, template: 9 };
		const lists = [
			{ sketch: SKETCH, conditions: CONDITIONS, list: { commands: [COMMAND] } },
			{ sketch: '4567cdef', conditions: CONDITIONS, list: { commands: [other] } },
		];
		expect(writePipelineLists(file, lists)).toEqual({ lists: 2, commands: 2, added: 2 });
		expect(parsePipelineListFile(readFileSync(file, 'utf8'), file).lists).toEqual(lists);
	});

	it('names a sketch as the build names it, from the built page and from the dev server', () => {
		const built = manifestRelativeTo(
			{},
			'assets/early-core-a1.js',
			new Map([['assets/sketch-b2.js', 'src/my sketch.ts']]),
		).sketches as Record<string, string>;
		const name = built['./sketch-b2.js'] as string;
		expect(recordedSketchName(name)).toBe(name);
		expect(recordedSketchName('http://localhost:5173/src/my%20sketch.ts?level=2')).toBe(name);
		expect(
			recordedSketchName('http://localhost:5173/app/src/my%20sketch.ts', { base: '/app' }),
		).toBe(name);
	});

	it('names a sketch outside the served folder from that folder, and none where it is not known', () => {
		const root = '/work/my game/web';
		const { sketches } = manifestRelativeTo(
			{},
			'assets/early-core-a1.js',
			new Map([['assets/sketch-c3.js', relative(root, '/work/my game/shared/sketch.ts')]]),
		);
		const address = 'http://localhost:5173/app/@fs/work/my%20game/shared/sketch.ts';
		expect(recordedSketchName(address, { base: '/app/', root })).toBe(
			sketches?.['./sketch-c3.js'] as string,
		);
		expect(() => recordedSketchName(address, { base: '/app/' })).toThrow(/without --base/);
	});

	it('refuses a file that is not a pipeline list file', () => {
		expect(() => parsePipelineListFile('{}', 'bad.json')).toThrow(
			/bad\.json is not a pipeline list file/,
		);
		expect(() => parsePipelineListFile('{', 'bad.json')).toThrow(/bad\.json is not a JSON file/);
		const unnamed = { version: 1, lists: [{ conditions: CONDITIONS, list: { commands: [] } }] };
		expect(() => parsePipelineListFile(JSON.stringify(unnamed), 'bad.json')).toThrow(
			/bad\.json list 1 is not a pipeline list with its sketch and conditions/,
		);
	});

	it('reads the list that a page publishes with its words', async () => {
		const value = { sketch: SKETCH, conditions: CONDITIONS, list: { commands: [COMMAND] } };
		const global = globalThis as { __null3dPipelineList?: unknown };
		global.__null3dPipelineList = value;
		try {
			expect(await recordedPipelineList({ evaluate: async (fn) => fn() })).toEqual(value);
		} finally {
			delete global.__null3dPipelineList;
		}
	});

	it('takes --pipelines for the recorder', () => {
		expect(parseRecordArgs(['--pipelines', 'pipeline-lists.json']).pipelines).toBe(
			'pipeline-lists.json',
		);
		expect(parseRecordArgs([]).pipelines).toBeUndefined();
	});
});
