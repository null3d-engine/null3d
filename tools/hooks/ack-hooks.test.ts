import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	checkCommitMessage as checkDocs,
	DOCS_ACK_RULE,
	docBearingFiles,
	effectiveMessage,
	isExemptCommit,
} from './check-docs-ack';
import { audienceOf, isStyleChecked, keepsDates, subjectOf } from './check-docs-style';
import { gpuBearingFiles, gpuCheckProblem } from './check-gpu-ack';
import { macReferencesProblem, unmatchedSwiftShaderReferences } from './check-mac-references';
import { touchesRust } from './check-rust';
import { scriptReferencesProblem } from './check-script-references';
import { explainedFiles, growthReason, namesFile, sizeGrowthProblems } from './check-size-growth';
import { checkCommitMessage as checkSkills, skillBearingFiles } from './check-skills-ack';
import { keptCommits, pullRequestCommits, squashedMessage } from './check-trailers';
import {
	checkAck,
	findAckValue,
	findAckValues,
	readsTrailerBlock,
	TRAILER_BLOCK_SINCE,
	trailers,
} from './commit-ack';

describe('docBearingFiles', () => {
	it('flags engine code, package source and binaries, skills, tools, benchmarks and commands', () => {
		const files = [
			'crates/null3d-core/src/handles.rs',
			'packages/engine/src/scene.ts',
			'packages/cli/bin/null3d.js',
			'skills/null3d-develop/SKILL.md',
			'tools/gen-docs.ts',
			'tools/hooks/check-docs-ack.ts',
			'bench/allocation.ts',
			'bench/pages/scene-code/harness.ts',
			'tests/real-browsers.ts',
			'tests/lib/plans.ts',
			'package.json',
		];
		expect(docBearingFiles(files)).toEqual(files);
	});

	it('exempts docs, tests, test pages, CI settings and root prose', () => {
		expect(
			docBearingFiles([
				'docs/concepts/handles.md',
				'crates/null3d-core/tests/handles.rs',
				'packages/engine/test/scene.test.ts',
				'tools/hooks/ack-hooks.test.ts',
				'bench/lib/report.test.ts',
				'bench/tests/pages.spec.ts',
				'tests/lib/runs.test.ts',
				'tests/image/uploads.spec.ts',
				'tests/pages/uploads.ts',
				'packages/engine/package.json',
				'.github/workflows/ci.yml',
				'README.md',
				'AGENTS.md',
			]),
		).toEqual([]);
	});
});

describe('rules that gained paths later', () => {
	it('judge a commit by the paths the rule covered when it was authored', () => {
		const message = 'feat(bench): add a check\n\nTask: M0-C3';
		const files = ['bench/allocation.ts'];
		expect(checkAck(message, files, DOCS_ACK_RULE, '2026-09-27T23:00:00+08:00').ok).toBe(true);
		expect(checkAck(message, files, DOCS_ACK_RULE, '2026-09-28T09:30:00+08:00').ok).toBe(false);
		expect(checkAck(message, files, DOCS_ACK_RULE).ok).toBe(false);
		expect(
			checkAck(message, ['packages/engine/src/index.ts'], DOCS_ACK_RULE, '2026-01-01').ok,
		).toBe(false);
	});
});

