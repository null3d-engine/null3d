// URL and URLSearchParams in TypeScript, for the native host where JavaScriptCore has no browser
// URL classes. The web side uses the browser's own classes, so this file is only loaded for the
// native path and its tests.

const DEFAULT_PORTS: Readonly<Record<string, string>> = {
	http: '80',
	https: '443',
	ws: '80',
	wss: '443',
};
const SPECIAL_SCHEMES = new Set(['http', 'https', 'ws', 'wss', 'file']);
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function decodeComponent(text: string): string {
	const spaced = text.replace(/\+/g, ' ');
	try {
		return decodeURIComponent(spaced);
	} catch {
		return spaced;
	}
}

function encodeComponent(text: string): string {
	return encodeURIComponent(text)
		.replace(/%20/g, '+')
		.replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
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
					decodeComponent(at < 0 ? part : part.slice(0, at)),
					at < 0 ? '' : decodeComponent(part.slice(at + 1)),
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
			.map(([name, value]) => `${encodeComponent(name)}=${encodeComponent(value)}`)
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

function normalizePath(path: string): string {
	const segments = path.split('/');
	const out: string[] = [];
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i] as string;
		if (segment === '.') {
			if (i === segments.length - 1) out.push('');
			continue;
		}
		if (segment === '..') {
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

function parseAbsolute(text: string): ParsedURL {
	const match = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s.exec(text);
	if (!match) throw new TypeError(`Invalid URL: ${text}`);
	const scheme = (match[1] as string).toLowerCase();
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
		parsed.hash = rest.slice(hashAt);
		rest = rest.slice(0, hashAt);
	}
	const queryAt = rest.indexOf('?');
	if (queryAt >= 0) {
		parsed.search = rest.slice(queryAt);
		rest = rest.slice(0, queryAt);
	}
	if (SPECIAL_SCHEMES.has(scheme) && !rest.startsWith('//')) {
		rest = `//${rest}`;
	}
	if (rest.startsWith('//')) {
		rest = rest.slice(2);
		const slash = rest.indexOf('/');
		const authority = slash < 0 ? rest : rest.slice(0, slash);
		const path = slash < 0 ? '/' : rest.slice(slash);
		parsed.pathname = normalizePath(path);
		const at = authority.lastIndexOf('@');
		let hostPart = authority;
		if (at >= 0) {
			const credentials = authority.slice(0, at);
			hostPart = authority.slice(at + 1);
			const colon = credentials.indexOf(':');
			parsed.username = colon < 0 ? credentials : credentials.slice(0, colon);
			parsed.password = colon < 0 ? '' : credentials.slice(colon + 1);
		}
		const hostColon = hostPart.lastIndexOf(':');
		if (hostColon > 0 && !hostPart.startsWith('[')) {
			parsed.hostname = hostPart.slice(0, hostColon).toLowerCase();
			parsed.port = hostPart.slice(hostColon + 1);
		} else {
			parsed.hostname = hostPart.toLowerCase();
		}
		if (parsed.port === DEFAULT_PORTS[scheme]) parsed.port = '';
		parsed.host = parsed.port === '' ? parsed.hostname : `${parsed.hostname}:${parsed.port}`;
		return parsed;
	}
	parsed.pathname = rest === '' ? '' : rest;
	return parsed;
}

function serialize(parts: ParsedURL): string {
	const authority =
		parts.host === ''
			? ''
			: `${parts.username === '' && parts.password === '' ? '' : `${parts.username}${parts.password === '' ? '' : `:${parts.password}`}@`}${parts.host}`;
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
		const text = String(input);
		if (SCHEME.test(text)) this.parts = parseAbsolute(text);
		else if (base !== undefined) this.parts = resolveRelative(text, String(base));
		else throw new TypeError(`Invalid URL: ${text}`);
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
		return SPECIAL_SCHEMES.has(this.parts.scheme) && this.parts.scheme !== 'file'
			? `${this.parts.scheme}://${this.parts.host}`
			: 'null';
	}

	get pathname(): string {
		return this.parts.pathname;
	}

	set pathname(value: string) {
		this.parts.pathname = normalizePath(String(value));
	}

	get search(): string {
		return this.parts.search;
	}

	set search(value: string) {
		const text = String(value);
		this.parts.search = text === '' || text === '?' ? '' : text.startsWith('?') ? text : `?${text}`;
		this.params = this.makeParams();
	}

	get searchParams(): HostURLSearchParams {
		return this.params;
	}

	get hash(): string {
		return this.parts.hash;
	}

	set hash(value: string) {
		const text = String(value);
		this.parts.hash = text === '' || text === '#' ? '' : text.startsWith('#') ? text : `#${text}`;
	}

	get href(): string {
		return serialize(this.parts);
	}

	set href(value: string) {
		this.parts = parseAbsolute(String(value));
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

function resolveRelative(input: string, baseText: string): ParsedURL {
	const base = parseAbsolute(baseText);
	let rest = input;
	const hashAt = rest.indexOf('#');
	let hash = '';
	if (hashAt >= 0) {
		hash = rest.slice(hashAt);
		rest = rest.slice(0, hashAt);
	}
	const queryAt = rest.indexOf('?');
	let search = '';
	if (queryAt >= 0) {
		search = rest.slice(queryAt);
		rest = rest.slice(0, queryAt);
	}
	const result: ParsedURL = { ...base, search, hash, pathname: base.pathname };
	if (rest === '') {
		if (queryAt < 0) result.search = base.search;
		return result;
	}
	if (rest.startsWith('//')) return parseAbsolute(`${base.scheme}:${rest}${search}${hash}`);
	if (rest.startsWith('/')) {
		result.pathname = normalizePath(rest);
		return result;
	}
	const directory = base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1) || '/';
	result.pathname = normalizePath(`${directory}${rest}`);
	return result;
}
