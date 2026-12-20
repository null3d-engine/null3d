// Plants invented names in small archives. No test holds a name of a real computer.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import {
	type Computer,
	privateDataIn,
	refusePrivateData,
	searchTerms,
	thisComputer,
} from './private-data';

/**
 * The folder of macOS's home folders. The invented paths are built from it, so this file holds none of
 * them as written, and a search of the repository for home folders finds none here.
 */
const USERS = ['', 'Users'].join('/');

/** A computer whose names are long enough to count on their own. */
const LONG: Computer = {
	homes: [`${USERS}/quillfeather`],
	user: 'quillfeather',
	names: ['Quillfeathers-Mill.local', 'Quillfeathers-Mill'],
	mails: ['Post@feather-mill.test'],
};
/** A computer of which an app can hold only the home folder. */
const HOME_ONLY: Computer = { homes: LONG.homes, user: 'another-account', names: [], mails: [] };
/** A computer whose names are so short that they turn up by chance. */
const SHORT: Computer = { homes: [`${USERS}/qix`], user: 'qix', names: ['zeb'], mails: ['q@x.io'] };

interface File {
	readonly name: string;
	readonly bytes: Buffer;
	/** Stored without packing. */
	readonly stored?: boolean;
}

/** A zip archive with the files, and with text between the last file and the list of files. */
function zip(files: readonly File[], between = ''): Buffer {
	const local: Buffer[] = [];
	const list: Buffer[] = [];
	let at = 0;
	for (const { name, bytes, stored } of files) {
		const body = stored ? bytes : deflateRawSync(bytes);
		const title = Buffer.from(name);
		const head = Buffer.alloc(30);
		head.writeUInt32LE(0x04034b50, 0);
		head.writeUInt16LE(title.length, 26);
		const entry = Buffer.alloc(46);
		entry.writeUInt32LE(0x02014b50, 0);
		entry.writeUInt16LE(stored ? 0 : 8, 10);
		entry.writeUInt32LE(body.length, 20);
		entry.writeUInt32LE(bytes.length, 24);
		entry.writeUInt16LE(title.length, 28);
		entry.writeUInt32LE(at, 42);
		local.push(head, title, body);
		list.push(entry, title);
		at += head.length + title.length + body.length;
	}
	const gap = Buffer.from(between);
	const listed = Buffer.concat(list);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(listed.length, 12);
	end.writeUInt32LE(at + gap.length, 16);
	return Buffer.concat([...local, gap, listed, end]);
}

const text = (value: string) => Buffer.from(value);
const app = (name: string, bytes: Buffer, stored = false) => zip([{ name, bytes, stored }]);
const foundIn = (bytes: Buffer, computer = HOME_ONLY) =>
	privateDataIn(bytes, { computer }).found.map((place) => place.text);

const PATH = `at ${USERS}/quillfeather/games/creek/main.ts:4`;
const HOME = 'the path of the home folder';

