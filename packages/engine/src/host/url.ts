// URL and URLSearchParams in TypeScript, for the native host where JavaScriptCore has no browser
// URL classes. The web side uses the browser's own classes, so this file is only loaded for the
// native path and its tests.

import { utf8Codec } from './helpers.ts';

const DEFAULT_PORTS: Readonly<Record<string, string>> = {
	http: '80',
	https: '443',
	ws: '80',
	wss: '443',
	ftp: '21',
};
const SPECIAL_SCHEMES = new Set(['http', 'https', 'ws', 'wss', 'ftp', 'file']);
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const HEX = '0123456789ABCDEF';

function stripTabsNewlines(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code !== 0x09 && code !== 0x0a && code !== 0x0d) out += value[i];
	}
	return out;
}

function cleanUrlInput(value: string): string {
	let start = 0;
	let end = value.length;
	while (start < end && value.charCodeAt(start) <= 0x20) start++;
	while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
	return stripTabsNewlines(value.slice(start, end));
}

function parseUrlInput(input: string, baseText?: string): ParsedURL {
	const text = cleanUrlInput(input);
	const base = baseText === undefined ? undefined : cleanUrlInput(baseText);
	if (SCHEME.test(text)) {
		if (/^file:/i.test(text) && !/^file:\/\//i.test(text))
			return resolveFileRelative(text.slice(5), base);
		return parseAbsolute(text);
	}
	if (base !== undefined) return resolveRelative(text, base);
	throw new TypeError(`Invalid URL: ${text}`);
}

function hexByte(byte: number): string {
	return `%${HEX[(byte >> 4) & 15]}${HEX[byte & 15]}`;
}

function isAsciiAlphaNumeric(code: number): boolean {
	return (
		(code >= 0x30 && code <= 0x39) ||
		(code >= 0x41 && code <= 0x5a) ||
		(code >= 0x61 && code <= 0x7a)
	);
}

function utf8Bytes(code: number): number[] {
	if (code < 0x80) return [code];
	if (code < 0x800) return [0xc0 | (code >> 6), 0x80 | (code & 0x3f)];
	if (code < 0x10000)
		return [0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f)];
	return [
		0xf0 | (code >> 18),
		0x80 | ((code >> 12) & 0x3f),
		0x80 | ((code >> 6) & 0x3f),
		0x80 | (code & 0x3f),
	];
}

function percentEncodeCodePoint(
	rawCode: number,
	allowed: (code: number) => boolean,
	out: string[],
): void {
	const code = rawCode >= 0xd800 && rawCode <= 0xdfff ? 0xfffd : rawCode;
	if (allowed(code)) {
		out.push(String.fromCodePoint(code));
		return;
	}
	for (const byte of utf8Bytes(code)) out.push(hexByte(byte));
}

/** The application/x-www-form-urlencoded serializer's percent-encode set. */
function encodeFormComponent(text: string): string {
	const out: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.codePointAt(i) as number;
		if (code > 0xffff) i++;
		if (code === 0x20) {
			out.push('+');
			continue;
		}
		percentEncodeCodePoint(
			code,
			(value) =>
				isAsciiAlphaNumeric(value) ||
				value === 0x2a ||
				value === 0x2d ||
				value === 0x2e ||
				value === 0x5f,
			out,
		);
	}
	return out.join('');
}

function decodeFormComponent(text: string): string {
	let out = '';
	let bytes: number[] = [];
	const flush = () => {
		if (bytes.length === 0) return;
		out += utf8Codec.decode(Uint8Array.from(bytes), false);
		bytes = [];
	};
	for (let i = 0; i < text.length; i++) {
		const char = text.charCodeAt(i);
		if (char === 0x2b) {
			flush();
			out += ' ';
			continue;
		}
		if (
			char === 0x25 &&
			i + 2 < text.length &&
			/[0-9A-Fa-f]/.test(text.charAt(i + 1)) &&
			/[0-9A-Fa-f]/.test(text.charAt(i + 2))
		) {
			bytes.push(Number.parseInt(text.slice(i + 1, i + 3), 16));
			i += 2;
			continue;
		}
		flush();
		out += text.charAt(i);
	}
	flush();
	return out;
}

function isPathAllowed(code: number): boolean {
	return !(
		code <= 0x1f ||
		code > 0x7e ||
		code === 0x20 ||
		code === 0x22 ||
		code === 0x23 ||
		code === 0x3c ||
		code === 0x3e ||
		code === 0x3f ||
		code === 0x5e ||
		code === 0x60 ||
		code === 0x7b ||
		code === 0x7d
	);
}