describe('the trailer block dateline', () => {
	const files = ['packages/engine/src/scene.ts'];
	const before = '2026-11-02T14:00:00+08:00';
	const after = '2026-11-02T16:00:00+08:00';
	// A footer in the middle of the body: the older reading finds it, the block reading does not.
	const midBody =
		'feat(x): add thing\n\nDocs-Checked: re-read docs/a.md\n\nAnd a closing paragraph of prose.';
	const proper =
		'feat(x): add thing\n\nWhy it changed.\n\nDocs-Checked: re-read docs/a.md\nTask: none';

	it('reads a commit authored before the dateline the older way', () => {
		expect(Date.parse(TRAILER_BLOCK_SINCE)).toBeGreaterThan(Date.parse(before));
		expect(readsTrailerBlock(before)).toBe(false);
		expect(checkAck(midBody, files, DOCS_ACK_RULE, before).ok).toBe(true);
	});

	it('holds the same message to the trailer block after the dateline', () => {
		expect(readsTrailerBlock(after)).toBe(true);
		const result = checkAck(midBody, files, DOCS_ACK_RULE, after);
		expect(result.ok).toBe(false);
		expect(result.error).toContain('no Docs-Checked: trailer');
	});

	it('holds a commit being made now to the trailer block', () => {
		expect(readsTrailerBlock()).toBe(true);
		expect(checkAck(midBody, files, DOCS_ACK_RULE).ok).toBe(false);
	});

	it('passes a proper block on either side of the dateline', () => {
		expect(checkAck(proper, files, DOCS_ACK_RULE, before).ok).toBe(true);
		expect(checkAck(proper, files, DOCS_ACK_RULE, after).ok).toBe(true);
	});

	it('finds an old GPU check that the block reading cannot see', () => {
		const message =
			'feat(x): draw it\n\nGPU-Checked: s4 medium 4.1 to 4.2 ms on a Mac\n\nAnd a closing line.';
		const commit = { sha: 'a'.repeat(40), message, files: ['packages/engine/src/render/draw.ts'] };
		expect(gpuCheckProblem([{ ...commit, authoredAt: before }])).toBeNull();
		expect(gpuCheckProblem([{ ...commit, authoredAt: after }])).not.toBeNull();
	});
});

describe('skillBearingFiles', () => {
	it('flags the public API, the shader library, the mapping and the skills', () => {
		const files = [
			'packages/engine/src/scene.ts',
			'crates/null3d-shaders/wgsl/noise.wgsl',
			'docs/data/threejs-mapping.json',
			'skills/null3d-port-threejs/references/materials.md',
		];
		expect(skillBearingFiles(files)).toEqual(files);
		expect(skillBearingFiles(['crates/null3d-core/src/handles.rs', 'docs/api/scene.md'])).toEqual(
			[],
		);
	});
});

describe('message parsing', () => {
	it('strips comment lines and everything below the scissors line', () => {
		const raw = [
			'feat: add thing',
			'',
			'# Please enter the commit message',
			'body line',
			'# ------------------------ >8 ------------------------',
			'diff --git a/x b/x',
		].join('\n');
		const msg = effectiveMessage(raw);
		expect(msg).toContain('body line');
		expect(msg).not.toContain('Please enter');
		expect(msg).not.toContain('diff --git');
	});

	it('exempts merge, revert and fixup commits', () => {
		expect(isExemptCommit('Merge branch main into feature')).toBe(true);
		expect(isExemptCommit('Revert "feat: add thing"')).toBe(true);
		expect(isExemptCommit('fixup! feat: add thing')).toBe(true);
		expect(isExemptCommit('feat: add thing')).toBe(false);
	});

	it('finds a trailer case-insensitively and trims it', () => {
		expect(findAckValue('feat: x\n\ndocs-checked:  updated docs/a.md  ', 'Docs-Checked')).toBe(
			'updated docs/a.md',
		);
		expect(findAckValue('feat: x\n\nbody', 'Docs-Checked')).toBeNull();
	});

	it('reads a trailer from a footer block at the end of the message', () => {
		const message =
			'feat(x): add thing\n\nThe body says why.\n\nDocs-Checked: re-read docs/a.md\nTask: none';
		expect(findAckValues(message, 'Docs-Checked')).toEqual(['re-read docs/a.md']);
	});

	it('ignores a key in the middle of the body when no footer block follows', () => {
		const message =
			'feat(x): add thing\n\nDocs-Checked: re-read docs/a.md\n\nAnd a closing paragraph of prose.';
		expect(findAckValues(message, 'Docs-Checked')).toEqual([]);
	});

	it('drops the block when a continuation line starts without whitespace', () => {
		const message =
			'feat(x): add thing\n\nDocs-Checked: re-read docs/a.md\nsee also docs/b.md\nTask: none';
		expect(findAckValues(message, 'Docs-Checked')).toEqual([]);
		expect(findAckValues(message, 'Task')).toEqual([]);
	});

	it('unfolds a continuation line that starts with whitespace into the value', () => {
		const message =
			'feat(x): add thing\n\nDocs-Checked: re-read docs/a.md\n  and docs/b.md\nTask: none';
		expect(findAckValues(message, 'Docs-Checked')).toEqual(['re-read docs/a.md and docs/b.md']);
	});

	it('finds every trailer of the block, in order', () => {
		const message =
			'feat(x): add thing\n\nWhy it changed.\n\nDocs-Checked: re-read docs/a.md\nsize-growth:  first \nSize-Growth: second\nTask: none';
		expect(findAckValues(message, 'Size-Growth')).toEqual(['first', 'second']);
		expect(findAckValues(message, 'Task')).toEqual(['none']);
		expect(findAckValues('feat: x', 'Size-Growth')).toEqual([]);
	});

	it('reads no trailer block when the subject stands alone', () => {
		expect(findAckValues('feat: x\nTask: none', 'Task')).toEqual([]);
		expect(findAckValues('Task: none', 'Task')).toEqual([]);
	});

	it('ignores everything below a divider line', () => {
		const message = 'feat(x): add thing\n\nWhy it changed.\n\n---\nTask: none';
		expect(findAckValues(message, 'Task')).toEqual([]);
	});
});

