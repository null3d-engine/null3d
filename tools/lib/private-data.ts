// Searches a built app for private data of the computer that built it: the path of the home folder,
// the user name, the computer's name and the mail address in the git settings. The Android build
// searches each app that it makes, the test tools search each app that they pack, and every upload to a
// device cloud searches the app again. A game can name its maker on purpose, so the build stops only for
// the path of a home folder and warns of the rest. The test tools and the uploads stop for everything.
//
// The values come from the computer at run time, so no file of the repository holds one. A message
// names the file inside the app and the kind of value, and never the value.
//
// The search opens zip archives inside the app, also one inside another, files named .gz or .br, and
// gzip and zlib streams at any place in a file, such as in a library, a picture or a .wasm file. It
// reads plain text, 16-bit text, paths in the spellings of URLs and JSON, a home folder as the name of
// one folder, such as -home-name-project, and a home folder or mail address inside base64 text. It
// cannot see these:
// - text in any other packed or encrypted form: Brotli data without the .br ending, Zstandard and LZ4
//   data, a zip archive inside another file, or packed data inside base64 text;
// - a value that the program joins from pieces, or that a .wasm file keeps in two data segments;
// - a home folder with a letter or a digit right after it, as where a library keeps its texts side by
//   side, because it looks like the folder of another account;
// - a path or a user name in another letter case;
// - other spellings of a path: coded twice, with \u002F, with a double slash, or in 32-bit text;
// - text in the pixels of a picture or in a sound;
// - a name that is too short or too common to search on its own, which the rule below leaves out;
// - private data of anyone else, such as another mail address, a key or the folder of another
//   computer.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { brotliDecompressSync, constants, gunzipSync, inflateSync } from 'node:zlib';
import { readZipEntries, readZipEntryBytes } from './native-16kb.ts';

/** The names that this computer goes by. */
export interface Computer {
	/** The home folder's path, in each form that the system gives. */
	readonly homes: readonly string[];
	readonly user: string;
	/** The host name and the name that the system shows. */
	readonly names: readonly string[];
	/** The mail addresses in the git settings. */
	readonly mails: readonly string[];
}

/** One place in an app that holds a value. */
export interface Place {
	/** The file inside the app and the kind of value, for a message. */
	readonly text: string;
	/** True for the path of a home folder, which no app holds on purpose. */
	readonly path: boolean;
}

/** One text to look for. */
interface Term {
	/** What the text tells, for a message. */
	readonly kind: string;
	/** True for the path of a home folder. */
	readonly path: boolean;
	readonly text: string;
	/** True when a letter or a digit right before the text makes it part of another word. */
	readonly whole: boolean;
	/** True when a letter or a digit right after the text does not matter, as in base64 text. */
	readonly open?: boolean;
}

export interface SearchOptions {
	/** The computer whose names to look for. This one by default. */
	readonly computer?: Computer;
	/**
	 * The SHA-256 of files that the caller checked against a pinned release of another project. Such a
	 * file can name the folders of its own build, which can equal this computer's on a build service.
	 */
	readonly pinned?: ReadonlySet<string>;
	/**
	 * Takes the warning about names and mail addresses in an app that someone builds for themselves.
	 * Without it they stop the app, as the path of a home folder always does.
	 */
	readonly warn?: (message: string) => void;
}

/**
 * The least length of a name that counts on its own. An app holds hundreds of millions of bytes, so a
 * name of a few letters turns up by chance, and many short names are also words or parts of code.
 */
const LEAST_NAME = 8;
/**
 * Names that many computers and accounts share, without signs and end numbers. They tell nothing about
 * a person, and an app can hold them as plain words.
 */
const SHARED_NAMES = new Set([
	'administrator',
	'buildkite',
	'codespace',
	'developer',
	'localhost',
	'macbook',
	'macbookair',
	'macbookpro',
	'macmini',
	'macstudio',
]);
/** How deep packed data may lie inside packed data. */
const MOST_LEVELS = 6;
/** The most bytes that one packed part may open to. */
const MOST_BYTES = 1 << 30;
/** The most places that one message lists. */
const MOST_LISTED = 20;