function encodePath(text: string): string {
	const out: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.codePointAt(i) as number;
		if (code > 0xffff) i++;
		percentEncodeCodePoint(code, isPathAllowed, out);
	}
	return out.join('');
}

function encodeOpaquePath(text: string): string {
	const out: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.codePointAt(i) as number;
		if (code > 0xffff) i++;
		percentEncodeCodePoint(code, (value) => value >= 0x20 && value <= 0x7e, out);
	}
	return out.join('');
}

function encodeQuery(text: string, special: boolean): string {
	const out: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.codePointAt(i) as number;
		if (code > 0xffff) i++;
		percentEncodeCodePoint(
			code,
			(value) =>
				!(
					value <= 0x1f ||
					value > 0x7e ||
					value === 0x20 ||
					value === 0x22 ||
					value === 0x23 ||
					value === 0x3c ||
					value === 0x3e ||
					(special && value === 0x27)
				),
			out,
		);
	}
	return out.join('');
}

function encodeFragment(text: string): string {
	const out: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.codePointAt(i) as number;
		if (code > 0xffff) i++;
		percentEncodeCodePoint(
			code,
			(value) =>
				!(
					value <= 0x1f ||
					value > 0x7e ||
					value === 0x20 ||
					value === 0x22 ||
					value === 0x3c ||
					value === 0x3e ||
					value === 0x60
				),
			out,
		);
	}
	return out.join('');
}

function encodeUserInfo(text: string): string {
	const out: string[] = [];
	for (let i = 0; i < text.length; i++) {
		const code = text.codePointAt(i) as number;
		if (code > 0xffff) i++;
		percentEncodeCodePoint(
			code,
			(value) =>
				!(
					value <= 0x1f ||
					value > 0x7e ||
					value === 0x20 ||
					value === 0x22 ||
					value === 0x23 ||
					value === 0x2f ||
					value === 0x3a ||
					value === 0x3b ||
					value === 0x3c ||
					value === 0x3d ||
					value === 0x3e ||
					value === 0x3f ||
					value === 0x40 ||
					value === 0x5b ||
					value === 0x5c ||
					value === 0x5d ||
					value === 0x5e ||
					value === 0x60 ||
					value === 0x7b ||
					value === 0x7c ||
					value === 0x7d
				),
			out,
		);
	}
	return out.join('');
}

/** The form-encoded query parameters of a URL. */
export class HostURLSearchParams {
	private list: [string, string][];
	private readonly onChange: (() => void) | undefined;

	constructor(
		init?:
			| string
			| HostURLSearchParams
			| URLSearchParams
			| ReadonlyArray<readonly [string, string]>
			| Readonly<Record<string, string>>,
		onChange?: () => void,
	) {
		this.onChange = onChange;
		this.list = [];
		if (init === undefined) return;
		if (typeof init === 'string') {
			const text = init.startsWith('?') ? init.slice(1) : init;
			if (text === '') return;
			for (const part of text.split('&')) {
				if (part === '') continue;
				const at = part.indexOf('=');
				this.list.push([
					decodeFormComponent(at < 0 ? part : part.slice(0, at)),
					at < 0 ? '' : decodeFormComponent(part.slice(at + 1)),
				]);
			}
			return;
		}
		if (Array.isArray(init)) {
			for (const pair of init) this.list.push([String(pair[0]), String(pair[1])]);
			return;
		}
		if (typeof (init as HostURLSearchParams).entries === 'function') {
			for (const [name, value] of (init as HostURLSearchParams).entries())
				this.list.push([name, value]);
			return;
		}
		for (const [name, value] of Object.entries(init as Record<string, string>))
			this.list.push([String(name), String(value)]);
	}

	private changed(): void {
		this.onChange?.();
	}

	append(name: string, value: string): void {
		this.list.push([String(name), String(value)]);
		this.changed();
	}

	delete(name: string, value?: string): void {
		const key = String(name);
		const kept =
			value === undefined
				? this.list.filter(([entry]) => entry !== key)
				: this.list.filter(([entry, val]) => entry !== key || val !== String(value));
		if (kept.length === this.list.length) return;
		this.list = kept;
		this.changed();
	}

	get(name: string): string | null {
		const key = String(name);
		const found = this.list.find(([entry]) => entry === key);
		return found === undefined ? null : (found[1] as string);
	}

