// Checks every commit in a range that main keeps, so a commit made with --no-verify cannot skip the
// commit gates: that each subject reads well as a line of the release notes, the acknowledgement
// trailers, that each Size-Growth trailer names a file and gives a reason, that a branch that
// changes how the GPU draws records its GPU check, that one that remakes SwiftShader references
// remakes the real-GPU ones or says why not, and that one that remakes a demo's pictures remakes
// its script's pictures or says why not. CI's commit check runs it over each pull request, and a
// branch runs it before it opens or updates one:
//   bun tools/hooks/check-trailers.ts origin/main..HEAD
import { execFileSync } from 'node:child_process';
import { checkSubject } from '../lib/docs-style';
import { DOCS_ACK_RULE } from './check-docs-ack';
import { type CommitWithFiles, gpuCheckProblem } from './check-gpu-ack';
import { LIMITS_ACK_RULE } from './check-limits-ack';
import { macReferencesProblem } from './check-mac-references';
import { screenshotsProblem } from './check-screenshots-ack';
import { scriptReferencesProblem } from './check-script-references';
import { sizeGrowthProblems } from './check-size-growth';
import { SKILLS_ACK_RULE } from './check-skills-ack';
import { checkAck, trailers } from './commit-ack';

const RULES = [DOCS_ACK_RULE, SKILLS_ACK_RULE, LIMITS_ACK_RULE];

/**
 * How much a `git log` of the pull request's range may print. The default of one mebibyte is lost
 * once the range holds a night's worth of commits with their evidence in the messages, and the read
 * then fails with ENOBUFS rather than a verdict on the range.
 */
const BUFFER = 64 * 1024 * 1024;

const git = (...args: string[]) =>
	execFileSync('git', args, { encoding: 'utf8', maxBuffer: BUFFER });

/** A commit that main's squash of a pull request keeps. */
export interface KeptCommit {
	sha: string;
	/** The author time, in ISO 8601. */
	authoredAt: string;
	message: string;
}

/**
 * The commits of a range that main's squash of a pull request keeps, newest first: every commit but
 * the merge commits. The squash writes the messages of the commits it keeps into main's commit and
 * drops the merge commits' messages, so a trailer counts only on a kept commit. A trailer on a merge
 * commit would pass a pull request's checks and then be gone on main.
 */
export function keptCommits(range: string, cwd?: string): KeptCommit[] {
	const log = execFileSync('git', ['log', '--no-merges', '--format=%H%x1f%aI%x1f%B%x1e', range], {
		cwd,
		encoding: 'utf8',
		maxBuffer: BUFFER,
	});
	return log
		.split('\x1e')
		.map((entry) => entry.trim().split('\x1f'))
		.filter(([sha]) => sha)
		.map(([sha = '', authoredAt = '', message = '']) => ({
			sha,
			authoredAt,
			message: squashedMessage(message),
		}));
}

/**
 * The kept commits of each pull request that a squash merge in the list merged, read from the pull
 * request's head on origin, without the commits that the base already holds. GitHub writes a squash's
 * message when the pull request's auto-merge is armed, so the message of a commit pushed after that
 * never reaches main, and its trailers would pass the pull request's checks and then be gone from
 * main. A pull request whose head cannot be fetched adds nothing.
 */
export function pullRequestCommits(
	commits: readonly KeptCommit[],
	base: string,
	cwd?: string,
): KeptCommit[] {
	const pulls = new Set(
		commits.flatMap(({ message }) => {
			const number = SQUASH_SUBJECT.exec(message.split('\n', 1)[0] ?? '')?.[1];
			return number ? [number] : [];
		}),
	);
	return [...pulls].flatMap((number) => {
		const ref = `refs/remotes/origin/pull/${number}`;
		try {
			execFileSync(
				'git',
				['fetch', '--quiet', '--no-tags', 'origin', `+refs/pull/${number}/head:${ref}`],
				{ cwd, stdio: 'ignore' },
			);
			return keptCommits(`${base}..${ref}`, cwd);
		} catch {
			console.warn(
				`could not fetch pull request #${number}, so its own commits' trailers are not read`,
			);
			return [];
		}
	});
}

