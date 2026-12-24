import { describe, expect, it } from 'bun:test';
import {
	checkDocsStyle,
	checkSubject,
	detailsBlockProblems,
	isTitleCase,
	recordPlaceholders,
} from './docs-style';

const rules = (md: string) => checkDocsStyle(md).map((f) => `${f.severity}:${f.rule}:${f.line}`);

describe('checkDocsStyle errors', () => {
	it('blocks dashes, curly quotes, chatbot phrases and emoji headings', () => {
		expect(rules('A — B.')).toEqual(['error:dash:1']);
		expect(rules('A – B.')).toEqual(['error:dash:1']);
		expect(rules('It is “fast”.')).toEqual(['error:curly_quote:1']);
		expect(rules('I hope this helps.')).toEqual(['error:chatbot_phrase:1']);
		expect(rules('## Speed \u{1F680}')).toEqual(['error:heading_emoji:1']);
	});

	it('blocks any mention of the private build plan, even in code', () => {
		expect(rules('Read `.internal/plan/x.md`.')).toEqual(['error:private_plan:1']);
		expect(rules('See [the plan](../.internal/plan/x.md).')).toEqual(['error:private_plan:1']);
		expect(rules('| Plan | `PLAN.md` |')).toEqual(['error:private_plan:1']);
		expect(rules('See https://null3d.dev/docs.')).toEqual([]);
	});

	it('blocks links from the public docs to the maintainer guides', () => {
		expect(rules('See [devices](../.dev/devices.md).')).toEqual(['error:maintainer_guide:1']);
		expect(rules('Read `.dev/benchmarks.md`.')).toEqual(['error:maintainer_guide:1']);
	});

	it('blocks the build process in docs for engine users', () => {
		expect(rules('The first milestone adds shadows.')).toEqual(['error:build_process:1']);
		expect(rules('These figures come from the checkpoint.')).toEqual(['error:build_process:1']);
		expect(rules('Task M0-J1 wrote this page.')).toEqual(['error:build_process:1']);
	});

	it('blocks the command line tool run as null3d, in prose and in code', () => {
		expect(rules('Run `npx null3d test`.')).toEqual([
			'error:cli_command:1',
			'error:package_manager:1',
		]);
		expect(rules('Made with `null3d assets optimize`.')).toEqual(['error:cli_command:1']);
		expect(rules('```sh\nbunx null3d shot\n```')).toEqual(['error:cli_command:2']);
		expect(rules('Run `bunx null3d test`.')).toEqual(['error:cli_command:1']);
		expect(rules('Run `bunx @null3d/cli test`. The `null3d` command is optional.')).toEqual([]);
	});

	it('blocks commands for other package managers, in prose and in code', () => {
		expect(rules('Run `npx vite`.')).toEqual(['error:package_manager:1']);
		expect(rules('```sh\nnpm install @null3d/engine\n```')).toEqual(['error:package_manager:2']);
		expect(rules('Or `pnpm add three`.')).toEqual(['error:package_manager:1']);
		expect(rules('Run `bunx vite`. It installs from npm, and pnpm works too.')).toEqual([]);
	});

	it("blocks the engine's name in any spelling but null3D, in prose, headings and tables", () => {
		expect(rules('null3d draws on workers.')).toEqual(['error:engine_name:1']);
		expect(rules('# Null3D documentation')).toEqual(['error:engine_name:1']);
		expect(rules('| [Install null3d](install.md) | x |')).toEqual(['error:engine_name:1']);
		expect(rules('Built with null 3d.')).toEqual(['error:engine_name:1']);
		expect(rules("null3d's core is Rust.")).toEqual(['error:engine_name:1']);
		expect(rules('The message starts with null3d: and then the cause.')).toEqual([
			'error:engine_name:1',
		]);
		expect(rules("null3D draws on workers. null3D's core is Rust.")).toEqual([]);
	});

	it("leaves the engine's code names alone", () => {
		expect(rules('Install `@null3d/engine` and `bunx @null3d/cli`.')).toEqual([]);
		expect(rules('Install @null3d/engine, then load null3d_bg.wasm and null3d.js.')).toEqual([]);
		expect(rules('The null3d-develop skill imports null3d::math.')).toEqual([]);
		expect(rules('See https://github.com/null3d-engine/null3d for the source.')).toEqual([]);
		expect(rules('[the source](https://github.com/null3d-engine/null3d)')).toEqual([]);
		expect(rules('<!-- null3d:placeholder -->')).toEqual([]);
		expect(rules('Run the `null3d` command.')).toEqual([]);
	});

	it('blocks a date in prose and headings, for every audience', () => {
		const contributors = (md: string) =>
			checkDocsStyle(md, 'contributors').map((f) => `${f.severity}:${f.rule}:${f.line}`);
		expect(rules('On 25 October 2026 the job stalled.')).toEqual(['error:dated_history:1']);
		expect(rules('## Newer techniques, October 2026')).toEqual(['error:dated_history:1']);
		expect(contributors('Status: decided on 2026-10-08.')).toEqual(['error:dated_history:1']);
		expect(contributors('- The owner ruled it on 4 and 5 October 2026.')).toEqual([
			'error:dated_history:1',
		]);
		expect(rules('Written on 26 Oct 2026.')).toEqual(['error:dated_history:1']);
		expect(rules('Measured on October 26, 2026.')).toEqual(['error:dated_history:1']);
		expect(rules('Checked in Sept. 2026.')).toEqual(['error:dated_history:1']);
	});

	it('lets a date through in a table row, in code, in a run file name and when marked', () => {
		expect(rules('| S1 | 2026-10-07 | 120 fps |')).toEqual([]);
		expect(rules('A run name, such as `checks 2026-10-03`.')).toEqual([]);
		expect(rules('See [the run](runs/20261006-jitter.md).')).toEqual([]);
		expect(rules('Tokens stop on 9 December 2025. <!-- outside date -->')).toEqual([]);
		expect(rules('Since version 0.2, and in 2026, the core owns it.')).toEqual([]);
	});

	it('blocks a status that tracks a task, for every audience', () => {
		const contributors = (md: string) =>
			checkDocsStyle(md, 'contributors').map((f) => `${f.severity}:${f.rule}:${f.line}`);
		expect(rules('| Rain | Planned (engine gaps) |')).toEqual(['error:task_status:1']);
		expect(contributors('| Rain | Being built: the rings |')).toEqual(['error:task_status:1']);
		expect(contributors('Planned (small demos): a cloud layer.')).toEqual(['error:task_status:1']);
		for (const cell of ['Planned', 'Planned: rings', 'in progress', 'being built'])
			expect(contributors(`| Rain | ${cell} |`)).toEqual(['error:task_status:1']);
		expect(contributors('Another session takes this up.')).toEqual(['error:task_status:1']);
		expect(contributors('Planned: rain.')).toEqual(['error:task_status:1']);
		expect(contributors('Status: planned. The release comes first.')).toEqual([
			'error:task_status:1',
		]);
		expect(contributors('Rain is being built in a branch.')).toEqual(['error:task_status:1']);
		expect(contributors('That scene is still being built when the page opens.')).toEqual([]);
		expect(
			contributors('Meshes draw at planned levels, and the status `planned` is refused.'),
		).toEqual([]);
	});

	it('lets contributor files name the build process, but not the private plan', () => {
		const contributors = (md: string) =>
			checkDocsStyle(md, 'contributors').map((f) => `${f.severity}:${f.rule}:${f.line}`);
		expect(contributors('Add the milestone task ID, such as M0-J1.')).toEqual([]);
		expect(contributors('M1 adds shadows.')).toEqual([]);
		expect(contributors('Read `.internal/plan/x.md`.')).toEqual(['error:private_plan:1']);
		expect(contributors('See [devices](.dev/devices.md).')).toEqual([]);
	});

	it('ignores front matter, fenced code, inline code and comments', () => {
		const md = [
			'---',
			'title: "A — B"',
			'---',
			'```',
			'x — y',
			'```',
			'Use `a — b` here.',
			'<!-- I hope this helps -->',
		].join('\n');
		expect(rules(md)).toEqual([]);
	});
});

