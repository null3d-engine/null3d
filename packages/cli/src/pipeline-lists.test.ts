import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from '../../../tools/lib/fixture';
import {
	parsePipelineListFile,
	recordedPipelineList,
	writePipelineLists,
} from './pipeline-lists.js';
import { parseRecordArgs } from './shaders/record.js';

const COMMAND = {
	op: 7,
	template: { key: 'material', place: 0 },
	operands: [0, 1, 2, 1, 0, 3, 0, 0],
};
const CONDITIONS = '["webgl2",0,"high",null]';

describe('the pipeline list file', () => {
	it('writes and reads lists by their conditions, joining equal commands once', () => {
		const file = join(fixture({ 'package.json': '{}' }), 'pipeline-lists.json');
		const first = writePipelineLists(file, [
			{ conditions: CONDITIONS, list: { commands: [COMMAND] } },
		]);
		expect(first).toEqual({ lists: 1, commands: 1, added: 1 });
		const again = writePipelineLists(file, [
			{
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
		writePipelineLists(file, [{ conditions: CONDITIONS, list: { commands: [COMMAND] } }]);
		const other = { ...COMMAND, template: { key: 'other', place: 0 } };
		expect(
			writePipelineLists(file, [{ conditions: CONDITIONS, list: { commands: [other] } }], {
				replace: true,
			}),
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

	it('refuses a file that is not a pipeline list file', () => {
		expect(() => parsePipelineListFile('{}', 'bad.json')).toThrow(
			/bad\.json is not a pipeline list file/,
		);
		expect(() => parsePipelineListFile('{', 'bad.json')).toThrow(/bad\.json is not a JSON file/);
	});

	it('reads the list that a page publishes with its words', async () => {
		const value = { sketch: 'sketch.js', conditions: CONDITIONS, list: { commands: [COMMAND] } };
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
