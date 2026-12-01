// Finds text that names a maintainer's own computer or its folders, which the repository keeps
// out so that it reads the same for every developer (.dev/decisions/D-260-open-source-readiness.md).
// Text names a computer by its kind instead: "a Mac with an Apple GPU", "a computer with a GPU of
// its own", "macOS" for the platform, or "this computer" for the one that runs a script. A device
// that a measurement ran on keeps its model, such as "a MacBook Pro M5 Max", since the model is the
// fact. A path is given within the repository, such as `target/runs/<run>`.

/** A place in a text that names a maintainer's own computer or one of its folders. */
export interface MachineReference {
	/** The line it starts on, from 1. */
	line: number;
	/** The words that name it, with any line break between them as a space. */
	text: string;
	/** What to write instead. */
	fix: string;
}

/**
 * The user names of home folders that tests and examples use as placeholders, or that macOS keeps
 * for everyone: none of them is a person's own computer.
 */
const PLACEHOLDER_USERS = new Set([
	'someone',
	'some one',
	'Shared',
	'runner',
	'username',
	'YOU',
	'you',
	'user',
]);

/**
 * The words that may sit between an article and the name of a computer when a comment wraps
 * between them: white space and the comment markers of the repository's languages.
 */
const BETWEEN = String.raw`(?:\s|//|#|\*)+`;

/** A person whose own computer a text might name, with a straight or a typographic possessive. */
const PERSON = String.raw`(?:[Oo]wner|[Mm]aintainer)(?:'s|’s|s')?`;

/**
 * A Mac, MacBook, MacBook Pro or iMac after "the", "this", "that", "our" or "my", with or without
 * the owner's name between: one known computer. The trailer that names the real-GPU references is
 * the one word that may follow.
 */
const DEFINITE_MAC = new RegExp(
	String.raw`\b(?:[Tt]he|[Tt]his|[Tt]hat|[Oo]ur|[Mm]y)${BETWEEN}(?:${PERSON}${BETWEEN})?(?:Mac(?:Book(?: Pro| Air)?)?|iMac)\b(?!-References)`,
	'g',
);

/** A computer, by any of its names, after a person's name or possessive, whatever the article. */
const OWNERS_COMPUTER = new RegExp(
	String.raw`\b${PERSON}\s+(?:Mac(?:Book(?: Pro| Air)?)?|iMac|machine|computer|laptop|desktop)\b`,
	'g',
);

/** The phrase for the one computer that a rule or a figure was measured on, with "the" before it. */
const DEVELOPMENT_MACHINE = /\b[Tt]he\s+development\s+(?:machine|Mac)\b/g;

/** A macOS home folder, by the user name that follows `/Users/`. */
const HOME_FOLDER = /\/Users\/([^/\n`'"()[\]<>]+)/g;

const DEFINITE_FIX =
	'Name the kind of computer: "a Mac with an Apple GPU", "macOS" for the platform, or "this computer" for the one that runs a script.';
const OWNERS_FIX =
	'Name the kind of computer, such as "a Mac" or "a MacBook Pro M5 Max", not whose it is.';
const DEVELOPMENT_FIX = 'Write "a developer\'s computer" or "a computer with a GPU of its own".';
const HOME_FIX =
	'Give the path within the repository, such as `target/runs/<run>`, or describe the folder, such as "a separate copy of the repository".';

/** True for a home folder's user name that names no person: a placeholder or a variable. */
function isPlaceholderUser(user: string): boolean {
	const name = user.trim();
	return PLACEHOLDER_USERS.has(name) || name.startsWith('$') || name.startsWith('{');
}

/** Each place in `text` that names a maintainer's own computer or one of its folders, in order. */
export function machineReferences(text: string): MachineReference[] {
	const found: { at: number; end: number; text: string; fix: string }[] = [];
	const collect = (pattern: RegExp, fix: string, keep: (match: RegExpMatchArray) => boolean) => {
		for (const match of text.matchAll(pattern)) {
			const at = match.index ?? 0;
			const end = at + match[0].length;
			// An owner and its Mac are one finding: a later pattern skips what an earlier one found.
			const inside = found.some((earlier) => at >= earlier.at && end <= earlier.end);
			if (!inside && keep(match)) found.push({ at, end, text: match[0], fix });
		}
	};
	collect(DEFINITE_MAC, DEFINITE_FIX, () => true);
	collect(OWNERS_COMPUTER, OWNERS_FIX, () => true);
	collect(DEVELOPMENT_MACHINE, DEVELOPMENT_FIX, () => true);
	collect(HOME_FOLDER, HOME_FIX, (match) => !isPlaceholderUser(match[1] ?? ''));
	found.sort((a, b) => a.at - b.at);
	return found.map(({ at, text: words, fix }) => ({
		line: lineAt(text, at),
		text: words.replace(/\s+/g, ' '),
		fix,
	}));
}

/** The line, from 1, that holds the character at `offset`. */
function lineAt(text: string, offset: number): number {
	let line = 1;
	for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) line++;
	return line;
}
