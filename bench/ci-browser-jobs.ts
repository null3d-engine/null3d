// Prints the jobs of the gate commit's CI run, for the gate's software-renderer picture step. That
// step judges the image test manifest as CI drew it on Linux SwiftShader, which is the authority
// for those pictures, rather than drawing them again on a Mac. The gate counts a run of a push to
// main, main's scheduled run or one started by hand, as its workflows step does: a pull request's
// run judges GitHub's merge rather than the branch's own commit. A push's run skips the browser jobs
// when a pull request's run passed on the same tree, and names that run, whose jobs this prints
// instead. From the repository root:
//   bun bench/ci-browser-jobs.ts <commit>
// It needs the GitHub CLI with access to the repository. The output is one JSON object, which
// `browserPictures` in bench/lib/gate.ts judges: the counted run, or null, the pull request's run
// that tested its tree when there is one, and the jobs.
import { execFileSync } from 'node:child_process';
import { repositoryEnv } from '../tools/lib/git-env.ts';
import { type Job, provesTree, type Run, testerNamed } from '../tools/lib/tested-tree.ts';
import {
	countedRun,
	GATE_WORKFLOWS,
	REPOSITORY,
	type WorkflowJob,
	type WorkflowRun,
	wholeCommit,
} from './lib/gate.ts';

const commit = process.argv[2];
if (!commit) {
	console.error('usage: bun bench/ci-browser-jobs.ts <commit>');
	process.exit(2);
}

const sha = wholeCommit(commit, (args) =>
	execFileSync('git', args, { encoding: 'utf8', env: repositoryEnv() }),
);
if (sha === null) {
	console.error(`ci-browser-jobs: ${commit} is not a commit of this repository`);
	process.exit(2);
}

const gh = (...args: string[]) =>
	execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const runs = JSON.parse(
	gh(
		'run',
		'list',
		'--repo',
		REPOSITORY,
		'--commit',
		sha,
		'--workflow',
		'ci.yml',
		'--json',
		'databaseId,workflowName,event,headBranch,status,conclusion',
	),
) as WorkflowRun[];
const workflow = GATE_WORKFLOWS.find(({ name }) => name === 'CI');
if (!workflow) throw new Error('the gate lists no CI workflow');
const run = countedRun(runs, workflow);
if (!run) {
	console.log(JSON.stringify({ run: null, jobs: [] }));
	process.exit(0);
}
const jobsOf = (id: number) =>
	(
		JSON.parse(gh('run', 'view', String(id), '--repo', REPOSITORY, '--json', 'jobs')) as {
			jobs: (WorkflowJob & Job)[];
		}
	).jobs;
const own = jobsOf(run.databaseId);
const testedBy = run.event === 'push' ? testerNamed(own) : undefined;
if (testedBy !== undefined) {
	const tester = JSON.parse(gh('api', `repos/${REPOSITORY}/actions/runs/${testedBy}`)) as Run;
	if (!provesTree(tester))
		throw new Error(`run ${testedBy} no longer proves the tree that run ${run.databaseId} skipped`);
}
const jobs = (testedBy === undefined ? own : jobsOf(testedBy)).map(
	({ name, status, conclusion }) => ({ name, status, conclusion }),
);
console.log(JSON.stringify({ run, testedBy, jobs }));