	getAll(name: string): string[] {
		const key = String(name);
		return this.list.filter(([entry]) => entry === key).map(([, value]) => value);
	}

	has(name: string, value?: string): boolean {
		const key = String(name);
		return this.list.some(
			([entry, val]) => entry === key && (value === undefined || val === String(value)),
		);
	}

	set(name: string, value: string): void {
		const key = String(name);
		const next = String(value);
		const out: [string, string][] = [];
		let found = false;
		for (const pair of this.list) {
			if (pair[0] !== key) out.push(pair);
			else if (!found) {
				out.push([key, next]);
				found = true;
			}
		}
		if (!found) out.push([key, next]);
		this.list = out;
		this.changed();
	}

	sort(): void {
		this.list.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		this.changed();
	}

	get size(): number {
		return this.list.length;
	}

	*entries(): IterableIterator<[string, string]> {
		for (const pair of this.list) yield [pair[0], pair[1]];
	}

	*keys(): IterableIterator<string> {
		for (const pair of this.list) yield pair[0];
	}

	*values(): IterableIterator<string> {
		for (const pair of this.list) yield pair[1];
	}

	forEach(callback: (value: string, name: string, params: HostURLSearchParams) => void): void {
		for (const pair of this.list) callback(pair[1], pair[0], this);
	}

	[Symbol.iterator](): IterableIterator<[string, string]> {
		return this.entries();
	}

	toString(): string {
		return this.list
			.map(([name, value]) => `${encodeFormComponent(name)}=${encodeFormComponent(value)}`)
			.join('&');
	}
}

interface ParsedURL {
	scheme: string;
	username: string;
	password: string;
	host: string;
	hostname: string;
	port: string;
	pathname: string;
	search: string;
	hash: string;
}

function isSingleDotSegment(segment: string): boolean {
	const lower = segment.toLowerCase();
	return lower === '.' || lower === '%2e';
}

function isDoubleDotSegment(segment: string): boolean {
	const lower = segment.toLowerCase();
	return lower === '..' || lower === '.%2e' || lower === '%2e.' || lower === '%2e%2e';
}

function normalizePath(path: string): string {
	const segments = path.split('/');
	const out: string[] = [];
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i] as string;
		if (isSingleDotSegment(segment)) {
			if (i === segments.length - 1) out.push('');
			continue;
		}
		if (isDoubleDotSegment(segment)) {
			if (out.length > 0) out.pop();
			if (i === segments.length - 1) out.push('');
			continue;
		}
		out.push(segment);
	}
	let result = out.join('/');
	if (!result.startsWith('/')) result = `/${result}`;
	if (result === '') result = '/';
	return result;
}

function resolvePath(rawPath: string, special: boolean): string {
	const slashed = special ? rawPath.replace(/\\/g, '/') : rawPath;
	return encodePath(normalizePath(slashed));
}

function rawSearch(queryText: string, special: boolean): string {
	return `?${encodeQuery(queryText, special)}`;
}

function rawHash(fragmentText: string): string {
	return `#${encodeFragment(fragmentText)}`;
}

function parsePort(portText: string, scheme: string, original: string): string {
	if (portText === '') return '';
	if (!/^[0-9]+$/.test(portText)) throw new TypeError(`Invalid URL: ${original}`);
	const value = Number(portText);
	if (!Number.isFinite(value) || value > 65_535) throw new TypeError(`Invalid URL: ${original}`);
	const port = String(value);
	return DEFAULT_PORTS[scheme] === port ? '' : port;
}

