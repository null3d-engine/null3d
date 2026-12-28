import { describe, expect, it } from 'bun:test';
import {
	type Api,
	findLines,
	fullRunOf,
	type Job,
	jobsOf,
	provesTree,
	type Run,
	runThatTested,
	TESTING_JOB,
	testerNamed,
	treeMarker,
} from './tested-tree.ts';

const TREE = 'a'.repeat(40);
const COMMIT = 'c'.repeat(40);
const OWN = 1;
const FORK = 2;
/** No wait between looks, and few of them. */
const FAST = { waitMs: 0, closing: 4, missing: 2 };

const run = (id: number, part: Partial<Run> = {}): Run => ({
	id,
	path: '.github/workflows/ci.yml',
	event: 'pull_request',
	status: 'completed',
	conclusion: 'success',
	repository: { id: OWN },
	head_repository: { id: OWN },
	...part,
});

const artifact = (id: number, part: Record<string, unknown> = {}) => ({
	name: treeMarker(TREE),
	expired: false,
	workflow_run: { id, repository_id: OWN, head_repository_id: OWN },
	...part,
});

/** An API that holds the artifacts and gives each run's states in turn, the last one for good. */
function fake(artifacts: unknown[], runs: Record<number, Run[]>): { api: Api; asked: string[] } {
	const asked: string[] = [];
	const api: Api = async (path) => {
		asked.push(path);
		if (path.startsWith('actions/artifacts?')) return { artifacts };
		const states = runs[Number(/^actions\/runs\/(\d+)$/.exec(path)?.[1])];
		if (!states) throw new Error(`HTTP 404 for ${path}`);
		return states.length > 1 ? states.shift() : states[0];
	};
	return { api, asked };
}

describe('the lookup of the run that tested a tree', () => {
	it("finds the pull request's run that passed and left the tree's artifact", async () => {
		const { api, asked } = fake([artifact(7)], { 7: [run(7)] });
		expect((await runThatTested(TREE, api, FAST))?.id).toBe(7);
		expect(asked[0]).toBe(`actions/artifacts?name=passed-tree-${TREE}&per_page=100`);
	});

	it('waits for a run that has left its artifact and is still closing', async () => {
		const closing = run(7, { status: 'in_progress', conclusion: null });
		const later = fake([artifact(7)], { 7: [closing, closing, run(7)] });
		expect((await runThatTested(TREE, later.api, FAST))?.id).toBe(7);
		// A run that never ends is a miss, after as many looks as the patience allows.
		const never = fake([artifact(7)], { 7: [closing] });
		expect(await runThatTested(TREE, never.api, FAST)).toBeUndefined();
		expect(never.asked.filter((path) => path.startsWith('actions/runs/'))).toHaveLength(4);
	});

	it('looks once more for an artifact that is not listed, and then gives up', async () => {
		const { api, asked } = fake([], {});
		expect(await runThatTested(TREE, api, FAST)).toBeUndefined();
		expect(asked).toHaveLength(2);
	});

	it('refuses an artifact that proves nothing', async () => {
		const refused: Record<string, [Record<string, unknown>, Partial<Run>]> = {
			expired: [{ expired: true }, {}],
			'another name': [{ name: `${treeMarker(TREE)}0` }, {}],
			'no run': [{ workflow_run: null }, {}],
			// A fork's run runs the fork's own workflow file, which can name an artifact as it likes.
			"a fork's artifact": [
				{ workflow_run: { id: 7, repository_id: OWN, head_repository_id: FORK } },
				{},
			],
			"a fork's run": [{}, { head_repository: { id: FORK } }],
			'a deleted fork': [{}, { head_repository: null }],
			'another workflow': [{}, { path: '.github/workflows/bench.yml' }],
			'another event': [{}, { event: 'workflow_dispatch' }],
			'a failed run': [{}, { conclusion: 'failure' }],
			'a cancelled run': [{}, { conclusion: 'cancelled' }],
		};
		for (const [why, [found, ran]] of Object.entries(refused)) {
			const { api } = fake([artifact(7, found)], { 7: [run(7, ran)] });
			expect(await runThatTested(TREE, api, FAST), why).toBeUndefined();
		}
		// Another run with the same tree still counts beside it.
		const { api } = fake([artifact(7), artifact(8)], {
			7: [run(7, { conclusion: 'failure' })],
			8: [run(8)],
		});
		expect((await runThatTested(TREE, api, FAST))?.id).toBe(8);
	});

	it('gives the full run after any fault', async () => {
		const found = fake([artifact(7)], { 7: [run(7)] });
		expect(await findLines(TREE, found.api, FAST)).toEqual(['tested=true', 'run=7']);
		const full = ['tested=false', 'run='];
		expect(await findLines(TREE, fake([], {}).api, FAST)).toEqual(full);
		// The run that the artifact names is gone, and the API fails.
		expect(await findLines(TREE, fake([artifact(7)], {}).api, FAST)).toEqual(full);
		expect(await findLines(TREE, async () => ({}), FAST)).toEqual(full);
		// A lookup with no tree asks nothing, since an empty name matches every artifact.
		const none = fake([artifact(7)], { 7: [run(7)] });
		for (const tree of ['', 'main', `${TREE}&name=x`])
			expect(await findLines(tree, none.api, FAST), tree).toEqual(full);
		expect(none.asked).toEqual([]);
	});

	it("counts a run of this repository's own pull request alone as proof", () => {
		expect(provesTree(run(7))).toBe(true);
		expect(provesTree(run(7, { repository: undefined, head_repository: undefined }))).toBe(false);
		expect(provesTree(run(7, { event: 'push' }))).toBe(false);
	});
});