describe('checkDocsStyle warnings', () => {
	it('warns on long sentences, stock words, hedges and not-X-but-Y contrasts', () => {
		const long = `${Array.from({ length: 30 }, () => 'word').join(' ')}.`;
		expect(rules(long)).toEqual(['warning:long_sentence:1']);
		expect(rules('The engine offers a seamless workflow.')).toEqual(['warning:stock_word:1']);
		expect(rules('It generally works.')).toEqual(['warning:hedge:1']);
		expect(rules('It is not just fast but also small.')).toEqual(['warning:not_x_but_y:1']);
	});

	it('warns on a bare milestone name, but not on an Apple chip', () => {
		expect(rules('M1 adds shadows.')).toEqual(['warning:milestone_name:1']);
		expect(rules('It runs on an Apple M1 laptop.')).toEqual([]);
	});

	it('joins wrapped lines into one paragraph and reports its first line', () => {
		const words = Array.from({ length: 15 }, () => 'word').join(' ');
		expect(rules(`Intro.\n\n${words}\n${words}.`)).toEqual(['warning:long_sentence:3']);
	});

	it('ends a sentence at a full stop inside bold or italic text', () => {
		const words = Array.from({ length: 15 }, () => 'word').join(' ');
		expect(rules(`**${words}.** Then ${words}.`)).toEqual([]);
		expect(rules(`*${words}.* Then ${words}.`)).toEqual([]);
	});

	it('ends a sentence before a name spelled in lowercase', () => {
		const words = Array.from({ length: 15 }, () => 'word').join(' ');
		expect(rules(`${words}. null3D ${words}. three.js ${words}.`)).toEqual([]);
	});

	it('does not split sentences at version numbers or skip table rows for errors', () => {
		expect(rules('Version 0.1 ships first.')).toEqual([]);
		expect(rules('| a — b |')).toEqual(['error:dash:1']);
	});
});

