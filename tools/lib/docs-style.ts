// The machine-checkable half of the writing rules for published Markdown (AGENTS.md, "Writing
// docs"). The humanizer pass is the judgement half; these rules catch what a machine can see.
//
// Severity decides what blocks. An `error` is unambiguous and mechanical, and fails the commit. A
// `warning` is a judgement call (sentence and paragraph length, vocabulary) and only prints, because
// a heuristic that blocks an unrelated commit ends up weakened to quiet it. Demote a noisy rule to a
// warning rather than adding an exemption.

export type StyleSeverity = 'error' | 'warning';

export interface StyleFinding {
	rule: string;
	severity: StyleSeverity;
	/** 1-based line the finding anchors to. */
	line: number;
	excerpt: string;
	message: string;
}

/** Simplified Technical English allows 20 words; names and code inflate the count a little. */
export const MAX_SENTENCE_WORDS = 25;

/** A paragraph stays near four sentences and 90 words (AGENTS.md, "Writing docs"). */
export const MAX_PARAGRAPH_WORDS = 90;
export const MAX_PARAGRAPH_SENTENCES = 4;

const CHATBOT_PHRASES = [
	'i hope this helps',
	'let me know',
	'feel free to',
	'happy to help',
	'great question',
	'certainly!',
	'of course!',
	'as an ai',
	'as of my last',
	'i apologize',
];

const STOCK_WORDS = [
	'delve',
	'tapestry',
	'testament to',
	'pivotal',
	'seamless',
	'seamlessly',
	'leverage',
	'cutting-edge',
	'game-changer',
	'game changer',
	'unlock',
	'empower',
	'elevate',
	'realm',
	'embark',
	'meticulous',
	'vibrant',
	'boasts',
	'underscores',
	'foster',
	'holistic',
	'synergy',
	'paradigm',
	'ever-evolving',
	'at its core',
	'worth noting',
];

const HEDGES = ['generally', 'arguably', 'tends to', 'more or less', 'for the most part'];