describe('the search finds a planted home folder', () => {
	const wasm = (body: Buffer) => Buffer.concat([text('\0asm\x01\0\0\0'), body]);
	const places: [string, Buffer, string][] = [
		['plain text', app('assets/boot.js', text(PATH)), `assets/boot.js holds ${HOME} at byte 4`],
		[
			'a stored library',
			app('lib/host.so', text(PATH), true),
			`lib/host.so holds ${HOME} at byte 4`,
		],
		['a .wasm file', app('core.wasm', wasm(text(PATH))), `core.wasm holds ${HOME} at byte 12`],
		[
			'packed data inside a .wasm file',
			app('core.wasm', wasm(deflateSync(text(PATH)))),
			`core.wasm > the packed data at byte 8 holds ${HOME} at byte 4`,
		],
		[
			'a gzip file',
			app('scene.json.gz', gzipSync(text(PATH))),
			`scene.json.gz > the packed data at byte 0 holds ${HOME} at byte 4`,
		],
		[
			'a Brotli file',
			app('core.wasm.br', brotliCompressSync(text(`${'let a = 1;\n'.repeat(50)}${PATH}`))),
			`core.wasm.br > its Brotli data holds ${HOME} at byte 554`,
		],
		[
			'an archive inside the app',
			app('classes.jar', app('A.class', text(PATH))),
			`classes.jar > A.class holds ${HOME} at byte 4`,
		],
		[
			'a gzip file inside an archive inside the app',
			app('inner.zip', app('a.bin', Buffer.concat([text('head'), gzipSync(text(PATH))]))),
			`inner.zip > a.bin > the packed data at byte 4 holds ${HOME} at byte 4`,
		],
		[
			'16-bit text',
			app('resources.arsc', Buffer.from(PATH, 'utf16le')),
			`resources.arsc holds ${HOME} at byte 8`,
		],
		[
			'a URL',
			app('a.js', text('file%3A%2F%2F%2FUsers%2Fquillfeather%2Fa')),
			`a.js holds ${HOME} at byte 16`,
		],
		[
			'JSON',
			app('a.json', text('"\\/Users\\/quillfeather\\/a"')),
			`a.json holds ${HOME} at byte 3`,
		],
	];
	for (const [where, bytes, message] of places)
		test(`in ${where}`, () => expect(foundIn(bytes)).toEqual([message]));

	test('in a zlib stream of every window size and level', () => {
		for (const windowBits of [9, 10, 11, 12, 13, 14, 15])
			for (const level of [1, 5, 6, 9]) {
				const packed = deflateSync(text(`${'let a = 1;\n'.repeat(50)}${PATH}`), {
					windowBits,
					level,
				});
				const found = foundIn(app('a.png', Buffer.concat([text('head'), packed]), true));
				expect(found).toEqual([`a.png > the packed data at byte 4 holds ${HOME} at byte 554`]);
			}
	});
	test('in a URL that writes its codes in small letters', () => {
		expect(foundIn(app('a.js', text('file%3a%2f%2f%2fUsers%2fquillfeather%2fa')))).toEqual([
			`a.js holds ${HOME} at byte 16`,
		]);
	});
	test('as the name of one folder', () => {
		const computer = { ...HOME_ONLY, homes: [`${USERS}/quill.feather`] };
		for (const name of ['-Users-quill-feather-dev-app', '_Users_quill.feather_dev_app'])
			expect(foundIn(app('a.js', text(`/tmp/${name}/a.js`)), computer)).toEqual([
				`a.js holds ${HOME}, as a folder name at byte 5`,
			]);
		const page = { ...HOME_ONLY, homes: ['/home/page'] };
		expect(foundIn(app('a.css', text('home-page .my-home-page _home_page')), page)).toEqual([]);
	});
	test('in a source map in base64, wherever the path starts', () => {
		for (const start of ['', 'a', 'ab']) {
			const map = text(`${start}${PATH}`).toString('base64');
			const found = foundIn(
				app('a.js', text(`//# sourceMappingURL=data:application/json;base64,${map}`)),
			);
			expect(found).toHaveLength(1);
			expect(found[0]).toStartWith(`a.js holds ${HOME}, in base64`);
		}
	});
	test("in the app's signature, between the files and their list", () => {
		const signed = zip([{ name: 'a.js', bytes: text('clean') }], PATH);
		expect(foundIn(signed)).toEqual([`the part outside its files holds ${HOME} at byte 4`]);
	});
	test('in a file of another kind than an archive', () =>
		expect(foundIn(text(PATH))).toEqual([`the file holds ${HOME} at byte 4`]));
	test('of a Windows computer, in each spelling', () => {
		const computer = {
			homes: ['C:\\Users\\quillfeather'],
			user: 'quillfeather',
			names: [],
			mails: [],
		};
		for (const path of [
			'C:\\Users\\quillfeather\\a',
			'C:\\\\Users\\\\quillfeather\\\\a',
			`C:${USERS}/quillfeather/a`,
		])
			expect(foundIn(app('a.js', text(path)), computer)[0]).toContain(HOME);
	});
});