describe('the Size-Growth trailer', () => {
	const files = [
		'js/page.js',
		'js/page-renderer.js',
		'threaded/null3d_bg-webgpu.wasm',
		'single/null3d_bg-webgpu.wasm',
	];

	it('names a file only by its whole name', () => {
		expect(namesFile('js/page.js +3%, the input ring', 'js/page.js')).toBe(true);
		expect(namesFile('the page (`js/page.js`).', 'js/page.js')).toBe(true);
		expect(namesFile('js/page-renderer.js grew', 'js/page.js')).toBe(false);
		expect(namesFile('js/page.jsx grew', 'js/page.js')).toBe(false);
		expect(namesFile('js/page.js.map grew', 'js/page.js')).toBe(false);
		expect(namesFile('xjs/page.js grew', 'js/page.js')).toBe(false);
	});

	it('finds the reason in what is left without the names and the figures', () => {
		expect(growthReason('js/page.js +3.6% (13,709 to 14,203 bytes)', ['js/page.js'])).toBe('to');
		expect(growthReason('js/page.js +3.6%, the input ring and its key table', ['js/page.js'])).toBe(
			'the input ring and its key table',
		);
	});

	it('accepts trailers that name files and give a reason, and messages without one', () => {
		const ring = 'feat: x\n\nSize-Growth: js/page.js +3.1%, the input ring and its key table';
		expect(sizeGrowthProblems(ring, files)).toEqual([]);
		const both =
			'feat: x\n\nsize-growth: threaded/null3d_bg-webgpu.wasm and single/null3d_bg-webgpu.wasm +6%, meshes from arrays';
		expect(sizeGrowthProblems(both, files)).toEqual([]);
		expect(sizeGrowthProblems('feat: x\n\nDocs-Checked: re-read docs/api/scene.md', files)).toEqual(
			[],
		);
	});

	it('accepts a trailer from an earlier commit that names a part the report no longer measures', () => {
		const retired =
			'feat: x\n\nSize-Growth: js/page-worker-start.js +20.5%, worker constructors now use the literal-address worker service';
		expect(sizeGrowthProblems(retired)).toEqual([]);
	});

	it('accepts the shader files of features that load on first use, which the manifest names', () => {
		const lines =
			'feat: x\n\nSize-Growth: js/shaders-lines-wgsl.js and js/shaders-lines-glsl-draw-index.js new, the line templates';
		expect(sizeGrowthProblems(lines, files)).toEqual([]);
		const start = 'feat: x\n\nSize-Growth: js/shaders-made-up.js +3%, nothing';
		expect(sizeGrowthProblems(start, files)).toEqual([
			'Size-Growth value "js/shaders-made-up.js +3%, nothing" names no file that the size report measures. If the commit grows no measured file, leave the trailer out. If it grows one, name that file as the size report prints it.',
		]);
	});

	it('rejects a trailer that names no reported file, or gives no reason', () => {
		expect(sizeGrowthProblems('feat: x\n\nSize-Growth: the core grew for meshes', files)).toEqual([
			'Size-Growth value "the core grew for meshes" names no file that the size report measures. If the commit grows no measured file, leave the trailer out. If it grows one, name that file as the size report prints it.',
		]);
		expect(sizeGrowthProblems('feat: x\n\nSize-Growth: none', files)).toEqual([
			'Size-Growth value "none" names no file that the size report measures. If the commit grows no measured file, leave the trailer out. If it grows one, name that file as the size report prints it.',
		]);
		expect(
			sizeGrowthProblems('feat: x\n\nSize-Growth: page.js grew for the ring', files)[0],
		).toContain('name that file as the size report prints it');
		expect(
			sizeGrowthProblems('feat: x\n\nSize-Growth: js/page.js +3.6% (13,709 bytes)', files),
		).toEqual([
			'Size-Growth value "js/page.js +3.6% (13,709 bytes)" gives no reason for the growth.',
		]);
		expect(sizeGrowthProblems('Revert "feat: x"\n\nSize-Growth: yes', files)).toEqual([]);
	});

	it('finds the first commit whose trailer explains each file', () => {
		const commits = [
			{ sha: 'c1', message: 'feat: a\n\nSize-Growth: js/page.js +3%' },
			{
				sha: 'c2',
				message:
					'feat: b\n\nSize-Growth: js/page.js +3.1%, the input ring and its key table\nSize-Growth: threaded/null3d_bg-webgpu.wasm, meshes from arrays',
			},
			{
				sha: 'c3',
				message: 'chore: c\n\nSize-Growth: js/page.js and js/page-renderer.js, the vertex formats',
			},
		];
		expect(explainedFiles(commits, files)).toEqual(
			new Map([
				['js/page.js', 'c2'],
				['threaded/null3d_bg-webgpu.wasm', 'c2'],
				['js/page-renderer.js', 'c3'],
			]),
		);
	});
});