function parseAuthority(authority: string, scheme: string, original: string): ParsedURL {
	const result: ParsedURL = {
		scheme,
		username: '',
		password: '',
		host: '',
		hostname: '',
		port: '',
		pathname: '',
		search: '',
		hash: '',
	};
	let hostPart = authority;
	const at = authority.lastIndexOf('@');
	if (at >= 0) {
		const credentials = authority.slice(0, at);
		hostPart = authority.slice(at + 1);
		const colon = credentials.indexOf(':');
		result.username = encodeUserInfo(colon < 0 ? credentials : credentials.slice(0, colon));
		result.password = colon < 0 ? '' : encodeUserInfo(credentials.slice(colon + 1));
	}
	if (hostPart.startsWith('[')) {
		const close = hostPart.indexOf(']');
		if (close < 0) throw new TypeError(`Invalid URL: ${original}`);
		const address = hostPart.slice(0, close + 1).toLowerCase();
		const rest = hostPart.slice(close + 1);
		if (rest !== '' && !rest.startsWith(':')) throw new TypeError(`Invalid URL: ${original}`);
		result.hostname = address;
		result.port = rest === '' ? '' : parsePort(rest.slice(1), scheme, original);
		result.host = result.port === '' ? result.hostname : `${result.hostname}:${result.port}`;
		return result;
	}
	const colon = hostPart.lastIndexOf(':');
	if (colon >= 0) {
		result.hostname = hostPart.slice(0, colon).toLowerCase();
		result.port = parsePort(hostPart.slice(colon + 1), scheme, original);
	} else {
		result.hostname = hostPart.toLowerCase();
	}
	result.host = result.port === '' ? result.hostname : `${result.hostname}:${result.port}`;
	return result;
}

function parseAbsolute(text: string): ParsedURL {
	const match = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s.exec(text);
	if (!match) throw new TypeError(`Invalid URL: ${text}`);
	const scheme = (match[1] as string).toLowerCase();
	const special = SPECIAL_SCHEMES.has(scheme);
	let rest = match[2] as string;
	const parsed: ParsedURL = {
		scheme,
		username: '',
		password: '',
		host: '',
		hostname: '',
		port: '',
		pathname: '',
		search: '',
		hash: '',
	};
	const hashAt = rest.indexOf('#');
	if (hashAt >= 0) {
		parsed.hash = rawHash(rest.slice(hashAt + 1));
		rest = rest.slice(0, hashAt);
	}
	const queryAt = rest.indexOf('?');
	if (queryAt >= 0) {
		parsed.search = rawSearch(rest.slice(queryAt + 1), special);
		rest = rest.slice(0, queryAt);
	}
	if (special && !rest.startsWith('//')) rest = `//${rest}`;
	if (rest.startsWith('//')) {
		rest = rest.slice(2);
		if (special && scheme !== 'file' && /^[/\\]/.test(rest)) rest = rest.replace(/^[/\\]+/, '');
		const slash = special ? rest.search(/[/\\]/) : rest.indexOf('/');
		const authority = slash < 0 ? rest : rest.slice(0, slash);
		const path = slash < 0 ? '/' : rest.slice(slash);
		const base = parseAuthority(authority, scheme, text);
		base.pathname = resolvePath(path, special);
		base.search = parsed.search;
		base.hash = parsed.hash;
		return base;
	}
	parsed.pathname = encodeOpaquePath(rest);
	return parsed;
}

function serialize(parts: ParsedURL): string {
	const credentials =
		parts.username === '' && parts.password === ''
			? ''
			: `${parts.username}${parts.password === '' ? '' : `:${parts.password}`}@`;
	const authority = parts.host === '' ? '' : `${credentials}${parts.host}`;
	const prefix = SPECIAL_SCHEMES.has(parts.scheme) || authority !== '' ? `//${authority}` : '';
	const pathname =
		SPECIAL_SCHEMES.has(parts.scheme) && parts.pathname === '' ? '/' : parts.pathname;
	return `${parts.scheme}:${prefix}${pathname}${parts.search}${parts.hash}`;
}

/** A URL in TypeScript, with the parts that the engine and its add-ons read. */
export class HostURL {
	private parts: ParsedURL;
	private params: HostURLSearchParams;

	constructor(input: string | URL | HostURL, base?: string | URL | HostURL) {
		this.parts = parseUrlInput(String(input), base === undefined ? undefined : String(base));
		this.params = this.makeParams();
	}

	private makeParams(): HostURLSearchParams {
		return new HostURLSearchParams(this.parts.search, () => {
			const value = this.params.toString();
			this.parts.search = value === '' ? '' : `?${value}`;
		});
	}

	get protocol(): string {
		return `${this.parts.scheme}:`;
	}

	get username(): string {
		return this.parts.username;
	}

	get password(): string {
		return this.parts.password;
	}

	get host(): string {
		return this.parts.host;
	}

	get hostname(): string {
		return this.parts.hostname;
	}

	get port(): string {
		return this.parts.port;
	}

	get origin(): string {
		if (this.parts.scheme === 'blob') {
			try {
				return new HostURL(this.parts.pathname).origin;
			} catch {
				return 'null';
			}
		}
		return SPECIAL_SCHEMES.has(this.parts.scheme) && this.parts.scheme !== 'file'
			? `${this.parts.scheme}://${this.parts.host}`
			: 'null';
	}

