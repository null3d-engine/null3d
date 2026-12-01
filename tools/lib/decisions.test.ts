import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRecords, recordFiles, recordList, userDocDecisionLinks } from './decisions';

const record = (id: string, title: string) =>
	`# ${id}: ${title}\n\nStatus: decided. Date: 2026-10-06.\n\nSummary: Keep the first\noption.\n\n## Question\n`;

describe('readRecords', () => {
	it('reads each record and sorts the records by number', () => {
		const { records, problems } = readRecords(
			new Map([
				['.dev/decisions/D-100-later.md', record('D-100', 'A later choice')],
				['.dev/decisions/D-07-job-workers.md', record('D-07', 'Job worker count')],
			]),
		);
		expect(problems).toEqual([]);
		expect(records.map((r) => r.id)).toEqual(['D-07', 'D-100']);
		expect(records[0]).toEqual({
			number: 7,
			id: 'D-07',
			title: 'Job worker count',
			path: '.dev/decisions/D-07-job-workers.md',
			status: 'decided. Date: 2026-10-06.',
			summary: 'Keep the first option.',
		});
	});

	it('reports a record without a matching title, a status or a summary', () => {
		const { problems } = readRecords(
			new Map([['.dev/decisions/D-08-depth.md', '# D-09: Depth\n\nThe status comes later.\n']]),
		);
		expect(problems).toEqual([
			'.dev/decisions/D-08-depth.md: start the record with the line "# D-08: <title>"',
			'.dev/decisions/D-08-depth.md: add a "Status:" paragraph under the title',
			'.dev/decisions/D-08-depth.md: add a "Summary:" paragraph under the status',
		]);
	});

	it('reports a file name without an ID', () => {
		const { records, problems } = readRecords(
			new Map([['.dev/decisions/Depth.md', record('D-08', 'Depth')]]),
		);
		expect(records).toEqual([]);
		expect(problems).toEqual([
			'.dev/decisions/Depth.md: name the file D-<number>-<short-name>.md, in lowercase',
		]);
	});

	it('reports a status that waits for a ruling or a review and says nothing of what is built', () => {
		const withStatus = (status: string) =>
			`# D-09: Depth\n\nStatus: ${status}\n\nSummary: Keep it.\n`;
		const problemsOf = (status: string) =>
			readRecords(new Map([['.dev/decisions/D-09-depth.md', withStatus(status)]])).problems;
		expect(problemsOf("decided by a helper, for the owner's review.")).toEqual([
			'.dev/decisions/D-09-depth.md: its status waits for a ruling or a review, so say what is built: "Built: ..." or "Not built yet"',
		]);
		expect(problemsOf('proposed on 1 October 2026.')).toHaveLength(1);
		expect(problemsOf("proposed, for the owner's ruling. Not built yet.")).toEqual([]);
		expect(problemsOf("decided by a helper, for the owner's review. Built: on main.")).toEqual([]);
		expect(problemsOf('proposed on 1 October; decided by its rule on 3 October.')).toEqual([]);
		expect(problemsOf('decided by the owner, as the recommendation proposed.')).toEqual([]);
	});

	it('reports two records that take the same number', () => {
		const { problems } = readRecords(
			new Map([
				['.dev/decisions/D-70-hot-reload.md', record('D-70', 'Hot reload')],
				['.dev/decisions/D-70-cascades.md', record('D-70', 'Cascades')],
			]),
		);
		expect(problems).toEqual([
			'.dev/decisions/D-70-cascades.md and .dev/decisions/D-70-hot-reload.md both take D-70: give one the next free number',
		]);
	});
});

describe('recordList', () => {
	it('gives each record its title, file, status and summary', () => {
		const { records } = readRecords(
			new Map([['.dev/decisions/D-07-job-workers.md', record('D-07', 'Job worker count')]]),
		);
		expect(recordList(records)).toBe(
			'D-07: Job worker count (.dev/decisions/D-07-job-workers.md)\n  Status: decided. Date: 2026-10-06.\n  Summary: Keep the first option.\n',
		);
	});
});

describe('userDocDecisionLinks', () => {
	it('reports a user-facing page that links or names a decision record', () => {
		const root = mkdtempSync(join(tmpdir(), 'decisions-'));
		try {
			mkdirSync(join(root, 'docs'));
			mkdirSync(join(root, 'packages', 'engine'), { recursive: true });
			mkdirSync(join(root, 'examples', 'addons', 'x'), { recursive: true });
			writeFileSync(join(root, 'README.md'), 'See [the ruling](../.dev/decisions/D-379-x.md).\n');
			writeFileSync(join(root, 'docs', 'guide.md'), 'A page of its own.\n');
			writeFileSync(join(root, 'packages', 'engine', 'README.md'), '```\n.dev/decisions\n```\n');
			writeFileSync(
				join(root, 'examples', 'addons', 'x', 'README.md'),
				'See [the ruling](../.dev/decisions/D-379-x.md).\n',
			);
			expect(userDocDecisionLinks(root)).toEqual([
				'README.md:1: a user-facing page never points at a decision record; state what a user needs here',
				'examples/addons/x/README.md:1: a user-facing page never points at a decision record; state what a user needs here',
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('finds none in this repository', () => {
		expect(userDocDecisionLinks(process.cwd())).toEqual([]);
	});
});

describe('the repository', () => {
	it('has a title, a status and a summary in every record, and no number twice', () => {
		const { records, problems } = readRecords(recordFiles(process.cwd()));
		expect(problems).toEqual([]);
		expect(records.length).toBeGreaterThan(0);
	});
});