/** The subject that GitHub gives a squash merge: the title, then the pull request's number. */
const SQUASH_SUBJECT = /\s\(#(\d+)\)$/;
/** The paragraph of co-authors that GitHub adds at the end of a squash merge's message. */
const CO_AUTHORS = /\n\n(?:Co-authored-by:[^\n]*(?:\n|$))+$/i;
/** A line of a squash merge's body that starts one squashed commit's message: `* <subject>`. */
const SQUASHED_SUBJECT = /^\* (?:[a-z]+(?:\([^)\n]*\))?!?: |Merge |Revert )/;

/**
 * A squash merge's message with the trailers of every commit it squashed in one final block. GitHub
 * writes the pull request's title with its number, then each commit's message under a `* ` line, then
 * a paragraph of co-authors. Git reads only the last block of a message as its trailers, so each
 * commit's trailers sit in the body, where no check would find them. Any other message comes back as
 * it is, so a pull request's own commits are read as their authors wrote them.
 */
export function squashedMessage(message: string): string {
	const text = message.trimEnd();
	const [subject = '', ...body] = text.split('\n');
	if (!SQUASH_SUBJECT.test(subject)) return message;
	const lines = text.replace(CO_AUTHORS, '').split('\n').slice(1);
	const starts = lines.flatMap((line, at) =>
		SQUASHED_SUBJECT.test(line) && (at === 0 || (lines[at - 1] ?? '').trim() === '') ? [at] : [],
	);
	// A pull request of one commit squashes into that commit's own message, under the new subject.
	const parts =
		starts.length === 0
			? [[subject, ...lines].join('\n')]
			: starts.map((start, n) =>
					[(lines[start] ?? '').slice(2), ...lines.slice(start + 1, starts[n + 1])].join('\n'),
				);
	const found = parts.flatMap((part) => trailers(part).map(({ key, value }) => `${key}: ${value}`));
	if (body.length === 0 || found.length === 0) return message;
	return `${subject}\n\n${found.join('\n')}\n`;
}

function main(): void {
	const range = process.argv[2];
	if (!range) {
		console.error('usage: bun tools/hooks/check-trailers.ts <base>..<head>');
		process.exit(2);
	}
	const failures: string[] = [];
	const commits: CommitWithFiles[] = [];
	for (const { sha, authoredAt, message } of keptCommits(range)) {
		const files = git('diff-tree', '--no-commit-id', '--name-only', '-r', sha)
			.split('\n')
			.filter(Boolean);
		commits.push({ sha, message, files, authoredAt });
		const commit = `${sha.slice(0, 8)} ${message.split('\n')[0]}`;
		for (const rule of RULES) {
			const result = checkAck(message, files, rule, authoredAt);
			if (!result.ok) failures.push(`${commit}: ${result.error}`);
		}
		for (const problem of sizeGrowthProblems(message, undefined, authoredAt))
			failures.push(`${commit}: ${problem}`);
		for (const finding of checkSubject(message.split('\n')[0] ?? ''))
			if (finding.severity === 'error') failures.push(`${commit}: ${finding.message}`);
	}
	for (const problem of [
		gpuCheckProblem(commits),
		macReferencesProblem(commits),
		scriptReferencesProblem(commits),
		screenshotsProblem(commits),
	])
		if (problem) failures.push(problem);
	if (failures.length === 0) {
		console.log(`trailers OK in ${range}`);
		return;
	}
	for (const f of failures) console.error(f);
	console.error(
		'\nAmend or reword these commits to add or fix the trailers (AGENTS.md, "Commit gates").',
	);
	process.exit(1);
}

if (import.meta.main) main();