describe('when a name counts', () => {
	const clean = (words: string, computer: Computer) =>
		expect(foundIn(app('a.js', text(words)), computer)).toEqual([]);
	const holds = (words: string, kind: string, computer: Computer) =>
		expect(foundIn(app('a.js', text(words)), computer)).toEqual([
			expect.stringContaining(`a.js holds ${kind}`),
		]);

	test('a long name counts as a whole word only', () => {
		holds('built by quillfeather.', 'the user name', LONG);
		holds('on Quillfeathers-Mill now', "the computer's name", LONG);
		holds('on quillfeathers-mill now', "the computer's name", LONG);
		expect(foundIn(app('a.js', text(PATH)), LONG)).toEqual([
			`a.js holds ${HOME} at byte 4`,
			'a.js holds the user name at byte 10',
		]);
		clean('quillfeathering myquillfeather quillfeather2', LONG);
	});
	test('the mail address counts in each letter case, in a URL and in base64', () => {
		const kind = 'the mail address of the git settings';
		holds('by Post@feather-mill.test, 2020', kind, LONG);
		holds('by post@feather-mill.test, 2020', kind, LONG);
		holds('mailto=Post%40feather-mill.test&a', kind, LONG);
		for (const start of ['', 'a', 'ab']) {
			const coded = text(`${start}Post@feather-mill.test`).toString('base64');
			holds(`"${coded}"`, `${kind}, in base64`, LONG);
		}
		clean('outpost@feather-mill.test Post@feather-mill.tests', LONG);
	});
	test('every mail address of the git settings counts', () => {
		const computer = { ...LONG, mails: ['work@feather-mill.test', 'home@feather-mill.test', ''] };
		for (const mail of ['work', 'home'])
			holds(`${mail}@feather-mill.test`, 'the mail address of the git settings', computer);
	});
	test('the log says when no mail address is searched for', () => {
		const line = (computer: Computer) =>
			refusePrivateData('the app', app('a.js', text('q@x.io')), { computer });
		expect(line(SHORT)).toContain('a mail address, because it is too short');
		expect(line(HOME_ONLY)).toContain('the mail address, because the git settings have none');
		expect(line(LONG)).not.toContain('mail address');
	});
	test('a short user name stops no build by chance', () => {
		clean(`qix /qix/ qix@example.test {"qix":1} ${USERS}/qixel/a`, SHORT);
		holds(`${USERS}/qix/a`, HOME, SHORT);
		holds('/home/qix/a', 'the user name in a home folder', SHORT);
	});
	test('a short computer name counts in an address', () => {
		clean('zeb zeb-like', SHORT);
		holds('http://zeb.local:8004/', "the computer's name", { ...SHORT, user: 'q' });
	});
	test('a name that many computers share stops no build', () => {
		const computer = {
			homes: [`${USERS}/developer`],
			user: 'developer',
			names: ['MacBook-Pro-2.local', 'MacBook-Pro-2', 'localhost', '192.168.1.5'],
			mails: [],
		};
		clean('a developer with a MacBook-Pro-2 on localhost, 192.168.1.5', computer);
		holds(`${USERS}/developer/a`, HOME, computer);
	});
	test('a home folder that names nobody is left out, and the log says so', () => {
		const computer = { homes: ['/root', '/'], user: '', names: ['localhost'], mails: [] };
		clean('/root/a', computer);
		expect(refusePrivateData('the app', app('a.js', text('a')), { computer })).toContain(
			'not searched: the home folder, whose path names nobody; the user name, which the system does not give; ',
		);
	});
	test('the rest of the app passes', () =>
		clean('/Users/someone/a /home/runner/b x^y\x1f\x8b\x08 not packed', LONG));
});