describe('checkDocsStyle long paragraphs', () => {
	const sentence = (words: number) =>
		`Word${words > 1 ? ` ${Array.from({ length: words - 1 }, () => 'word').join(' ')}` : ''}.`;
	// Four sentences of 23 words each: over the word limit, under the sentence limit, and no
	// sentence is long enough for its own warning.
	const long = [23, 23, 23, 23].map(sentence).join(' ');

	it('warns on a paragraph over the word limit, and reports both counts', () => {
		const findings = checkDocsStyle(long);
		expect(findings.map((f) => `${f.severity}:${f.rule}:${f.line}`)).toEqual([
			'warning:long_paragraph:1',
		]);
		expect(findings[0]?.message).toContain('92 words');
		expect(findings[0]?.message).toContain('4 sentences');
	});

	it('leaves a short paragraph alone', () => {
		expect(rules(sentence(10))).toEqual([]);
	});

	it('warns on a paragraph over the sentence limit', () => {
		expect(rules([5, 5, 5, 5, 5].map(sentence).join(' '))).toEqual(['warning:long_paragraph:1']);
	});

	it('measures each list item as its own paragraph', () => {
		expect(rules(`- ${sentence(10)}\n- ${sentence(10)}`)).toEqual([]);
		expect(rules(`- ${sentence(10)}\n- ${long}`)).toEqual(['warning:long_paragraph:2']);
	});

	it("measures a technical details block's paragraphs", () => {
		const md = [
			'Text.',
			'',
			'<details>',
			'<summary>Technical details: how it works</summary>',
			'',
			long,
			'',
			'</details>',
		].join('\n');
		expect(rules(md)).toEqual(['warning:long_paragraph:6']);
	});
});

describe('isTitleCase', () => {
	it('flags title case and leaves sentence case and product names alone', () => {
		expect(isTitleCase('Getting Started With Null')).toBe(true);
		expect(isTitleCase('Getting started with null3D')).toBe(false);
		expect(isTitleCase('Porting React Three Fiber')).toBe(false);
		expect(isTitleCase('GPU tiers and backends')).toBe(false);
	});
});

describe('British spellings', () => {
	it('warns on a British spelling in prose and tables, and not in code', () => {
		expect(rules('The walls are coloured.')).toEqual(['warning:british_spelling:1']);
		expect(rules('| `altitude` | The height in metres |')).toEqual(['warning:british_spelling:1']);
		expect(rules('The camera-centred quadtree.')).toEqual(['warning:british_spelling:1']);
		expect(rules('The walls are colored, 3 meters high, `colour` in code.')).toEqual([]);
	});
});

describe('checkSubject', () => {
	const subjectRules = (subject: string) =>
		checkSubject(subject).map((f) => `${f.severity}:${f.rule}`);

	it("blocks the maintainers' references, which release-notes readers cannot look up", () => {
		for (const subject of [
			'feat(examples): the EX8 HUD follow-ups',
			'docs(decisions): record D-174, the Apple GPU path',
			'feat(bench): time S6 with culling off, for T-36',
			"docs(dev): record M2's smoke run",
			'chore(m2): record the material build sets',
		])
			expect(subjectRules(subject)).toEqual(['error:internal_reference']);
		expect(subjectRules('feat(examples): finish M2-EX8')).toEqual(['error:build_process']);
	});

	it('lets chips, phones, formats, error codes and scenes through', () => {
		for (const subject of [
			'perf(engine): win back time on a MacBook Pro M5 Max and the Apple M4',
			'fix(engine): read every L1 coefficient',
			'docs(dev): record the Tab A9+ and the M32 runs',
			'feat(engine): load KTX2 files, and report E1405',
			'feat(bench): time S6 on the S25',
			'docs(dev): record the runs of 2026-10-07',
		])
			expect(subjectRules(subject)).toEqual([]);
	});
});

