// Installs the browser-shaped globals that the engine runtime still reads on the native page
// thread, over the native host hooks. It logs which globals JavaScriptCore lacks and which ones
// this script supplies.
(() => {
	const hooks = globalThis.__null3dHost;
	if (!hooks) throw new Error('the native host hooks are missing');
	const facts = hooks.deviceFacts();
	const startOptions =
		typeof globalThis.__null3dStartOptions === 'string'
			? globalThis.__null3dStartOptions
			: '?preset=low';
	globalThis.__null3dStartOptions = startOptions;

	function text(value) {
		if (typeof value === 'string') return value;
		try {
			return JSON.stringify(value);
		} catch {
			return String(value);
		}
	}
	function log(level, message) {
		hooks.log(level, message);
	}

	const probe = {
		URL: typeof URL,
		URLSearchParams: typeof URLSearchParams,
		performance: typeof performance,
		location: typeof location,
		navigator: typeof navigator,
		navigatorGpu:
			typeof globalThis.navigator === 'object' && globalThis.navigator !== null
				? typeof globalThis.navigator.gpu
				: 'none',
		document: typeof document,
		window: typeof window,
		console: typeof console,
		fetch: typeof fetch,
		Response: typeof Response,
		Blob: typeof Blob,
		Headers: typeof Headers,
		setTimeout: typeof setTimeout,
		queueMicrotask: typeof queueMicrotask,
		requestAnimationFrame: typeof requestAnimationFrame,
		Worker: typeof Worker,
		MessageChannel: typeof MessageChannel,
		SharedArrayBuffer: typeof SharedArrayBuffer,
		Atomics: typeof Atomics,
		createImageBitmap: typeof createImageBitmap,
		ImageData: typeof ImageData,
		OffscreenCanvas: typeof OffscreenCanvas,
		ResizeObserver: typeof ResizeObserver,
		matchMedia: typeof matchMedia,
		localStorage: typeof localStorage,
		structuredClone: typeof structuredClone,
		TextEncoder: typeof TextEncoder,
		TextDecoder: typeof TextDecoder,
	};
	log('info', 'NULL3D_CREEK_PROBE ' + JSON.stringify(probe));
	log('info', 'NULL3D_CREEK_FACTS ' + JSON.stringify(facts));

	if (typeof globalThis.console === 'undefined') {
		const methods = ['log', 'info', 'warn', 'error', 'debug'];
		const made = {};
		for (const name of methods) {
			made[name] = (...args) => {
				const level = name === 'log' ? 'info' : name;
				log(level, args.map(text).join(' '));
			};
		}
		made.trace = (...args) => log('debug', args.map(text).join(' '));
		globalThis.console = made;
	}

	// Timers and frames over the host's event loop.
	globalThis.setTimeout = (callback, ms, ...args) =>
		hooks.setTimeout(() => callback(...args), ms === undefined ? 0 : ms);
	globalThis.clearTimeout = (id) => hooks.clearTimeout(id);
	globalThis.setInterval = (callback, ms, ...args) =>
		hooks.setInterval(() => callback(...args), ms === undefined ? 0 : ms);
	globalThis.clearInterval = (id) => hooks.clearInterval(id);
	globalThis.queueMicrotask = (callback) => hooks.queueMicrotask(callback);
	globalThis.requestAnimationFrame = (callback) => hooks.requestFrame(callback);
	globalThis.cancelAnimationFrame = (id) => hooks.cancelFrame(id);

	const nowBase = Date.now();
	globalThis.performance = {
		now: () => hooks.now(),
		timeOrigin: nowBase,
	};

	globalThis.addEventListener = globalThis.addEventListener || (() => {});
	globalThis.removeEventListener = globalThis.removeEventListener || (() => {});
	globalThis.dispatchEvent = globalThis.dispatchEvent || (() => true);
	if (typeof globalThis.Event === 'undefined') {
		class LiveEvent {
			constructor(type, init) {
				this.type = String(type);
				this.bubbles = Boolean(init && init.bubbles);
				this.cancelable = Boolean(init && init.cancelable);
				this.defaultPrevented = false;
			}
			preventDefault() {
				this.defaultPrevented = true;
			}
			stopImmediatePropagation() {}
			stopPropagation() {}
		}
		globalThis.Event = LiveEvent;
		globalThis.CustomEvent = class LiveCustomEvent extends LiveEvent {
			constructor(type, init) {
				super(type, init);
				this.detail = init ? init.detail : undefined;
			}
		};
		globalThis.ErrorEvent = class LiveErrorEvent extends LiveEvent {
			constructor(type, init) {
				super(type, init);
				this.message = init && init.message !== undefined ? String(init.message) : '';
				this.error = init ? init.error : undefined;
			}
		};
		globalThis.MessageEvent = class LiveMessageEvent extends LiveEvent {
			constructor(type, init) {
				super(type, init);
				this.data = init ? init.data : undefined;
				this.ports = init && init.ports ? init.ports : [];
			}
		};
	}

	// URL parsing, search parameters, location and response helpers over the host's asset API.
	class LiveURLSearchParams {
		constructor(init) {
			this._list = [];
			if (init === undefined || init === null) return;
			if (typeof init === 'string') {
				const body = init.startsWith('?') ? init.slice(1) : init;
				for (const part of body.split('&')) {
					if (part === '') continue;
					const at = part.indexOf('=');
					this._list.push([
						decodeForm(at < 0 ? part : part.slice(0, at)),
						at < 0 ? '' : decodeForm(part.slice(at + 1)),
					]);
				}
				return;
			}
			if (Array.isArray(init)) {
				for (const pair of init) this._list.push([String(pair[0]), String(pair[1])]);
				return;
			}
			if (typeof init.entries === 'function') {
				for (const [name, value] of init.entries()) this._list.push([String(name), String(value)]);
				return;
			}
			for (const name of Object.keys(init)) this._list.push([name, String(init[name])]);
		}
		_changed() {
			if (this._onChange) this._onChange(this.toString());
		}
		get(name) {
			const key = String(name);
			for (const pair of this._list) if (pair[0] === key) return pair[1];
			return null;
		}
		getAll(name) {
			const key = String(name);
			return this._list.filter((pair) => pair[0] === key).map((pair) => pair[1]);
		}
		has(name) {
			return this.get(name) !== null;
		}
		set(name, value) {
			const key = String(name);
			const text = String(value);
			let found = false;
			const next = [];
			for (const pair of this._list) {
				if (pair[0] !== key) next.push(pair);
				else if (!found) {
					next.push([key, text]);
					found = true;
				}
			}
			if (!found) next.push([key, text]);
			this._list = next;
			this._changed();
		}
		append(name, value) {
			this._list.push([String(name), String(value)]);
			this._changed();
		}
		delete(name) {
			const key = String(name);
			this._list = this._list.filter((pair) => pair[0] !== key);
			this._changed();
		}
		entries() {
			return this._list.map((pair) => [pair[0], pair[1]])[Symbol.iterator]();
		}
		keys() {
			return this._list.map((pair) => pair[0])[Symbol.iterator]();
		}
		values() {
			return this._list.map((pair) => pair[1])[Symbol.iterator]();
		}
		forEach(callback, thisArg) {
			for (const [name, value] of this._list) callback.call(thisArg, value, name, this);
		}
		toString() {
			return this._list.map((pair) => encodeForm(pair[0]) + '=' + encodeForm(pair[1])).join('&');
		}
		get size() {
			return this._list.length;
		}
		[Symbol.iterator]() {
			return this.entries();
		}
	}
	function decodeForm(value) {
		try {
			return decodeURIComponent(String(value).replace(/\+/g, ' '));
		} catch {
			return String(value);
		}
	}
	function encodeForm(value) {
		return encodeURIComponent(String(value))
			.replace(/%20/g, '+')
			.replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
	}

	function normalizePath(path) {
		const trailing = path.endsWith('/') || path.endsWith('/.') || path.endsWith('/..');
		const parts = path.split('/');
		const out = [];
		for (const part of parts) {
			if (part === '' || part === '.') continue;
			if (part === '..') {
				if (out.length > 1) out.pop();
				continue;
			}
			out.push(part);
		}
		let result = '/' + out.join('/');
		if (out.length === 0) result = '/';
		if (trailing && !result.endsWith('/')) result += '/';
		return result;
	}
	function parseAbsoluteUrl(text) {
		const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(text);
		if (!match) return null;
		let path = match[3] || '/';
		if (!path.startsWith('/')) path = '/' + path;
		return {
			scheme: match[1].toLowerCase(),
			authority: match[2],
			path: normalizePath(path),
			search: match[4] || '',
			hash: match[5] || '',
			opaque: false,
		};
	}
	function resolveUrlParts(input, base) {
		const text = String(input);
		if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) {
			const absolute = parseAbsoluteUrl(text);
			if (absolute) return absolute;
			const at = text.indexOf(':');
			return {
				scheme: text.slice(0, at).toLowerCase(),
				opaque: true,
				path: text.slice(at + 1),
				authority: '',
				search: '',
				hash: '',
			};
		}
		if (base === undefined || base === null) throw new TypeError('Invalid URL');
		const baseParts = parseAbsoluteUrl(String(base)) || {
			scheme: 'https',
			authority: 'appassets.androidplatform.net',
			path: '/',
			search: '',
			hash: '',
			opaque: false,
		};
		let rest = text;
		let hash = '';
		const hashAt = rest.indexOf('#');
		if (hashAt >= 0) {
			hash = rest.slice(hashAt);
			rest = rest.slice(0, hashAt);
		}
		let search = '';
		let hadSearch = false;
		const queryAt = rest.indexOf('?');
		if (queryAt >= 0) {
			search = rest.slice(queryAt);
			rest = rest.slice(0, queryAt);
			hadSearch = true;
		}
		let path;
		let authority = baseParts.authority;
		const scheme = baseParts.scheme;
		if (rest.startsWith('//')) {
			const afterSlashes = rest.slice(2);
			const slash = afterSlashes.indexOf('/');
			authority = slash < 0 ? afterSlashes : afterSlashes.slice(0, slash);
			path = slash < 0 ? '/' : normalizePath(afterSlashes.slice(slash));
		} else if (rest === '') {
			path = baseParts.path;
			if (!hadSearch) search = baseParts.search;
		} else if (rest.startsWith('/')) {
			path = normalizePath(rest);
		} else {
			const dir = baseParts.path.slice(0, baseParts.path.lastIndexOf('/') + 1);
			path = normalizePath(dir + rest);
		}
		return { scheme, authority, path, search, hash, opaque: false };
	}
	function serializeUrl(parts) {
		if (parts.opaque) return parts.scheme + ':' + parts.path;
		return parts.scheme + '://' + parts.authority + parts.path + parts.search + parts.hash;
	}
	class LiveURL {
		constructor(input, base) {
			this._parts = resolveUrlParts(input, base);
			this._params = new LiveURLSearchParams(this._parts.search);
			this._params._onChange = (text) => {
				this._parts.search = text === '' ? '' : '?' + text;
			};
		}
		get href() {
			return serializeUrl(this._parts);
		}
		set href(value) {
			this._parts = resolveUrlParts(value, undefined);
		}
		get origin() {
			if (this._parts.opaque || this._parts.scheme === 'file') return 'null';
			return this._parts.scheme + '://' + this._parts.authority;
		}
		get protocol() {
			return this._parts.scheme + ':';
		}
		get host() {
			return this._parts.authority;
		}
		get hostname() {
			return this._parts.authority.replace(/:\d+$/, '');
		}
		get port() {
			const match = /:(\d+)$/.exec(this._parts.authority);
			return match ? match[1] : '';
		}
		get pathname() {
			return this._parts.path;
		}
		set pathname(value) {
			this._parts.path = normalizePath(String(value));
		}
		get search() {
			return this._parts.search;
		}
		set search(value) {
			const text = String(value);
			this._parts.search =
				text === '' || text === '?'
					? text === '?'
						? ''
						: ''
					: text.startsWith('?')
						? text
						: '?' + text;
			this._params = new LiveURLSearchParams(this._parts.search);
			this._params._onChange = (next) => {
				this._parts.search = next === '' ? '' : '?' + next;
			};
		}
		get hash() {
			return this._parts.hash;
		}
		set hash(value) {
			const text = String(value);
			this._parts.hash = text === '' ? '' : text.startsWith('#') ? text : '#' + text;
		}
		get searchParams() {
			return this._params;
		}
		toString() {
			return this.href;
		}
		toJSON() {
			return this.href;
		}
	}
	LiveURL.createObjectURL = () => 'blob:null3d/' + Math.random().toString(36).slice(2);
	LiveURL.revokeObjectURL = () => {};
	globalThis.URL = LiveURL;
	globalThis.URLSearchParams = LiveURLSearchParams;

	const locationUrl = new LiveURL('https://appassets.androidplatform.net/' + startOptions);
	globalThis.location = locationUrl;
	globalThis.origin = locationUrl.origin;

	// Browser-like canvas element over the native canvas context hook.
	function normalizeSize(value, name) {
		const number = Number(value);
		if (!Number.isFinite(number) || number < 1)
			throw new RangeError('The canvas ' + name + ' must be a positive number.');
		const size = Math.trunc(number);
		if (size < 1 || size > 0xffffffff)
			throw new RangeError('The canvas ' + name + ' is out of range.');
		return size;
	}
	function makeLiveCanvas(pixelWidth, pixelHeight) {
		const ratio = Number(facts.devicePixelRatio) > 0 ? Number(facts.devicePixelRatio) : 1;
		let width = normalizeSize(pixelWidth || 300, 'width');
		let height = normalizeSize(pixelHeight || 150, 'height');
		const cssWidth = width / ratio;
		const cssHeight = height / ratio;
		const attributes = new Map();
		const listeners = new Map();
		let raw;
		let context;
		const canvas = {
			style: { width: cssWidth + 'px', height: cssHeight + 'px' },
			get width() {
				return width;
			},
			set width(value) {
				const next = normalizeSize(value, 'width');
				if (raw) raw.resize(next, height);
				width = next;
			},
			get height() {
				return height;
			},
			set height(value) {
				const next = normalizeSize(value, 'height');
				if (raw) raw.resize(width, next);
				height = next;
			},
			get clientWidth() {
				return cssWidth;
			},
			get clientHeight() {
				return cssHeight;
			},
			get isConnected() {
				return true;
			},
			getContext(kind) {
				if (String(kind).toLowerCase() !== 'webgpu') {
					if (String(kind).toLowerCase() === 'webgl2') return null;
					throw new Error(
						"null3D: the native canvas supports only the WebGPU context, not '" +
							String(kind) +
							"'.",
					);
				}
				if (context) return context;
				if (typeof hooks.createCanvasContext !== 'function')
					throw new Error(
						'null3D: the native host does not provide createCanvasContext for WebGPU canvas contexts.',
					);
				raw = hooks.createCanvasContext();
				if (
					!raw ||
					typeof raw.resize !== 'function' ||
					typeof raw.configure !== 'function' ||
					typeof raw.unconfigure !== 'function' ||
					typeof raw.getCurrentTexture !== 'function'
				)
					throw new Error('null3D: the native host returned an invalid canvas context.');
				raw.resize(width, height);
				context = {
					canvas,
					configure(configuration) {
						raw.resize(width, height);
						raw.configure(configuration);
					},
					unconfigure() {
						raw.unconfigure();
					},
					getCurrentTexture() {
						return raw.getCurrentTexture();
					},
					getConfiguration() {
						if (typeof raw.getConfiguration !== 'function')
							throw new Error(
								'null3D: the native host canvas context does not provide getConfiguration.',
							);
						return raw.getConfiguration();
					},
				};
				return context;
			},
			getBoundingClientRect() {
				return {
					x: 0,
					y: 0,
					left: 0,
					top: 0,
					right: cssWidth,
					bottom: cssHeight,
					width: cssWidth,
					height: cssHeight,
				};
			},
			addEventListener(type, listener, options) {
				if (typeof listener !== 'function') return;
				let set = listeners.get(type);
				if (!set) {
					set = new Set();
					listeners.set(type, set);
				}
				set.add(listener);
				void options;
			},
			removeEventListener(type, listener) {
				const set = listeners.get(type);
				if (set) set.delete(listener);
			},
			dispatchEvent() {
				return true;
			},
			setAttribute(name, value) {
				attributes.set(String(name), String(value));
			},
			removeAttribute(name) {
				attributes.delete(String(name));
			},
			getAttribute(name) {
				return attributes.has(String(name)) ? attributes.get(String(name)) : null;
			},
			remove() {},
			setPointerCapture() {},
			releasePointerCapture() {},
			requestPointerLock() {
				return Promise.reject(
					new Error('null3D: pointer lock is not supported by the native canvas.'),
				);
			},
			transferControlToOffscreen() {
				throw new Error('null3D: the native canvas cannot move to an offscreen worker.');
			},
		};
		return canvas;
	}
	const surface = globalThis.__creekSurface || { width: 640, height: 360 };
	globalThis.__creekCanvas = makeLiveCanvas(surface.width, surface.height);

	// Document, computed style, media queries and observers that the page side reads.
	function makeElement(tag) {
		return {
			tagName: String(tag).toUpperCase(),
			style: { setProperty() {}, removeProperty() {} },
			dataset: {},
			className: '',
			hidden: false,
			textContent: '',
			children: [],
			append() {},
			appendChild(child) {
				return child;
			},
			setAttribute() {},
			removeAttribute() {},
			toggleAttribute() {},
			addEventListener() {},
			removeEventListener() {},
			remove() {},
			blur() {},
			attachShadow() {
				return {
					append() {},
					appendChild(child) {
						return child;
					},
				};
			},
		};
	}
	globalThis.document = {
		hidden: false,
		visibilityState: 'visible',
		pointerLockElement: null,
		body: makeElement('body'),
		documentElement: {
			clientWidth: Number(facts.screenWidth) || 0,
			clientHeight: Number(facts.screenHeight) || 0,
		},
		createElement: (tag) => makeElement(tag),
		createElementNS: (_ns, tag) => makeElement(tag),
		createTextNode: (value) => ({
			nodeValue: String(value),
			textContent: String(value),
			append() {},
			remove() {},
		}),
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() {
			return true;
		},
		exitPointerLock() {},
	};
	globalThis.getComputedStyle = (element) => {
		const style = element && element.style ? element.style : {};
		const width = style.width !== undefined ? style.width : element ? element.width + 'px' : '0px';
		const height =
			style.height !== undefined ? style.height : element ? element.height + 'px' : '0px';
		return {
			width,
			height,
			getPropertyValue(name) {
				return style[name] !== undefined ? style[name] : '';
			},
		};
	};
	globalThis.ResizeObserver = class LiveResizeObserver {
		constructor(callback) {
			this._callback = callback;
		}
		observe() {}
		unobserve() {}
		disconnect() {}
	};
	globalThis.matchMedia = (query) => {
		const text = String(query);
		let matches = false;
		if (text.includes('prefers-reduced-motion')) matches = facts.prefersReducedMotion === true;
		else if (text.includes('pointer: coarse')) matches = facts.pointerCoarse === true;
		else if (text.includes('prefers-color-scheme: dark')) matches = facts.colorScheme === 'dark';
		else if (text.includes('prefers-color-scheme: light')) matches = facts.colorScheme !== 'dark';
		else if (text.includes('resolution:')) matches = false;
		const listeners = [];
		return {
			media: text,
			matches,
			onchange: null,
			addEventListener(type, listener) {
				if (type === 'change' && typeof listener === 'function') listeners.push(listener);
			},
			removeEventListener(type, listener) {
				if (type !== 'change') return;
				const at = listeners.indexOf(listener);
				if (at >= 0) listeners.splice(at, 1);
			},
			addListener(listener) {
				if (typeof listener === 'function') listeners.push(listener);
			},
			removeListener(listener) {
				const at = listeners.indexOf(listener);
				if (at >= 0) listeners.splice(at, 1);
			},
		};
	};

	// Device facts on the globals that browser-shaped code reads.
	if (!globalThis.navigator || typeof globalThis.navigator !== 'object') {
		globalThis.navigator = {};
	}
	try {
		globalThis.navigator.userAgent = String(facts.userAgent || '');
		globalThis.navigator.hardwareConcurrency = Number(facts.hardwareConcurrency) || 1;
		if (typeof facts.deviceMemory === 'number')
			globalThis.navigator.deviceMemory = facts.deviceMemory;
	} catch (error) {
		log('warn', 'NULL3D_CREEK_NAVIGATOR_FAIL ' + text(error));
	}
	globalThis.screen = {
		width: Number(facts.screenWidth) || 0,
		height: Number(facts.screenHeight) || 0,
		availWidth: Number(facts.screenWidth) || 0,
		availHeight: Number(facts.screenHeight) || 0,
	};
	globalThis.devicePixelRatio =
		Number(facts.devicePixelRatio) > 0 ? Number(facts.devicePixelRatio) : 1;
	// The native engine runs its sketch on the page thread until the engine's job and render
	// workers have native host equivalents, so the page reports itself not isolated.
	globalThis.crossOriginIsolated = false;

	if (typeof globalThis.AbortController === 'undefined') {
		class LiveAbortSignal {
			constructor() {
				this.aborted = false;
				this.reason = undefined;
				this.onabort = null;
				this._listeners = [];
			}
			throwIfAborted() {
				if (!this.aborted) return;
				throw this.reason !== undefined ? this.reason : new Error('The operation was aborted.');
			}
			addEventListener(type, listener, options) {
				if (type !== 'abort' || typeof listener !== 'function') return;
				this._listeners.push({ listener, once: Boolean(options && options.once) });
			}
			removeEventListener(type, listener) {
				if (type !== 'abort') return;
				this._listeners = this._listeners.filter((entry) => entry.listener !== listener);
			}
			_abort(reason) {
				if (this.aborted) return;
				this.aborted = true;
				this.reason = reason;
				const event = { type: 'abort', target: this };
				if (typeof this.onabort === 'function') {
					try {
						this.onabort(event);
					} catch (error) {
						log('warn', 'NULL3D_CREEK_ABORT_HANDLER ' + text(error));
					}
				}
				for (const entry of [...this._listeners]) {
					if (entry.once) this.removeEventListener('abort', entry.listener);
					try {
						entry.listener(event);
					} catch (error) {
						log('warn', 'NULL3D_CREEK_ABORT_HANDLER ' + text(error));
					}
				}
			}
		}
		globalThis.AbortSignal = LiveAbortSignal;
		globalThis.AbortController = class LiveAbortController {
			constructor() {
				this.signal = new LiveAbortSignal();
			}
			abort(reason) {
				this.signal._abort(reason);
			}
		};
	}

	if (typeof globalThis.TextEncoder === 'undefined') {
		globalThis.TextEncoder = class LiveTextEncoder {
			encode(text) {
				return utf8Bytes(String(text));
			}
		};
	}
	function utf8Bytes(string) {
		const encoded = hooks.utf8Encode(String(string));
		if (encoded instanceof ArrayBuffer) return new Uint8Array(encoded);
		if (ArrayBuffer.isView(encoded))
			return new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength).slice();
		return new Uint8Array(encoded || 0);
	}
	function utf8String(bytes) {
		const source = new Uint8Array(bytes);
		const copy = source.slice();
		return hooks.utf8Decode(copy.buffer);
	}
	function bytesOf(value) {
		if (value === null || value === undefined) return new Uint8Array(0);
		if (value instanceof Uint8Array) return value;
		if (ArrayBuffer.isView(value))
			return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		if (value instanceof ArrayBuffer) return new Uint8Array(value);
		if (typeof value === 'string') return utf8Bytes(value);
		if (value && value._bytes instanceof Uint8Array) return value._bytes;
		if (value && typeof value.arrayBuffer === 'function') return new Uint8Array(0);
		return new Uint8Array(0);
	}
	function concatBytes(chunks) {
		let total = 0;
		for (const chunk of chunks) total += chunk.byteLength;
		const out = new Uint8Array(total);
		let at = 0;
		for (const chunk of chunks) {
			out.set(chunk, at);
			at += chunk.byteLength;
		}
		return out;
	}
	function makeBlob(parts, options) {
		const chunks = [];
		for (const part of parts || []) {
			if (part instanceof LiveBlob) chunks.push(part._bytes);
			else if (typeof part === 'string') chunks.push(utf8Bytes(part));
			else chunks.push(bytesOf(part).slice());
		}
		return new LiveBlob(chunks, options);
	}
	class LiveBlob {
		constructor(parts, options) {
			if (parts instanceof Uint8Array) {
				this._bytes = parts.slice();
			} else {
				const chunks = [];
				for (const part of parts || []) {
					if (part instanceof LiveBlob) chunks.push(part._bytes);
					else if (typeof part === 'string') chunks.push(utf8Bytes(part));
					else chunks.push(bytesOf(part).slice());
				}
				this._bytes = concatBytes(chunks);
			}
			this.type = options && options.type ? String(options.type) : '';
		}
		get size() {
			return this._bytes.byteLength;
		}
		slice(start, end, type) {
			const from = start === undefined ? 0 : Number(start);
			const to = end === undefined ? this.size : Number(end);
			return new LiveBlob([this._bytes.slice(from, to)], {
				type: type === undefined ? this.type : type,
			});
		}
		async arrayBuffer() {
			return this._bytes.slice().buffer;
		}
		async text() {
			return utf8String(this._bytes);
		}
	}
	globalThis.Blob = LiveBlob;
	globalThis.createBlob = makeBlob;

	class LiveHeaders {
		constructor(init) {
			this._map = new Map();
			if (!init) return;
			if (init instanceof LiveHeaders) {
				for (const [name, value] of init._map) this._map.set(name, value);
				return;
			}
			if (Array.isArray(init)) {
				for (const pair of init) this._map.set(String(pair[0]).toLowerCase(), String(pair[1]));
				return;
			}
			if (typeof init.entries === 'function') {
				for (const [name, value] of init.entries())
					this._map.set(String(name).toLowerCase(), String(value));
				return;
			}
			for (const name of Object.keys(init)) this._map.set(name.toLowerCase(), String(init[name]));
		}
		set(name, value) {
			this._map.set(String(name).toLowerCase(), String(value));
		}
		append(name, value) {
			const key = String(name).toLowerCase();
			const previous = this._map.get(key);
			this._map.set(key, previous === undefined ? String(value) : previous + ', ' + String(value));
		}
		get(name) {
			const value = this._map.get(String(name).toLowerCase());
			return value === undefined ? null : value;
		}
		has(name) {
			return this._map.has(String(name).toLowerCase());
		}
		delete(name) {
			this._map.delete(String(name).toLowerCase());
		}
		entries() {
			return this._map.entries();
		}
		keys() {
			return this._map.keys();
		}
		values() {
			return this._map.values();
		}
		forEach(callback, thisArg) {
			for (const [name, value] of this._map) callback.call(thisArg, value, name, this);
		}
		[Symbol.iterator]() {
			return this._map.entries();
		}
	}
	globalThis.Headers = LiveHeaders;

	class LiveResponse {
		constructor(body, init) {
			const options = init || {};
			this.status = options.status === undefined ? 200 : Number(options.status);
			this.statusText = options.statusText === undefined ? '' : String(options.statusText);
			this.ok = this.status >= 200 && this.status < 300;
			this.headers = new LiveHeaders(options.headers);
			this.url = options.url === undefined ? '' : String(options.url);
			if (body === null || body === undefined) this._bytes = new Uint8Array(0);
			else if (body instanceof LiveResponse) this._bytes = body._bytes.slice();
			else if (body instanceof LiveBlob) this._bytes = body._bytes.slice();
			else if (typeof body === 'string') this._bytes = utf8Bytes(body);
			else {
				const bytes = bytesOf(body);
				this._bytes = bytes.slice();
			}
			this.body = this._bytes.slice().buffer;
			this.bodyUsed = false;
		}
		async arrayBuffer() {
			this.bodyUsed = true;
			return this._bytes.slice().buffer;
		}
		async text() {
			this.bodyUsed = true;
			return utf8String(this._bytes);
		}
		async json() {
			return JSON.parse(await this.text());
		}
		clone() {
			return new LiveResponse(this._bytes, {
				status: this.status,
				statusText: this.statusText,
				headers: this.headers,
				url: this.url,
			});
		}
	}
	globalThis.Response = LiveResponse;

	function assetPath(url) {
		const target = new LiveURL(String(url), locationUrl.href);
		if (target.origin !== locationUrl.origin)
			throw new Error(
				'null3D: fetch cannot load the network URL ' + target.href + ' in the native app yet.',
			);
		let path = target.pathname.replace(/^\/+/, '');
		try {
			path = decodeURIComponent(path);
		} catch {
			// Keep the encoded path when it is not text.
		}
		return { path, href: target.href };
	}
	globalThis.fetch = function fetchLive(input, init) {
		const options = init || {};
		const method = String(options.method || 'GET').toUpperCase();
		return new Promise((resolve, reject) => {
			try {
				if (method !== 'GET' && method !== 'HEAD')
					throw new Error('null3D: fetch ' + method + ' is not supported on the native host yet.');
				const { path, href } = assetPath(input);
				const buffer = hooks.readAsset(path);
				const headers = new LiveHeaders({ 'content-length': String(buffer.byteLength) });
				const response = new LiveResponse(method === 'HEAD' ? null : buffer, {
					status: 200,
					statusText: 'OK',
					headers,
					url: href,
				});
				resolve(response);
			} catch (error) {
				reject(error);
			}
		});
	};

	class LiveImageData {
		constructor(dataOrWidth, widthOrHeight, height) {
			if (typeof dataOrWidth === 'number') {
				this.width = Math.max(0, Math.trunc(dataOrWidth));
				this.height = Math.max(0, Math.trunc(widthOrHeight));
				this.data = new Uint8ClampedArray(this.width * this.height * 4);
			} else {
				this.data = dataOrWidth;
				this.width = Math.trunc(widthOrHeight);
				this.height =
					height === undefined
						? Math.trunc(dataOrWidth.length / (4 * Math.max(1, this.width)))
						: Math.trunc(height);
			}
			this.colorSpace = 'srgb';
		}
	}
	globalThis.ImageData = LiveImageData;

	function bitmapFromImageData(image, options) {
		const text = options || {};
		let width = Number(image.width);
		let height = Number(image.height);
		let data = new Uint8ClampedArray(image.data);
		if (text.resizeWidth !== undefined || text.resizeHeight !== undefined) {
			const nextWidth =
				text.resizeWidth === undefined ? width : Math.max(1, Math.trunc(Number(text.resizeWidth)));
			const nextHeight =
				text.resizeHeight === undefined
					? height
					: Math.max(1, Math.trunc(Number(text.resizeHeight)));
			const scaled = new Uint8ClampedArray(nextWidth * nextHeight * 4);
			for (let y = 0; y < nextHeight; y++) {
				const fromY = Math.min(height - 1, Math.floor((y * height) / nextHeight));
				for (let x = 0; x < nextWidth; x++) {
					const fromX = Math.min(width - 1, Math.floor((x * width) / nextWidth));
					const at = (y * nextWidth + x) * 4;
					const source = (fromY * width + fromX) * 4;
					scaled[at] = data[source];
					scaled[at + 1] = data[source + 1];
					scaled[at + 2] = data[source + 2];
					scaled[at + 3] = data[source + 3];
				}
			}
			data = scaled;
			width = nextWidth;
			height = nextHeight;
		}
		if (text.premultiplyAlpha === 'premultiply') {
			for (let at = 0; at < data.length; at += 4) {
				const alpha = data[at + 3] / 255;
				data[at] = Math.round(data[at] * alpha);
				data[at + 1] = Math.round(data[at + 1] * alpha);
				data[at + 2] = Math.round(data[at + 2] * alpha);
			}
		}
		return {
			width,
			height,
			data,
			format: text.colorSpaceConversion === 'none' ? 'rgba8' : 'rgba8',
			close() {},
		};
	}
	function bitmapFromDecoded(decoded) {
		return {
			width: decoded.width,
			height: decoded.height,
			data: new Uint8ClampedArray(decoded.pixels),
			format: decoded.format || 'rgba8',
			close() {},
		};
	}
	globalThis.createImageBitmap = async function createImageBitmapLive(source, options) {
		const text = options || {};
		if (source && typeof source === 'object' && source.data && source.width && source.height)
			return bitmapFromImageData(source, text);
		let buffer;
		if (typeof LiveBlob === 'function' && source instanceof LiveBlob)
			buffer = await source.arrayBuffer();
		else if (source instanceof ArrayBuffer) buffer = source;
		else if (ArrayBuffer.isView(source))
			buffer = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
		else if (source && typeof source.arrayBuffer === 'function')
			buffer = await source.arrayBuffer();
		else throw new TypeError('createImageBitmap received an unsupported image source');
		const decodeOptions = {};
		if (text.premultiplyAlpha === 'premultiply') decodeOptions.premultiplyAlpha = 'premultiply';
		else if (text.premultiplyAlpha === 'none') decodeOptions.premultiplyAlpha = 'none';
		if (text.colorSpaceConversion === 'none') decodeOptions.colorSpaceConversion = 'none';
		else if (text.colorSpaceConversion === 'default')
			decodeOptions.colorSpaceConversion = 'default';
		if (text.imageOrientation === 'flipY') decodeOptions.imageOrientation = 'flipY';
		else if (text.imageOrientation === 'from-image') decodeOptions.imageOrientation = 'from-image';
		if (text.resizeWidth !== undefined) decodeOptions.resizeWidth = text.resizeWidth;
		if (text.resizeHeight !== undefined) decodeOptions.resizeHeight = text.resizeHeight;
		if (text.resizeQuality !== undefined) decodeOptions.resizeQuality = text.resizeQuality;
		const decoded = await hooks.decodeImage(buffer, decodeOptions);
		return bitmapFromDecoded(decoded);
	};

	if (typeof globalThis.structuredClone !== 'function') {
		globalThis.structuredClone = (value) => JSON.parse(JSON.stringify(value));
	}
	if (!globalThis.crypto) {
		globalThis.crypto = {};
	}
	if (typeof globalThis.crypto.getRandomValues !== 'function') {
		globalThis.crypto.getRandomValues = (array) => {
			for (let at = 0; at < array.length; at++) array[at] = Math.floor(Math.random() * 256);
			return array;
		};
	}
	if (typeof globalThis.crypto.randomUUID !== 'function') {
		globalThis.crypto.randomUUID = () => {
			const hex = '0123456789abcdef';
			let out = '';
			for (let i = 0; i < 36; i++) {
				if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
				else if (i === 14) out += '4';
				else if (i === 19) out += hex[(Math.random() * 4) | 8];
				else out += hex[(Math.random() * 16) | 0];
			}
			return out;
		};
	}

	globalThis.__creekPreludeReady = true;
	log('info', 'NULL3D_CREEK_PRELUDE_OK');
})();
