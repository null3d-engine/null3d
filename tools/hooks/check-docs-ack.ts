// Commit-msg guard: a commit that changes engine code, a package's source, the skills, or the
// repository's own tools, benchmarks, test runner or commands must carry a `Docs-Checked:` trailer,
// the record that the docs describing the change were re-read (AGENTS.md, "Commit gates").
// Generated pages cannot drift; hand-written pages can, and this trailer is the only record that
// someone checked them.
import {
	type AckRule,
	bearingFiles,
	checkAck,
	rulePatterns,
	runAckHook,
	summarizeBearing,
} from './commit-ack';

export { effectiveMessage, isExemptCommit } from './commit-ack';

/** Paths whose changes carry documentation obligations: the engine, its packages and the skills. */
export const DOC_BEARING_PATTERNS: RegExp[] = [
	/^crates\/[^/]+\/src\//,
	/^packages\/[^/]+\/src\//,
	/^packages\/[^/]+\/bin\//,
	/^skills\//,
];

/**
 * Paths added later: the tools, benchmarks, test runner and commands that AGENTS.md and the README
 * describe. Docs, tests and CI settings stay absent.
 */
export const TOOL_BEARING_PATTERNS: RegExp[] = [
	/^tools\/(?!.*\.test\.ts$)/,
	/^bench\/(?!tests\/)(?!.*\.test\.ts$)/,
	/^tests\/real-browsers\.ts$/,
	/^tests\/lib\/(?!.*\.test\.ts$)/,
	/^package\.json$/,
];

/** The subject of a commit that makes the engine faster, smaller or lighter on memory. */
const PERFORMANCE_COMMIT = /^perf(\([^)]*\))?!?:/;

export const DOCS_ACK_RULE: AckRule = {
	trailer: 'Docs-Checked',
	patterns: DOC_BEARING_PATTERNS,
	added: [{ since: '2026-09-28T09:00:00+08:00', patterns: TOOL_BEARING_PATTERNS }],
	missingMessage: (bearing) =>
		`This commit changes code, skills or tools (${summarizeBearing(bearing)}) but has no ` +
		'Docs-Checked: trailer. The docs pass covers docs/, the README and AGENTS.md.',
	emptyMessage: (value) =>
		`Docs-Checked value "${value}" acknowledges nothing: name the pages you updated or re-read, or say why no page applies.`,
	asks: {
		since: '2026-12-23T16:30:00Z',
		problem: (message, values) =>
			PERFORMANCE_COMMIT.test(message) && !values.some((value) => /\bdocs\/\S+\.md/.test(value))
				? 'A perf commit names a page of docs/ in Docs-Checked: the performance advice that it changes, ' +
					'such as docs/guides/performance.md, or the page you re-read that still holds (hard rule 46).'
				: undefined,
	},
	guidance: [
		'Every code commit records the docs pass (AGENTS.md, "Commit gates"). Re-read the pages that',
		'describe what you changed: check that they are accurate, that each page status is right,',
		'and that they speak only to developers who use the engine, with no milestones, internal',
		'plans or build history. Run the humanizer on any prose you changed. Then add a trailer, for',
		'example:\n',
		'  Docs-Checked: updated docs/concepts/handles.md for the new generation bits',
		'  Docs-Checked: re-read docs/concepts/architecture.md; it still matches',
		'  Docs-Checked: internal refactor; no documented behavior changed',
		'  Docs-Checked: updated docs/guides/performance.md with the new draw figures',
	],
};

export function docBearingFiles(changedFiles: string[]): string[] {
	return bearingFiles(changedFiles, rulePatterns(DOCS_ACK_RULE));
}

export function checkCommitMessage(
	rawMessage: string,
	changedFiles: string[],
): { ok: boolean; error?: string } {
	return checkAck(rawMessage, changedFiles, DOCS_ACK_RULE);
}

if (import.meta.main) runAckHook(DOCS_ACK_RULE, 'check-docs-ack.ts');