describe('the full run of a commit', () => {
	const naming = (conclusion: string): Job => ({
		name: 'ci-passed',
		steps: [
			{ name: 'Every job passed', conclusion: 'success' },
			{ name: "The pull request's run 7 tested this tree", conclusion },
		],
	});
	/** The job that a run which tests its own tree passed. */
	const tested: Job = { name: TESTING_JOB, conclusion: 'success' };
	const main = (id: number, part: Partial<Run> = {}) =>
		run(id, { event: 'push', created_at: `2026-01-0${id}T00:00:00Z`, ...part });
	/** An API that lists the commit's runs, gives one run's jobs and knows run 7. */
	const listing =
		(runs: Run[], jobs: Job[] = [tested], tester: Run = run(7)): Api =>
		async (path) => {
			if (path.startsWith('actions/workflows/ci.yml/runs?')) {
				expect(path).toContain(`head_sha=${COMMIT}`);
				return { workflow_runs: runs };
			}
			if (path.includes('/jobs?')) return { total_count: jobs.length, jobs };
			if (path === 'actions/runs/7') return tester;
			throw new Error(`HTTP 404 for ${path}`);
		};

	it("reads the tester's number from the step that ran in ci-passed alone", () => {
		expect(testerNamed([{ name: 'build' }, naming('success')])).toBe(7);
		expect(testerNamed([naming('skipped')])).toBeUndefined();
		expect(testerNamed([{ ...naming('success'), name: 'build' }])).toBeUndefined();
		expect(testerNamed([])).toBeUndefined();
	});

	it('reads every page of a run with many jobs', async () => {
		const pages = [Array(50).fill({ name: 'a' }), [{ name: 'b' }]];
		const jobs = await jobsOf(1, async (path) => ({
			total_count: 51,
			jobs: pages[Number(/[?&]page=(\d+)$/.exec(path)?.[1]) - 1] ?? [],
		}));
		expect(jobs).toHaveLength(51);
		expect(jobs.at(-1)?.name).toBe('b');
	});

	it("takes main's run that tested everything, the scheduled run and a run started by hand", async () => {
		for (const event of ['push', 'schedule', 'workflow_dispatch']) {
			const found = await fullRunOf(
				COMMIT,
				listing([main(1, { event })], [tested, naming('skipped')]),
			);
			expect(found.run.id, event).toBe(1);
			expect(found.tester, event).toBeUndefined();
		}
	});

	it("follows main's run of a tested tree to the run that tested it, which must still stand", async () => {
		const jobs = [naming('success')];
		expect((await fullRunOf(COMMIT, listing([main(1)], jobs))).tester?.id).toBe(7);
		for (const part of [
			{ conclusion: 'failure' },
			{ status: 'in_progress', conclusion: null },
			{ head_repository: { id: FORK } },
		])
			await expect(fullRunOf(COMMIT, listing([main(1)], jobs, run(7, part)))).rejects.toThrow(
				'skipped its tests for those of run 7',
			);
	});

	it("refuses main's run that skipped its tests and names no run", async () => {
		for (const jobs of [
			[],
			[naming('skipped')],
			[{ name: TESTING_JOB, conclusion: 'skipped' }, naming('skipped')],
		])
			await expect(fullRunOf(COMMIT, listing([main(1)], jobs))).rejects.toThrow('names no run');
	});

	it('lets the newest run that was not cancelled decide, and counts no pull request run', async () => {
		const failed = main(2, { conclusion: 'failure' });
		await expect(fullRunOf(COMMIT, listing([main(1), failed]))).rejects.toThrow(
			'concluded "failure"',
		);
		expect((await fullRunOf(COMMIT, listing([failed, main(3)]))).run.id).toBe(3);
		const cancelled = main(4, { conclusion: 'cancelled' });
		expect((await fullRunOf(COMMIT, listing([cancelled, main(3)]))).run.id).toBe(3);
		const going = main(5, { status: 'in_progress', conclusion: null });
		await expect(fullRunOf(COMMIT, listing([going, main(3)]))).rejects.toThrow('"in_progress"');
		for (const runs of [[], [cancelled], [main(1, { event: 'pull_request' })]])
			await expect(fullRunOf(COMMIT, listing(runs))).rejects.toThrow('is none');
	});
});