/** Whether many computers or accounts have this name. The part of a host name after its first dot says nothing. */
function isShared(name: string): boolean {
	const bare = (name.split('.')[0] ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
	const told = bare.replace(/\d+$/, '');
	return told === '' || SHARED_NAMES.has(told);
}

/** Whether a name counts wherever it stands as a word of its own. */
const countsAlone = (name: string) => name.length >= LEAST_NAME && !isShared(name);

/** The system's record of the account, or undefined in a container that has none. */
function accountOf(): { homedir: string | null; username: string } | undefined {
	try {
		return userInfo();
	} catch {
		return undefined;
	}
}

/** The folder that a path leads to when a link stands in it, or the path itself. */
function withoutLinks(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/**
 * The mail addresses in the git settings of the computer, the account and this repository, wherever
 * the program was started. Git gives only these values, since other settings can hold a token.
 */
function mailAddresses(): string[] {
	const stdio: ['ignore', 'pipe', 'ignore'] = ['ignore', 'pipe', 'ignore'];
	try {
		const given = execFileSync('git', ['config', '--get-all', 'user.email'], {
			cwd: import.meta.dirname,
			encoding: 'utf8',
			stdio,
		});
		return given.split('\n').map((line) => line.trim());
	} catch {
		// Without an address, git ends with an error.
		return [];
	}
}

/** Reads the names of this computer. */
export function thisComputer(): Computer {
	const account = accountOf();
	const names = [hostname(), hostname().split('.')[0] ?? ''];
	if (process.platform === 'darwin')
		try {
			const shown = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8' });
			names.push(shown.trim());
		} catch {
			// A Mac without a shown name has only its host name.
		}
	const homes = [homedir(), withoutLinks(homedir()), account?.homedir ?? ''];
	return { homes, user: account?.username ?? '', names, mails: mailAddresses() };
}

/** A path without its first and last slashes, in the spellings that code, JSON and URLs give it. */
function spellings(path: string): string[] {
	const inner = path.replace(/^[\\/]+|[\\/]+$/g, '');
	const forward = inner.replaceAll('\\', '/');
	const coded = [encodeURI(forward), encodeURIComponent(forward), encodeURIComponent(inner)];
	return [
		inner,
		forward,
		inner.replaceAll('\\', '\\\\'),
		forward.replaceAll('/', '\\/'),
		...coded,
		// A URL may write the letters of a code in either case.
		...coded.map((text) => text.replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase())),
	];
}

/**
 * The path as one folder name, as tools name the folder that they keep for a project. The sign on each
 * side belongs to the text, so plain words with a dash between them do not count.
 */
function asFolderNames(path: string): string[] {
	const inside = `${path.replace(/^[A-Za-z]:|[\\/]+$/g, '')}/`;
	return [
		inside.replace(/[\\/. ]/g, '-'),
		inside.replace(/[^A-Za-z0-9]/g, '-'),
		inside.replace(/[\\/]/g, '_'),
	];
}

/** The base64 text that every file holds that encodes `text`, for each of the three places it can start. */
function base64Forms(text: string): string[] {
	const bytes = Buffer.from(text);
	return [0, 1, 2].map((shift) => {
		const coded = Buffer.concat([Buffer.alloc(shift), bytes]).toString('base64');
		// The first and the last characters also hold bits of the neighbours.
		const from = Math.ceil((shift * 8) / 6);
		return coded.slice(from, Math.floor(((shift + bytes.length) * 8) / 6));
	});
}

/** The texts to look for, and what the search leaves out and why. */
export function searchTerms(computer: Computer): { terms: Term[]; leftOut: string[] } {
	const { user } = computer;
	const terms: Term[] = [];
	const leftOut: string[] = [];
	const add = (kind: string, text: string, rest: Pick<Term, 'path' | 'whole' | 'open'>) => {
		if (!terms.some((term) => term.text === text)) terms.push({ kind, text, ...rest });
	};
	const path = { path: true, whole: false };
	const coded = { path: true, whole: false, open: true };
	const word = { path: false, whole: true };

	// A home folder such as /root has no name of a person in its path.
	const homes = computer.homes.filter((home) => /[^\\/][\\/]+[^\\/]/.test(home));
	if (homes.length === 0) leftOut.push('the home folder, whose path names nobody');
	for (const home of homes) {
		for (const text of spellings(home)) add('the path of the home folder', text, path);
		for (const text of base64Forms(`${home.replace(/[\\/]+$/, '')}/`))
			add('the path of the home folder, in base64', text, coded);
		for (const text of asFolderNames(home))
			add('the path of the home folder, as a folder name', text, coded);
	}

	if (user === '') leftOut.push('the user name, which the system does not give');
	else {
		// The folder of the same account on another system, as a container mounts it.
		for (const folder of ['/Users', '/home'])
			for (const text of spellings(`${folder}/${user}`))
				add('the user name in a home folder', text, path);
		for (const text of spellings(`\\Users\\${user}`))
			add('the user name in a home folder', text, path);
		if (countsAlone(user)) add('the user name', user, word);
		else leftOut.push('the user name outside a home folder, because it is too short or too common');
	}

	for (const name of new Set(computer.names)) {
		if (isShared(name)) continue;
		// A short name counts together with what stands beside it in an address.
		const forms = countsAlone(name)
			? [name, name.toLowerCase()]
			: [`${name}.local`, `${user}@${name}`].filter(({ length }) => length >= LEAST_NAME);
		for (const text of forms) add("the computer's name", text, word);
	}
	if (!terms.some(({ kind }) => kind === "the computer's name"))
		leftOut.push("the computer's name, because it is too short or too common");

	const mails = computer.mails.filter((mail) => mail !== '');
	const own = mails.filter((mail) => mail.length >= LEAST_NAME);
	if (mails.length === 0) leftOut.push('the mail address, because the git settings have none');
	else if (own.length < mails.length) leftOut.push('a mail address, because it is too short');
	for (const mail of own) {
		const inUrl = encodeURIComponent(mail);
		for (const text of [mail, mail.toLowerCase(), inUrl, inUrl.toLowerCase()])
			add('the mail address of the git settings', text, word);
		for (const text of base64Forms(mail))
			add('the mail address of the git settings, in base64', text, { ...coded, path: false });
	}
	return { terms, leftOut };
}

/** Whether the byte is a letter, a digit or an underscore in plain text. */
const inWord = (byte: number | undefined) =>
	byte !== undefined && /\w/.test(String.fromCharCode(byte));

/** The first place where the data holds the needle and not a longer word, or -1. */
function placeOf(data: Buffer, needle: Buffer, term: Term, width: 1 | 2): number {
	// In 16-bit text the second byte of a plain letter is zero.
	const letter = (at: number) => inWord(data[at]) && (width === 1 || data[at + 1] === 0);
	for (let at = data.indexOf(needle); at >= 0; at = data.indexOf(needle, at + 1)) {
		const before = term.whole && at >= width && letter(at - width);
		const after = !term.open && letter(at + needle.length);
		if (!before && !after) return at;
	}
	return -1;
}

const isZip = (data: Buffer) => data.length > 3 && data.readUInt32LE(0) === 0x04034b50;

const limits = { maxOutputLength: MOST_BYTES };
/** Opens a stream that other data follows, or whose end is missing. */
const loose = { ...limits, finishFlush: constants.Z_SYNC_FLUSH };

/** What a gzip or zlib stream at this place opens to, or undefined when none starts there. */
function openStream(data: Buffer, at: number, name: string): Buffer | undefined {
	const gzip = data[at] === 0x1f;
	try {
		return (gzip ? gunzipSync : inflateSync)(data.subarray(at), loose);
	} catch (error) {
		if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
			throw new Error(`${name} opens to more data than the search for private data can read`);
		return undefined;
	}
}

/**
 * The first bytes of a gzip stream, and the two of a zlib stream for each window size and level. The
 * low half of the first byte names the method, the high half the window size. The bit 0x20 of the
 * second byte asks for a dictionary, which no reader of the app could have. As one number, the two
 * bytes divide by 31.
 */
const STREAM_STARTS: readonly Buffer[] = (() => {
	const starts = [Buffer.from([0x1f, 0x8b, 0x08])];
	for (let first = 0x08; first <= 0x78; first += 0x10)
		for (let second = 0; second < 0x100; second++)
			if ((second & 0x20) === 0 && (first * 0x100 + second) % 31 === 0)
				starts.push(Buffer.from([first, second]));
	return starts;
})();

/** The places where a gzip or zlib stream can start. */
function* streamStarts(data: Buffer): Generator<number> {
	for (const start of STREAM_STARTS)
		for (let at = data.indexOf(start); at >= 0; at = data.indexOf(start, at + 1)) yield at;
}

/** Opens a file whose name says how it is packed. One that does not open could hide anything. */
function openNamed(name: string, open: () => Buffer): Buffer {
	try {
		return open();
	} catch (error) {
		throw new Error(
			`${name} does not open, so the search for private data cannot read it: ${(error as Error).message}`,
		);
	}
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** The parts of an archive outside its files' bytes: the names, the comments and an app's signature. */
function* betweenFiles(archive: Buffer, files: readonly { start: number; end: number }[]) {
	let from = 0;
	for (const { start, end } of files.toSorted((a, b) => a.start - b.start)) {
		if (start > from) yield archive.subarray(from, start);
		from = Math.max(from, end);
	}
	yield archive.subarray(from);
}

/** Searches an app's bytes. Returns how many parts it read, each place that holds a value, and what it left out. */
export function privateDataIn(
	bytes: Uint8Array,
	{ computer = thisComputer(), pinned = new Set() }: SearchOptions = {},
): { parts: number; found: Place[]; leftOut: string[] } {
	const { terms, leftOut } = searchTerms(computer);
	const needles = terms.flatMap((term) => [
		{ term, width: 1 as const, bytes: Buffer.from(term.text) },
		{ term, width: 2 as const, bytes: Buffer.from(term.text, 'utf16le') },
	]);
	// The name of a file inside the app can hold a value too.
	const clean = (name: string) =>
		terms.reduce((text, term) => text.replaceAll(term.text, '<private>'), name);
	const found: Place[] = [];
	let parts = 0;

	const look = (name: string, data: Buffer) => {
		const kinds = new Set<string>();
		for (const { term, width, bytes: needle } of needles) {
			if (kinds.has(term.kind)) continue;
			const at = placeOf(data, needle, term, width);
			if (at < 0) continue;
			kinds.add(term.kind);
			found.push({ text: `${name} holds ${term.kind} at byte ${at}`, path: term.path });
		}
	};

	const search = (name: string, data: Buffer, level: number) => {
		if (level > MOST_LEVELS)
			throw new Error(`${name} is packed too deep for the search for private data`);
		parts++;
		if (isZip(data)) {
			const entries = readZipEntries(data);
			for (const entry of entries) {
				const inner = name === '' ? clean(entry.name) : `${name} > ${clean(entry.name)}`;
				const file = readZipEntryBytes(data, entry);
				if (pinned.size > 0 && pinned.has(sha256(file))) {
					leftOut.push(`${inner}, which equals its pinned release`);
					continue;
				}
				search(inner, file, level + 1);
			}
			const files = entries.map(({ compressedOffset: start, compressedSize: size }) => ({
				start,
				end: start + size,
			}));
			const outside = name === '' ? 'the part outside its files' : `${name}, outside its files,`;
			for (const part of betweenFiles(data, files)) look(outside, part);
			return;
		}
		look(name === '' ? 'the file' : name, data);
		const own = name === '' ? '' : `${name} > `;
		if (name.endsWith('.br')) {
			search(
				`${own}its Brotli data`,
				openNamed(name, () => brotliDecompressSync(data, limits)),
				level + 1,
			);
			return;
		}
		if (name.endsWith('.gz')) openNamed(name, () => gunzipSync(data, limits));
		for (const at of streamStarts(data)) {
			const inner = `${own}the packed data at byte ${at}`;
			const opened = openStream(data, at, inner);
			if (opened && opened.length > 0) search(inner, opened, level + 1);
		}
	};
	search('', Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0);
	return { parts, found, leftOut };
}

/** The places as a list, of which a long one ends with a count. */
function listed(places: readonly Place[]): string {
	const more = places.length - MOST_LISTED;
	const lines = places.slice(0, MOST_LISTED).map(({ text }) => `\n- ${text}`);
	return `${lines.join('')}${more > 0 ? `\n- and ${more} more places` : ''}`;
}

/**
 * Stops when an app holds private data of this computer. With `warn`, only the path of a home folder
 * stops it, and a name or a mail address gives a warning. Returns a line for the log, which also tells
 * what the search left out.
 */
export function refusePrivateData(
	label: string,
	bytes: Uint8Array,
	options: SearchOptions = {},
): string {
	const { parts, found, leftOut } = privateDataIn(bytes, options);
	const { warn } = options;
	const refused = warn ? found.filter(({ path }) => path) : found;
	const allowed = warn ? found.filter(({ path }) => !path) : [];
	if (warn && allowed.length > 0)
		warn(
			`WARNING: ${label} holds names of this computer or its user, which everybody who gets the app can read. If they do not stand there on purpose, take them out:${listed(allowed)}`,
		);
	if (refused.length > 0)
		throw new Error(
			`${label} holds private data of this computer, so it must not leave it:${listed(refused)}`,
		);
	const result =
		allowed.length > 0 ? 'no path of a home folder' : 'no private data of this computer';
	const without = leftOut.length > 0 ? `; not searched: ${leftOut.join('; ')}` : '';
	return `${label}: ${result} in ${parts} parts${without}`;
}