describe('detailsBlockProblems', () => {
	const block = (
		body: string,
		summary = '<summary>Technical details: how the cascades split</summary>',
	) => `Text.\n\n<details>\n${summary}\n\n${body}\n\n</details>\n\nMore text.\n`;

	it('accepts a block with Markdown, a list, code and a diagram inside', () => {
		expect(
			detailsBlockProblems(block('A paragraph.\n\n- one\n- two\n\n```ts\nconst a = 1;\n```')),
		).toEqual([]);
		expect(detailsBlockProblems(block('```mermaid\nflowchart LR\n```'))).toEqual([]);
	});

	it('refuses a wrong summary, a heading, a nested block and an unclosed block', () => {
		expect(detailsBlockProblems(block('Body.', '<summary>More</summary>'))[0]?.[1]).toContain(
			'Technical details:',
		);
		expect(detailsBlockProblems(block('## Inside'))[0]?.[1]).toContain('heading');
		expect(detailsBlockProblems(block('<details>'))[0]?.[1]).toContain('another block');
		expect(
			detailsBlockProblems(
				'<details>\n<summary>Technical details: x y</summary>\n\nBody.\n',
			)[0]?.[1],
		).toContain('no </details>');
		expect(detailsBlockProblems('  <details>\n')[0]?.[1]).toContain('a line of its own');
		expect(detailsBlockProblems('Write `<details>` on its own line.\n')).toEqual([]);
	});

	it('reports a broken block as a style error', () => {
		expect(
			checkDocsStyle(block('Body.', '<summary>More</summary>')).some(
				(f) => f.rule === 'details_block' && f.severity === 'error',
			),
		).toBe(true);
	});
});

describe('detailsBlockProblems edge cases', () => {
	const wrap = (body: string) =>
		`<details>\n<summary>Technical details: the cases</summary>\n\n${body}\n\n</details>\n`;

	it('reads fences of any length, as CommonMark does', () => {
		expect(detailsBlockProblems(wrap('````md\n```ts\nconst a = 1;\n```\n````'))).toEqual([]);
		expect(detailsBlockProblems(wrap('````mermaid\nflowchart LR\n````'))).toEqual([]);
	});

	it('refuses an empty block, an HTML heading and an underlined heading', () => {
		expect(
			detailsBlockProblems(
				'<details>\n<summary>Technical details: x y</summary>\n\n\n</details>\n',
			)[0]?.[1],
		).toContain('empty');
		expect(detailsBlockProblems(wrap('<h3>Inside</h3>'))[0]?.[1]).toContain('heading');
		expect(detailsBlockProblems(wrap('Inside\n======'))[0]?.[1]).toContain('heading');
	});
});

describe('recordPlaceholders', () => {
	const found = (md: string) =>
		recordPlaceholders(md).map((f) => `${f.severity}:${f.rule}:${f.line}`);

	it('blocks capitals joined by underscores and to-do markers in prose, lists and tables', () => {
		expect(found('A check costs about IDLE_1K for 1,000 meshes.')).toEqual(['error:placeholder:1']);
		expect(found('The data.\n\nDATA_ROWS\n')).toEqual(['error:placeholder:3']);
		expect(found('- SIZE_CONSEQUENCE')).toEqual(['error:placeholder:1']);
		expect(found('| Run | Cost |\n| --- | --- |\n| idle | TBD |')).toEqual(['error:placeholder:3']);
		expect(found('Fill in the runs. TODO')).toEqual(['error:placeholder:1']);
	});

	it('passes names in code format, code blocks, and capitals without an underscore', () => {
		expect(found('The `TONE_MAP` build stays under [`BUILD_BUDGET`](x.rs).')).toEqual([]);
		expect(found('```sh\nNULL3D_PORT=6290 bun run dev\n```')).toEqual([]);
		expect(found('E1406 and W1446 on the GPU, by rule 41, in WebGL2.')).toEqual([]);
	});
});