describe('the two rules', () => {
	const code = ['packages/engine/src/scene.ts'];

	it('reject a code commit with no trailer, and bare values', () => {
		expect(checkDocs('feat: add setScale', code).ok).toBe(false);
		expect(checkSkills('feat: add setScale', code).ok).toBe(false);
		for (const value of ['yes', 'n/a', 'done', 'ok', 'checked!']) {
			expect(checkDocs(`feat: x\n\nDocs-Checked: ${value}`, code).ok).toBe(false);
		}
	});

	it('accept meaningful trailers', () => {
		const msg =
			'feat: add setScale\n\nDocs-Checked: updated docs/api/objects.md\nSkills-Checked: updated api-quickref.md';
		expect(checkDocs(msg, code).ok).toBe(true);
		expect(checkSkills(msg, code).ok).toBe(true);
	});

	it('ask a performance commit for the page of its advice', () => {
		const message = (type: string, value: string) =>
			`${type}: faster rays\n\nDocs-Checked: ${value}`;
		const page = 're-read docs/guides/performance.md; it still holds';
		expect(checkDocs(message('perf(core)', 'updated D-30 with the figures'), code).ok).toBe(false);
		expect(checkDocs(message('perf(core)', page), code).ok).toBe(true);
		expect(checkDocs(message('fix(core)', 'updated D-30 with the figures'), code).ok).toBe(true);
		const old = '2026-12-01T00:00:00Z';
		expect(checkAck(message('perf', 'updated D-30'), code, DOCS_ACK_RULE, old).ok).toBe(true);
	});

	it('pass docs-only commits and merges without trailers', () => {
		expect(checkDocs('docs: fix typo', ['docs/concepts/handles.md']).ok).toBe(true);
		expect(checkSkills('docs: fix typo', ['docs/concepts/handles.md']).ok).toBe(true);
		expect(checkDocs('Merge branch main', code).ok).toBe(true);
	});
});