/** The maintainers' build plan and records are private, so published text never points at them. */
const PRIVATE_PLAN = /\bPLAN\.md\b|(^|[\s(`'"/])\.internal\/|\bbuild plan\b/i;

export function mentionsPrivatePlan(text: string): boolean {
	return PRIVATE_PLAN.test(text);
}

/** The maintainer guides in `.dev/` are for contributors, so the public docs never point at them. */
const MAINTAINER_GUIDE = /(^|[\s(`'"/])\.dev\//;

export function mentionsMaintainerGuide(text: string): boolean {
	return MAINTAINER_GUIDE.test(text);
}

/**
 * Words for the maintainers' build process: milestones, checkpoints and task IDs. Published docs
 * speak to developers who use the engine, and these words mean nothing to them.
 */
const BUILD_PROCESS = /\b(milestones?|checkpoints?|M\d+-[A-Z]+\d+)\b/i;

export function mentionsBuildProcess(text: string): boolean {
	return BUILD_PROCESS.test(text);
}

/** A month's name, in full or cut short, such as `October` or `Oct.` */
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;

/**
 * A calendar date: a day, month and year in either order, a month and year, or an ISO date.
 * Comments and docs state what holds now and git keeps when things happened, so a date in their
 * text marks a log entry (AGENTS.md, hard rule 41).
 */
const CALENDAR_DATE = new RegExp(
	String.raw`\b(?:\d{1,2} ${MONTH} \d{4}|${MONTH} \d{1,2},? \d{4}|${MONTH} \d{4}|\d{4}-[01]\d-[0-3]\d)\b`,
);

/** The words that let a paragraph or a comment keep an outside date that its reader needs. */
export const OUTSIDE_DATE = 'outside date';

/** The first calendar date in a text, such as `25 October 2026`, or undefined. */
export function calendarDate(text: string): string | undefined {
	return CALENDAR_DATE.exec(text)?.[0];
}

/** The command line tool run by the wrong name. Readers run it as `bunx @null3d/cli <command>`. */
const WRONG_CLI = /\b(?:npx|bunx) null3d(?![\w/-])|`null3d [a-z]/;

/** A command for another package manager. Published docs show every command with Bun. */
const OTHER_PACKAGE_MANAGER =
	/\bnpx\s|\bnpm\s+(?:install|i|add|run|exec|ci|create|init|start|test)\b|\b(?:yarn|pnpm)\s+(?:add|install|i|run|dlx|exec|create)\b/;

export function mentionsOtherPackageManager(text: string): boolean {
	return OTHER_PACKAGE_MANAGER.test(text);
}

export function mentionsWrongCli(text: string): boolean {
	return WRONG_CLI.test(text);
}

/**
 * The engine's name in any spelling, including one with a space. A match inside a code form is not
 * the name: a package (`@null3d/engine`), a folder (`null3d-develop`), a path, a file name, a URL,
 * a WGSL module path (`null3d::math`) or a marker (`null3d:placeholder`).
 */
const ENGINE_NAME = /(?<![\w@/.:-])null ?3d(?![\w/-]|::|[.:]\w)/gi;

/** The spelling of the first mention of the engine's name that is not null3D. */
export function misspelledEngineName(text: string): string | undefined {
	return text.match(ENGINE_NAME)?.find((name) => name !== 'null3D');
}

/**
 * A status that tracks a task: `Planned (...)`, a table cell that gives such a status, or work
 * that is "being built" on a branch.
 * A page states what the engine does and lacks, and tasks belong in pull requests and issues
 * (AGENTS.md, hard rule 48).
 */
const TASK_STATUS =
	/\bPlanned \(|(?:^|\|\s*)Planned:|\|\s*(?:[Bb]eing built\b|(?:[Pp]lanned|[Ii]n progress)\s*(?:[|:]|$))|^Status: (?:planned|in progress)\b|\b[Bb]eing built (?:in|on) (?:a|another|its own) (?:\w+ )?branch\b|\b[Aa]nother session takes\b/;

export function tracksTask(text: string): boolean {
	return TASK_STATUS.test(text);
}

/** A bare milestone name such as M1. Apple's chips share the form, so this only warns. */
const MILESTONE_NAME = /(?<!Apple )\bM\d\b(?!-)/;

/**
 * References to the maintainers' own records, which a reader of the release notes cannot look up:
 * task IDs (M2-EX8, and the examples' tasks written bare, as EX8), decision records (D-174), review
 * threads (T-36) and milestones (M2). Apple's chips and some phones share the milestones' form, so
 * a milestone is one digit with no chip or phone name around it.
 */
export const DECISION_RECORD_SOURCE = String.raw`\bD-\d+\b`;
export const INTERNAL_REFERENCE_SOURCE = [
	String.raw`\bM\d+-[A-Z]+\d+[a-z]?\b`,
	String.raw`\bEX\d+\b`,
	DECISION_RECORD_SOURCE,
	String.raw`\bT-\d+\b`,
	String.raw`(?<!(?:Apple|Pro|Air|mini|Galaxy) )\bM[1-9]\b(?![+-]| (?:Max|Pro|Ultra)\b)`,
].join('|');

/** Every reference to the maintainers' own records in a line, in order. */
export function internalReferences(text: string): string[] {
	return text.match(new RegExp(INTERNAL_REFERENCE_SOURCE, 'g')) ?? [];
}

/** A conventional subject whose scope names a milestone, such as `chore(m2):`. */
const MILESTONE_SCOPE = /^\w+\((m\d+)\)!?:/i;

/**
 * Who a file speaks to. Contributor files, such as AGENTS.md, describe the maintainers' own
 * process, so the build-process rules skip them.
 */
export type DocsAudience = 'users' | 'contributors';

const EMOJI = /\p{Extended_Pictographic}/u;

/** British spellings, where the docs spell every word the American way. */
const BRITISH_SPELLING =
	/\b(?:colour\w*|\w*metres?|centre[sd]?|behaviours?|favour\w*|analys(?:e|ed|es|ing)|optimis(?:e|ed|es|ing|ation)|initialis(?:e|ed|es|ing|ation)|grey)\b/i;

/** The first British spelling in a text, such as "colour", or undefined. */
export function britishSpelling(text: string): string | undefined {
	return BRITISH_SPELLING.exec(text)?.[0];
}

/** A sentence ends at . ! or ? before a capital, a digit, a quote, a bracket, or a name spelled in lowercase. */
const SENTENCE_BREAK =
	/(?<=[.!?])\s+(?=[A-Z0-9"(]|null3D\b|three\.js\b|npm\b|iOS\b|iPadOS\b|macOS\b)/;

/** A block that is only an HTML marker line, such as a technical details block's tags. */
const HTML_MARKER_BLOCK = /^\s*<\/?\s*(?:details|summary)\b/i;

interface Block {
	line: number;
	text: string;
	kind: 'heading' | 'table' | 'prose';
}

/** Removes inline code, HTML tags and link targets, keeping the words a reader sees. */
function visibleText(line: string): string {
	return line
		.replace(/`[^`]*`/g, '')
		.replace(/<!--.*?-->/g, '')
		.replace(/<[^>]+>/g, '')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\*\*|__/g, '')
		.replace(/\*([^*\s][^*]*?)\*/g, '$1');
}

/**
 * Splits Markdown into headings, table rows and prose paragraphs, skipping front matter, fenced
 * code and HTML comments. A paragraph's line is the line where it starts.
 */
function blocks(md: string): Block[] {
	const lines = md.split('\n');
	const out: Block[] = [];
	let i = 0;
	if (lines[0]?.trim() === '---') {
		const close = lines.findIndex((l, n) => n > 0 && l.trim() === '---');
		if (close > 0) i = close + 1;
	}
	let fence: string | null = null;
	let inComment = false;
	let paragraph: { line: number; parts: string[] } | null = null;
	const flush = () => {
		if (paragraph)
			out.push({ line: paragraph.line, text: paragraph.parts.join(' '), kind: 'prose' });
		paragraph = null;
	};
	for (; i < lines.length; i++) {
		const raw = lines[i] ?? '';
		const trimmed = raw.trim();
		const marker = trimmed.match(/^(```|~~~)/);
		if (fence !== null) {
			if (marker && marker[1] === fence) fence = null;
			continue;
		}
		if (marker) {
			flush();
			fence = marker[1] ?? null;
			continue;
		}
		if (inComment) {
			if (trimmed.includes('-->')) inComment = false;
			continue;
		}
		if (trimmed.startsWith('<!--') && !trimmed.includes('-->')) {
			flush();
			inComment = true;
			continue;
		}
		if (trimmed === '') {
			flush();
			continue;
		}
		if (/^#{1,6}\s/.test(trimmed)) {
			flush();
			out.push({ line: i + 1, text: trimmed.replace(/^#{1,6}\s+/, ''), kind: 'heading' });
			continue;
		}
		if (trimmed.startsWith('|')) {
			flush();
			out.push({ line: i + 1, text: trimmed, kind: 'table' });
			continue;
		}
		if (/^([-*+]|\d+\.)\s/.test(trimmed)) flush();
		if (!paragraph) paragraph = { line: i + 1, parts: [] };
		paragraph.parts.push(trimmed.replace(/^([-*+]|\d+\.|>)\s+/, ''));
	}
	flush();
	return out;
}

/** The summary line of a technical details block, with what the block holds after the prefix. */
const DETAILS_SUMMARY = /^<summary>Technical details: (\S.*[^.\s])<\/summary>$/;

/**
 * Problems with the collapsible technical details blocks of one Markdown file, as line and
 * message. A block is `<details>` and its summary line at the start of a line, a blank line, the
 * Markdown body, a blank line and `</details>`. Its body holds no heading and no other block, so
 * that anchors and the outline stay in the main text.
 */
export function detailsBlockProblems(md: string): [line: number, message: string][] {
	const lines = md.split('\n');
	const problems: [number, string][] = [];
	// The open fence's character and length: a fence closes on a run of the same character that
	// is at least as long, as CommonMark reads it.
	let fence: { char: string; length: number } | null = null;
	let open: number | null = null;
	let bodyHasText = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? '';
		const marker = line.trim().match(/^(`{3,}|~{3,})\s*(\S*)/);
		if (fence !== null) {
			if (
				marker &&
				marker[1]?.[0] === fence.char &&
				(marker[1]?.length ?? 0) >= fence.length &&
				!marker[2]
			)
				fence = null;
			continue;
		}
		if (marker) {
			fence = { char: marker[1]?.[0] ?? '`', length: marker[1]?.length ?? 3 };
			if (open !== null) bodyHasText = true;
			continue;
		}
		if (line === '<details>') {
			if (open !== null) {
				problems.push([i + 1, 'A technical details block cannot hold another block.']);
				continue;
			}
			open = i + 1;
			bodyHasText = false;
			if (!DETAILS_SUMMARY.test(lines[i + 1] ?? ''))
				problems.push([
					i + 2,
					'Follow <details> with "<summary>Technical details: what it holds</summary>", with no final period.',
				]);
			if ((lines[i + 2] ?? '') !== '')
				problems.push([
					i + 3,
					'Leave a blank line after the summary, so the body renders as Markdown.',
				]);
			i++;
			continue;
		}
		if (line === '</details>') {
			if (open === null) problems.push([i + 1, '</details> closes no block.']);
			else {
				if ((lines[i - 1] ?? '') !== '')
					problems.push([i + 1, 'Leave a blank line before </details>.']);
				if (!bodyHasText) problems.push([open, 'This technical details block is empty.']);
			}
			open = null;
			continue;
		}
		const visible = line.replace(/`[^`]*`/g, '');
		if (/<\/?(details|summary)\b/.test(visible))
			problems.push([
				i + 1,
				'Put <details>, its summary line and </details> each on a line of its own, at the start of the line.',
			]);
		if (open === null) continue;
		if (line.trim() !== '') bodyHasText = true;
		const previous = lines[i - 1] ?? '';
		const underline =
			/^(=+|-+)\s*$/.test(line) && previous.trim() !== '' && !/^\s*([-*+]|\d+\.|\|)/.test(previous);
		if (/^#{1,6}\s/.test(line) || /<h[1-6]\b/i.test(visible) || underline)
			problems.push([
				i + 1,
				'A heading cannot sit inside a technical details block; put it above the block.',
			]);
	}
	if (open !== null) problems.push([open, 'This technical details block has no </details>.']);
	return problems;
}

const excerptOf = (text: string) => (text.length <= 80 ? text : `${text.slice(0, 77)}...`);

function wordsIn(sentence: string): number {
	return sentence.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** Names whose capitals are part of the name, so a heading that contains one is not title case. */
const PROPER_NAMES = ['React Three Fiber', 'Web Audio', 'Simplified Technical English'];

/** True when most longer words after the first are capitalized, as in "Getting Started Guide". */
export function isTitleCase(heading: string): boolean {
	const plain = PROPER_NAMES.reduce((h, name) => h.replaceAll(name, ''), heading);
	const words = plain
		.split(/\s+/)
		.slice(1)
		.filter((w) => /^[A-Za-z]{4,}$/.test(w));
	const capitalized = words.filter((w) => /^[A-Z][a-z]+$/.test(w));
	return capitalized.length >= 2 && capitalized.length / words.length >= 0.6;
}

function findPhrase(text: string, phrases: string[]): string | undefined {
	const lower = text.toLowerCase();
	return phrases.find((p) =>
		new RegExp(`(^|[^\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'u').test(
			lower,
		),
	);
}

/** Every style finding in one Markdown file. */
/**
 * A placeholder for text still to come, outside code format: capitals joined by underscores, such as
 * DATA_ROWS, or a to-do marker. A name that is code, such as a constant, stays in code format.
 */
const PLACEHOLDER = /\b(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|TODO|TBD|FIXME)\b/;

/**
 * The placeholders of a decision record, an error for each block that holds one. A record states
 * the data behind a choice, so text that is still to come must not land in it.
 */
export function recordPlaceholders(md: string): StyleFinding[] {
	const findings: StyleFinding[] = [];
	for (const block of blocks(md)) {
		const text = visibleText(block.text);
		const placeholder = PLACEHOLDER.exec(text)?.[0];
		if (placeholder)
			findings.push({
				rule: 'placeholder',
				severity: 'error',
				line: block.line,
				excerpt: excerptOf(text),
				message: `"${placeholder}" holds the place of text still to come: write that text, or put a name that is code in code format.`,
			});
	}
	return findings;
}

export function checkDocsStyle(md: string, audience: DocsAudience = 'users'): StyleFinding[] {
	const findings: StyleFinding[] = [];
	const add = (
		rule: string,
		severity: StyleSeverity,
		line: number,
		text: string,
		message: string,
	) => findings.push({ rule, severity, line, excerpt: excerptOf(text), message });

	// Code blocks too: a command in a code block is the one readers copy.
	const lines = md.split('\n');
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? '';
		if (mentionsWrongCli(line))
			add(
				'cli_command',
				'error',
				index + 1,
				line,
				'Run the command line tool as `bunx @null3d/cli <command>`.',
			);
		if (audience === 'users' && mentionsOtherPackageManager(line))
			add(
				'package_manager',
				'error',
				index + 1,
				line,
				'Show the command with Bun: `bun add`, `bun install`, `bun run` or `bunx`.',
			);
	}

	for (const [line, message] of detailsBlockProblems(md))
		add('details_block', 'error', line, lines[line - 1] ?? '', message);

	for (const block of blocks(md)) {
		const text = visibleText(block.text);
		const raw = block.text;

		if (text.includes('—') || / – /.test(text)) {
			add(
				'dash',
				'error',
				block.line,
				text,
				'Replace the dash with a comma, a colon, parentheses or a new sentence.',
			);
		}
		if (/[“”‘’]/.test(text)) {
			add('curly_quote', 'error', block.line, text, 'Use straight quotes and apostrophes.');
		}
		const british = britishSpelling(text);
		if (british)
			add(
				'british_spelling',
				'warning',
				block.line,
				text,
				`"${british}" is a British spelling; the docs spell words the American way.`,
			);
		const misspelled = misspelledEngineName(text);
		if (misspelled)
			add(
				'engine_name',
				'error',
				block.line,
				text,
				`Write the engine's name as null3D, not "${misspelled}". Names that are code, such as \`@null3d/engine\`, stay lowercase in code format.`,
			);
		const chatbot = findPhrase(text, CHATBOT_PHRASES);
		if (chatbot)
			add(
				'chatbot_phrase',
				'error',
				block.line,
				text,
				`Remove "${chatbot}": the page speaks for itself.`,
			);
		if (mentionsPrivatePlan(raw)) {
			add(
				'private_plan',
				'error',
				block.line,
				raw,
				"Published files never point at the maintainers' private plan and records.",
			);
		}
		if (audience === 'users' && mentionsMaintainerGuide(raw)) {
			add(
				'maintainer_guide',
				'error',
				block.line,
				raw,
				'Public docs never point at the maintainer guides in .dev/, which are for contributors.',
			);
		}
		if (tracksTask(text)) {
			add(
				'task_status',
				'error',
				block.line,
				text,
				'State what the engine does or lacks as a present fact. Tasks belong in pull requests and issues (AGENTS.md, hard rule 48).',
			);
		}
		if (audience === 'users') {
			if (mentionsBuildProcess(raw)) {
				add(
					'build_process',
					'error',
					block.line,
					raw,
					'Published docs speak to developers who use the engine. Drop the build process, or give the reason that matters to them.',
				);
			} else if (MILESTONE_NAME.test(text)) {
				add(
					'milestone_name',
					'warning',
					block.line,
					text,
					'Drop the milestone name, or name the release (0.1, 0.2) instead.',
				);
			}
		}

		const date = block.kind === 'table' ? undefined : calendarDate(text);
		if (date && !raw.includes(`<!-- ${OUTSIDE_DATE} -->`))
			add(
				'dated_history',
				'error',
				block.line,
				text,
				`State what holds now, without "${date}": git keeps the history (AGENTS.md, hard rule 41). An outside date that the reader needs carries <!-- ${OUTSIDE_DATE} --> in its paragraph.`,
			);

		if (block.kind === 'heading') {
			if (EMOJI.test(text))
				add('heading_emoji', 'error', block.line, text, 'Remove the emoji from the heading.');
			if (isTitleCase(text))
				add('title_case', 'warning', block.line, text, 'Use sentence case in headings.');
			continue;
		}
		if (block.kind === 'table') continue;

		const sentences = text.split(SENTENCE_BREAK).filter((s) => s.trim() !== '');
		const marker = HTML_MARKER_BLOCK.test(raw) || text.trim() === '';
		if (!marker) {
			const words = wordsIn(text);
			if (words > MAX_PARAGRAPH_WORDS || sentences.length > MAX_PARAGRAPH_SENTENCES) {
				const count = sentences.length === 1 ? 'sentence' : 'sentences';
				add(
					'long_paragraph',
					'warning',
					block.line,
					text,
					`This paragraph has ${words} words and ${sentences.length} ${count}; split it (at most ${MAX_PARAGRAPH_WORDS} words and ${MAX_PARAGRAPH_SENTENCES} sentences).`,
				);
			}
		}
		for (const sentence of sentences) {
			const words = wordsIn(sentence);
			if (words > MAX_SENTENCE_WORDS) {
				add(
					'long_sentence',
					'warning',
					block.line,
					sentence,
					`This sentence has ${words} words; split it (at most ${MAX_SENTENCE_WORDS}).`,
				);
			}
		}
		const stock = findPhrase(text, STOCK_WORDS);
		if (stock)
			add(
				'stock_word',
				'warning',
				block.line,
				text,
				`"${stock}" is a stock phrase; say what you mean plainly.`,
			);
		const hedge = findPhrase(text, HEDGES);
		if (hedge)
			add(
				'hedge',
				'warning',
				block.line,
				text,
				`"${hedge}" weakens the claim; state when it holds, or cut it.`,
			);
		if (
			/\bnot (just|only|merely)\b[^.]*\bbut\b/i.test(text) ||
			/\bisn't\b[^.]*,\s*it's\b/i.test(text)
		) {
			add(
				'not_x_but_y',
				'warning',
				block.line,
				text,
				'State the point directly instead of contrasting it with a claim nobody made.',
			);
		}
	}
	return findings.sort((a, b) => a.line - b.line);
}

/**
 * Every style finding in a commit subject, which becomes a line of the release notes. The
 * published docs' rules apply, apart from the rule on dates, since the notes are a log by design.
 * A reference to the maintainers' own records blocks, because readers cannot look it up.
 */
export function checkSubject(subject: string): StyleFinding[] {
	const findings = checkDocsStyle(subject).filter(
		(f) => f.rule !== 'milestone_name' && f.rule !== 'dated_history',
	);
	const add = (message: string) =>
		findings.push({
			rule: 'internal_reference',
			severity: 'error',
			line: 1,
			excerpt: excerptOf(subject),
			message,
		});
	for (const ref of internalReferences(subject).filter((r) => !mentionsBuildProcess(r)))
		add(
			`Readers of the release notes cannot look up "${ref}". Describe the change itself, and name the record in the commit body.`,
		);
	const scope = MILESTONE_SCOPE.exec(subject)?.[1];
	if (scope)
		add(
			`The scope "${scope}" names a milestone. Name the part of the project that the change touches.`,
		);
	return findings;
}