describe('the search fails safe', () => {
	test('a packed file that does not open stops the app', () => {
		for (const name of ['a.js.br', 'a.js.gz'])
			expect(() => foundIn(app(name, text('not packed')))).toThrow(`${name} does not open`);
	});
	test('an archive that is packed too deep stops the app', () => {
		let inner = app('a.js', text('clean'));
		for (let level = 0; level < 8; level++) inner = app('a.zip', inner);
		expect(() => foundIn(inner)).toThrow('is packed too deep');
	});
});

describe('the build of a game maker', () => {
	const warnings: string[] = [];
	const warn = (message: string) => warnings.push(message);
	const build = (words: string) => {
		warnings.length = 0;
		return refusePrivateData('the live APK', app('about.js', text(words)), {
			computer: LONG,
			warn,
		});
	};
	test('goes on with a warning for a name or a mail address', () => {
		const words = 'Write to Post@feather-mill.test, or to quillfeather on Quillfeathers-Mill';
		expect(build(words)).toStartWith('the live APK: no path of a home folder in 2 parts');
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toStartWith(
			'WARNING: the live APK holds names of this computer or its user',
		);
		expect(warnings[0]).toEndWith(
			[
				'',
				'about.js holds the user name at byte 39',
				"about.js holds the computer's name at byte 55",
				'about.js holds the mail address of the git settings at byte 9',
			].join('\n- '),
		);
		expect(warnings[0]?.toLowerCase()).not.toMatch(/quillfeather|feather-mill/);
	});
	test('stops for the path of a home folder in each form', () => {
		const base64 = text(PATH).toString('base64');
		for (const words of [PATH, base64, '-Users-quillfeather-dev', '/home/quillfeather/dev'])
			expect(() => build(words)).toThrow('the live APK holds private data of this computer');
	});
	test('gives no warning for a clean app', () => {
		expect(build('clean')).toBe('the live APK: no private data of this computer in 2 parts');
		expect(warnings).toEqual([]);
	});
});

describe('the refusal', () => {
	test('never prints a value, not even from the name of a file', () => {
		const files = [
			'Users/quillfeather/a.js',
			'quillfeather/b.js',
			'on/Quillfeathers-Mill/c.js',
			'post@feather-mill.test/d.js',
		];
		const bytes = zip(
			files.map((name) => ({ name, bytes: text(`${PATH} Post@feather-mill.test`) })),
		);
		let message = '';
		try {
			refusePrivateData('the live APK', bytes, { computer: LONG });
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toStartWith(
			'the live APK holds private data of this computer, so it must not leave it:\n- <private>/a.js holds',
		);
		expect(message).toContain('holds the mail address of the git settings at byte');
		expect(message).toContain('<private>/d.js holds');
		expect(message.toLowerCase()).not.toMatch(/quillfeather|feather-mill/);
	});
	test('lists a part of many places and counts the rest', () => {
		const many = Array.from({ length: 25 }, (_, i) => ({ name: `${i}.js`, bytes: text(PATH) }));
		expect(() => refusePrivateData('the app', zip(many), { computer: HOME_ONLY })).toThrow(
			'and 5 more places',
		);
	});
	test('a clean app passes with a line for the log', () =>
		expect(refusePrivateData('the app', app('a.js', text('clean')), { computer: LONG })).toBe(
			'the app: no private data of this computer in 2 parts',
		));
	test('a library with a pinned hash is left out, and only that one', () => {
		const library = text(PATH);
		const pinned = new Set([createHash('sha256').update(library).digest('hex')]);
		const search = (bytes: Buffer) => privateDataIn(bytes, { computer: HOME_ONLY, pinned }).found;
		expect(
			refusePrivateData('the app', app('lib/dawn.so', library, true), { computer: LONG, pinned }),
		).toEndWith('; not searched: lib/dawn.so, which equals its pinned release');
		expect(search(app('lib/dawn.so', library, true))).toEqual([]);
		expect(search(app('lib/dawn.so', text(`${PATH}1`), true))).toHaveLength(1);
	});
});

test('the values come from this computer', () => {
	const computer = thisComputer();
	expect(computer.homes).toContain(homedir());
	expect(searchTerms(computer).terms.length).toBeGreaterThan(0);
});