describe('touchesRust', () => {
	it('flags Rust source, Cargo files and Rust settings', () => {
		expect(touchesRust(['crates/null3d-core/src/lib.rs'])).toBe(true);
		expect(touchesRust(['Cargo.lock'])).toBe(true);
		expect(touchesRust(['crates/null3d-wasm/Cargo.toml'])).toBe(true);
		expect(touchesRust(['clippy.toml'])).toBe(true);
		expect(touchesRust(['docs/index.md', 'tools/gen-docs.ts'])).toBe(false);
	});
});

describe('the docs style hook', () => {
	it('checks every published Markdown file, and nothing generated for Claude Code', () => {
		for (const path of [
			'README.md',
			'AGENTS.md',
			'CHANGELOG.md',
			'docs/guides/performance.md',
			'skills/demo/SKILL.md',
			'skills/demo/references/notes.md',
			'packages/cli/README.md',
			'.dev/devices.md',
			'.dev/decisions/D-01-gpu-layer.md',
		])
			expect(isStyleChecked(path)).toBe(true);
		for (const path of [
			'.claude/skills/demo/SKILL.md',
			'skills/demo/evals/evals.json',
			'packages/engine/src/README.md',
			'tools/gen-docs.ts',
			'.internal/plan/notes.md',
			'.dev/notes/draft.md',
		])
			expect(isStyleChecked(path)).toBe(false);
	});

	it('treats AGENTS.md, the maintainer guides and the decision records as contributor files', () => {
		expect(audienceOf('AGENTS.md')).toBe('contributors');
		expect(audienceOf('.dev/benchmarks.md')).toBe('contributors');
		expect(audienceOf('.dev/decisions/D-01-gpu-layer.md')).toBe('contributors');
		expect(audienceOf('README.md')).toBe('users');
	});

	it('lets only the release notes and the device run files keep dates', () => {
		expect(keepsDates('CHANGELOG.md')).toBe(true);
		expect(keepsDates('.dev/tested-devices/pixel-9-chrome/20261006-jitter.md')).toBe(true);
		for (const path of [
			'.dev/tested-devices/pixel-9-chrome/README.md',
			'.dev/tested-devices.md',
			'.dev/decisions/D-01-gpu-layer.md',
			'AGENTS.md',
			'docs/concepts/backends.md',
		])
			expect(keepsDates(path)).toBe(false);
	});

	it('reads the subject line, which becomes a changelog entry', () => {
		expect(subjectOf('feat(tools): add a check\n\nBody.\n# comment')).toBe(
			'feat(tools): add a check',
		);
		expect(subjectOf('Merge branch main')).toBeNull();
		expect(subjectOf('# only a comment\n')).toBeNull();
	});
});