	get pathname(): string {
		return this.parts.pathname;
	}

	set pathname(value: string) {
		this.parts.pathname = resolvePath(
			stripTabsNewlines(String(value)),
			SPECIAL_SCHEMES.has(this.parts.scheme),
		);
	}

	get search(): string {
		return this.parts.search === '?' ? '' : this.parts.search;
	}

	set search(value: string) {
		const text = stripTabsNewlines(String(value));
		if (text === '') {
			this.parts.search = '';
		} else {
			const query = text.startsWith('?') ? text.slice(1) : text;
			this.parts.search = rawSearch(query, SPECIAL_SCHEMES.has(this.parts.scheme));
		}
		this.params = this.makeParams();
	}

	get searchParams(): HostURLSearchParams {
		return this.params;
	}

	get hash(): string {
		return this.parts.hash === '#' ? '' : this.parts.hash;
	}

	set hash(value: string) {
		const text = stripTabsNewlines(String(value));
		if (text === '') this.parts.hash = '';
		else {
			const fragment = text.startsWith('#') ? text.slice(1) : text;
			this.parts.hash = rawHash(fragment);
		}
	}

	get href(): string {
		return serialize(this.parts);
	}

	set href(value: string) {
		this.parts = parseUrlInput(String(value));
		this.params = this.makeParams();
	}

	toString(): string {
		return this.href;
	}

	toJSON(): string {
		return this.href;
	}

	static canParse(input: string | URL | HostURL, base?: string | URL | HostURL): boolean {
		try {
			new HostURL(input, base);
			return true;
		} catch {
			return false;
		}
	}
}

function resolveFileRelative(input: string, baseText: string | undefined): ParsedURL {
	const base = baseText === undefined ? undefined : parseAbsolute(baseText);
	let rest = input;
	let hash = '';
	const hashAt = rest.indexOf('#');
	if (hashAt >= 0) {
		hash = rawHash(rest.slice(hashAt + 1));
		rest = rest.slice(0, hashAt);
	}
	let search = '';
	const queryAt = rest.indexOf('?');
	if (queryAt >= 0) {
		search = rawSearch(rest.slice(queryAt + 1), true);
		rest = rest.slice(0, queryAt);
	}
	if (rest.startsWith('//')) return parseAbsolute(`file:${rest}${search}${hash}`);
	const baseIsFile = base?.scheme === 'file';
	const result: ParsedURL = {
		scheme: 'file',
		username: '',
		password: '',
		host: baseIsFile ? base.host : '',
		hostname: baseIsFile ? base.hostname : '',
		port: '',
		pathname: '',
		search,
		hash,
	};
	if (baseIsFile) {
		const directory = base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1) || '/';
		result.pathname = resolvePath(rest.startsWith('/') ? rest : `${directory}${rest}`, true);
	} else {
		result.pathname = resolvePath(rest.startsWith('/') ? rest : `/${rest}`, true);
	}
	return result;
}

function resolveRelative(input: string, baseText: string): ParsedURL {
	const base = parseAbsolute(baseText);
	const special = SPECIAL_SCHEMES.has(base.scheme);
	let rest = input;
	let hash = '';
	let hashPresent = false;
	const hashAt = rest.indexOf('#');
	if (hashAt >= 0) {
		hashPresent = true;
		hash = rawHash(rest.slice(hashAt + 1));
		rest = rest.slice(0, hashAt);
	}
	let search = '';
	let queryPresent = false;
	const queryAt = rest.indexOf('?');
	if (queryAt >= 0) {
		queryPresent = true;
		search = rawSearch(rest.slice(queryAt + 1), special);
		rest = rest.slice(0, queryAt);
	}
	const result: ParsedURL = { ...base, search, hash, pathname: base.pathname };
	if (rest === '') {
		if (!queryPresent) result.search = base.search;
		return result;
	}
	if (rest.startsWith('//')) return parseAbsolute(`${base.scheme}:${rest}${search}${hash}`);
	if (rest.startsWith('/')) {
		result.pathname = resolvePath(rest, special);
		result.search = search;
		result.hash = hashPresent ? hash : '';
		return result;
	}
	const directory = base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1) || '/';
	result.pathname = resolvePath(`${directory}${rest}`, special);
	result.search = search;
	result.hash = hashPresent ? hash : '';
	return result;
}