describe('keptCommits', () => {
	it("reads the trailers of a pull request's commits as main's squash keeps them, without merge commits", () => {
		const dir = mkdtempSync(join(tmpdir(), 'null3d-kept-commits-'));
		// The user's own git settings, such as commit signing and hooks, stay out of the test.
		const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
		const git = (...args: string[]) =>
			execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
				cwd: dir,
				env,
				encoding: 'utf8',
			}).trim();
		try {
			git('init', '--quiet', '--initial-branch=main');
			git('commit', '--quiet', '--allow-empty', '-m', 'chore: base');
			git('switch', '--quiet', '-c', 'feature');
			git(
				'commit',
				'--quiet',
				'--allow-empty',
				'-m',
				'feat(engine): grow a file\n\nSize-Growth: js/page.js +3.1%, the key table',
			);
			const plain = git('rev-parse', 'HEAD');
			git('switch', '--quiet', 'main');
			git('commit', '--quiet', '--allow-empty', '-m', 'fix(engine): a change on main');
			git('switch', '--quiet', 'feature');
			git(
				'merge',
				'--quiet',
				'--no-ff',
				'main',
				'-m',
				'Merge main into feature\n\nSize-Growth: js/render-worker.js +4%, lost in the squash',
			);
			const kept = keptCommits('main..HEAD', dir);
			expect(kept.map(({ sha }) => sha)).toEqual([plain]);
			const files = ['js/page.js', 'js/render-worker.js'];
			expect([...explainedFiles(kept, files).keys()]).toEqual(['js/page.js']);
			expect(kept[0]?.authoredAt).toMatch(/^\d{4}-\d\d-\d\dT/);

			// A squash whose message missed the commit with the trailer still finds it in the pull
			// request's head on origin, and only the pull request's own plain commits count.
			git('switch', '--quiet', 'main');
			const before = git('rev-parse', 'HEAD');
			git(
				'commit',
				'--quiet',
				'--allow-empty',
				'-m',
				'feat(engine): grow a file (#7)\n\n* feat(engine): grow a file',
			);
			git('update-ref', 'refs/pull/7/head', 'feature');
			git('remote', 'add', 'origin', dir);
			const squash = keptCommits(`${before}..HEAD`, dir);
			expect(explainedFiles(squash, files).size).toBe(0);
			const pulled = pullRequestCommits(squash, before, dir);
			expect(pulled.map(({ sha }) => sha)).toEqual([plain]);
			expect([...explainedFiles(pulled, files).entries()]).toEqual([['js/page.js', plain]]);
			expect(pullRequestCommits(keptCommits(`${plain}..feature`, dir), plain, dir)).toEqual([]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('the GPU check of a pull request', () => {
	const shader = 'crates/null3d-shaders/wgsl/lit.wgsl';
	const check = 'GPU-Checked: 061177262..a0a7c1777 passed: s4 medium 1.86 to 1.90 ms (+2.2%)';
	const commit = (sha: string, message: string, files: string[] = []) => ({ sha, message, files });

	it('covers shaders, their compiler, the GPU backends, the render loop and the presets', () => {
		const files = [
			shader,
			'crates/null3d-shaders/src/glsl.rs',
			'crates/null3d-shaders/shaders.toml',
			'packages/engine/src/gpu/webgpu/backend.ts',
			'packages/engine/src/render/loop.ts',
			'packages/engine/src/quality/presets.ts',
		];
		expect(gpuBearingFiles(files)).toEqual(files);
		expect(
			gpuBearingFiles([
				'crates/null3d-shaders/tests/build.rs',
				'packages/engine/src/gpu/readback.test.ts',
				'packages/engine/src/scene/objects.ts',
				'bench/run.ts',
			]),
		).toEqual([]);
	});

	it('needs no trailer when no commit changes how the GPU draws', () => {
		expect(gpuCheckProblem([commit('a1', 'docs(dev): a note', ['.dev/benchmarks.md'])])).toBeNull();
	});

	it('takes the trailer on the last commit that changes a shader, or on a later commit', () => {
		const change = commit('b2', 'fix(engine): sample each map directly', [shader]);
		expect(
			gpuCheckProblem([commit('c3', `ci: record the GPU check\n\n${check}`), change]),
		).toBeNull();
		expect(gpuCheckProblem([{ ...change, message: `${change.message}\n\n${check}` }])).toBeNull();
	});

	it('fails without a trailer, and takes one from any commit of the pull request', () => {
		const change = commit('b2', 'fix(engine): sample each map directly', [shader]);
		expect(gpuCheckProblem([change])).toContain(
			'b2 fix(engine): sample each map directly changes how the GPU draws (crates/null3d-shaders/wgsl/lit.wgsl)',
		);
		const earlier = commit('a1', `perf(engine): a first try\n\n${check}`, [shader]);
		expect(gpuCheckProblem([change, earlier])).toBeNull();
	});

	it('fails a trailer that records no check', () => {
		const change = commit('b2', 'fix(engine): a shader\n\nGPU-Checked: done', [shader]);
		expect(gpuCheckProblem([change])).toContain('GPU-Checked value "done" records no check');
	});
});

describe('macReferencesProblem', () => {
	const swift = (tier: string, name: string) =>
		`tests/image/references/chromium-swiftshader/${tier}/${name}.png`;
	const mac = (tier: string, name: string) =>
		`tests/image/references/chrome-real-gpu/${tier}/${name}.png`;
	const change = (files: string[], message = 'fix(engine): soften the shadow edges') => ({
		sha: 'b2c3d4e5f6',
		message,
		files,
	});

	it('needs nothing when both sets change alike, or no SwiftShader reference changes', () => {
		expect(macReferencesProblem([change([swift('webgpu', 's4'), mac('webgpu', 's4')])])).toBeNull();
		expect(
			macReferencesProblem([change([swift('webgl2', 's4')]), change([mac('webgl2', 's4')])]),
		).toBeNull();
		expect(macReferencesProblem([change([mac('compat', 'points')])])).toBeNull();
	});

	it("matches each SwiftShader reference with the same tier's real-GPU reference", () => {
		expect(
			unmatchedSwiftShaderReferences([
				change([swift('webgpu', 's4'), mac('webgl2', 's4'), swift('compat', 's4')]),
			]),
		).toEqual([swift('compat', 's4'), swift('webgpu', 's4')]);
	});

	it('fails a SwiftShader-only change without a reason, and names what it left', () => {
		const problem = macReferencesProblem([
			change(['webgpu', 'webgl2', 'compat', 'compat'].map((tier, k) => swift(tier, `s${k}`))),
		]);
		expect(problem).toContain('(compat/s2.png, compat/s3.png, webgl2/s1.png and 1 more)');
		expect(problem).toContain('Mac-References:');
	});

	it('takes a reason on any commit, and refuses a bare one', () => {
		const left = change([swift('webgpu', 's4')]);
		const reason =
			'Mac-References: bun run test:images -g s4 passes on a Mac GPU with the old references';
		expect(macReferencesProblem([change([], `test: note\n\n${reason}`), left])).toBeNull();
		expect(
			macReferencesProblem([change([swift('webgpu', 's4')], 'fix: a\n\nMac-References: yes')]),
		).toContain('Mac-References value "yes" gives no reason');
	});
});

describe('scriptReferencesProblem', () => {
	const demo = (environment: string, tier: string, name: string) =>
		`tests/image/references/${environment}/${tier}/demo-${name}.png`;
	const script = (environment: string, tier: string, state: string) =>
		`tests/image/references/${environment}/${tier}/script-demo-island-${state}.png`;
	const states = ['turned', 'walked', 'closer'] as const;
	const change = (files: string[], message = 'test(images): draw the island again') => ({
		sha: 'c3d4e5f6a7',
		message,
		files,
	});

	it('needs nothing when the script pictures change with the demo, in one commit or across the range', () => {
		expect(
			scriptReferencesProblem([
				change([
					demo('chromium-swiftshader', 'webgl2', 'island'),
					...states.map((state) => script('chromium-swiftshader', 'webgl2', state)),
				]),
			]),
		).toBeNull();
		expect(
			scriptReferencesProblem([
				change([demo('chrome-real-gpu', 'webgl2', 'island')]),
				change(states.map((state) => script('chrome-real-gpu', 'webgl2', state))),
			]),
		).toBeNull();
	});

	it('fails a demo-only change and names each script picture that it left', () => {
		const problem = scriptReferencesProblem([
			change([demo('chromium-swiftshader', 'webgl2', 'island')]),
		]);
		expect(problem).toContain(
			'chromium-swiftshader/webgl2/script-demo-island-closer.png, chromium-swiftshader/webgl2/script-demo-island-turned.png, chromium-swiftshader/webgl2/script-demo-island-walked.png',
		);
		expect(problem).toContain('Script-References:');
	});

	it('needs nothing for a tier the script does not draw, a demo without a script, or a set without script pictures', () => {
		expect(
			scriptReferencesProblem([change([demo('chromium-swiftshader', 'webgpu', 'island')])]),
		).toBeNull();
		expect(
			scriptReferencesProblem([change([demo('chromium-swiftshader', 'webgl2', 'showroom')])]),
		).toBeNull();
		expect(scriptReferencesProblem([change([demo('ipad', 'webgl2', 'island')])])).toBeNull();
	});

	it('takes a reason on any commit, and refuses a bare one', () => {
		const left = change([demo('chromium-swiftshader', 'webgl2', 'island')]);
		const reason =
			'Script-References: the script draws another time of the same page, and its pictures still match';
		expect(scriptReferencesProblem([change([], `test: note\n\n${reason}`), left])).toBeNull();
		expect(
			scriptReferencesProblem([
				change(
					[demo('chromium-swiftshader', 'webgl2', 'island')],
					'test(images): a\n\nScript-References: yes',
				),
			]),
		).toContain('Script-References value "yes" gives no reason');
	});
});

describe('squashedMessage', () => {
	// The shape of GitHub's squash merge: the title with the pull request's number, each squashed
	// commit's message under a `* ` line with its trailers inside the body, then the co-authors.
	const squash = [
		'feat(engine): grow the page and the worker (#612)',
		'',
		'* feat(engine): grow the page',
		'',
		'The key table of the input ring moves into the page.',
		'',
		'Docs-Checked: updated docs/api/input.md',
		'Size-Growth: js/page.js +3.1%, the key table of the input ring',
		'',
		'* fix(engine): grow the worker',
		'',
		'Size-Growth: js/render-worker.js +2.4%, the second',
		'  shadow pass',
		'Task: none',
		'',
		'* docs: say why',
		'',
		'A list in a body stays in the body:',
		'',
		'* the first point',
		'',
		'Co-authored-by: Claude <noreply@anthropic.com>',
		'',
	].join('\n');
	const files = ['js/page.js', 'js/render-worker.js', 'js/core.js'];

	it("finds every squashed commit's Size-Growth trailer, as main's size check reads it", () => {
		// Read as written, git's last block holds only the co-author, and no growth reads explained.
		expect([...explainedFiles([{ sha: 'sq', message: squash }], files).keys()]).toEqual([]);
		const message = squashedMessage(squash);
		expect(message.split('\n')[0]).toBe('feat(engine): grow the page and the worker (#612)');
		expect(trailers(message)).toEqual([
			{ key: 'Docs-Checked', value: 'updated docs/api/input.md' },
			{ key: 'Size-Growth', value: 'js/page.js +3.1%, the key table of the input ring' },
			{ key: 'Size-Growth', value: 'js/render-worker.js +2.4%, the second shadow pass' },
			{ key: 'Task', value: 'none' },
		]);
		const explained = explainedFiles([{ sha: 'sq', message }], files);
		expect([...explained.keys()].sort()).toEqual(['js/page.js', 'js/render-worker.js']);
	});

	it('reads a squash of one commit, whose body is that commit with the co-authors after it', () => {
		const one = [
			'docs: show the Electron host (#556)',
			'',
			'The guide gets a section.',
			'',
			'Docs-Checked: updated docs/getting-started/hosting.md',
			'Task: none',
			'',
			'Co-authored-by: Claude <noreply@anthropic.com>',
			'',
		].join('\n');
		expect(findAckValue(one, 'Docs-Checked')).toBeNull();
		expect(findAckValue(squashedMessage(one), 'Docs-Checked')).toBe(
			'updated docs/getting-started/hosting.md',
		);
	});

	it("leaves a pull request's own commits as their authors wrote them", () => {
		const plain =
			'feat(engine): grow the page\n\n* a list item\n\nSize-Growth: js/page.js +3.1%, the key table';
		expect(squashedMessage(plain)).toBe(plain);
		const numbered = 'fix(engine): mend the cull (#12)';
		expect(squashedMessage(numbered)).toBe(numbered);
	});

	it('reads a squash commit that git holds, through keptCommits', () => {
		const dir = mkdtempSync(join(tmpdir(), 'null3d-squash-'));
		const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
		const git = (...args: string[]) =>
			execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
				cwd: dir,
				env,
				encoding: 'utf8',
			}).trim();
		try {
			git('init', '--quiet', '--initial-branch=main');
			git('commit', '--quiet', '--allow-empty', '-m', 'chore: base');
			git('commit', '--quiet', '--allow-empty', '--cleanup=verbatim', '-m', squash);
			const kept = keptCommits('HEAD~1..HEAD', dir);
			expect([...explainedFiles(kept, files).keys()].sort()).toEqual([
				'js/page.js',
				'js/render-worker.js',
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
