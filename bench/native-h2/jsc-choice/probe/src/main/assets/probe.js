// Reports what one JavaScriptCore build offers. It keeps ES5 syntax, so the oldest engine under
// test can parse it, and it hands each newer form to eval as text.
// biome-ignore-all lint/complexity/useArrowFunction: the probe keeps ES5 syntax for the oldest engine
// biome-ignore-all lint/security/noGlobalEval: each syntax check must fail alone
// biome-ignore-all lint/suspicious/noRedundantUseStrict: the probe is a classic script
// biome-ignore-all lint/correctness/noInnerDeclarations: the probe keeps ES5 syntax for the oldest engine
// biome-ignore-all lint/style/useTemplate: the probe keeps ES5 syntax for the oldest engine
(function () {
	'use strict';

	var evaluate = eval;

	function attempt(source) {
		try {
			return evaluate(source) === true ? 'yes' : 'wrong answer';
		} catch (error) {
			return 'no: ' + String(error).slice(0, 120);
		}
	}

	function attemptAll(sources) {
		var answers = {};
		Object.keys(sources).forEach(function (name) {
			answers[name] = attempt(sources[name]);
		});
		return answers;
	}

	var syntax = attemptAll({
		'optional chaining': '({ a: 1 })?.a === 1 && undefined?.b === undefined',
		'nullish coalescing': '(null ?? 2) === 2',
		'logical assignment': '(function () { var a = null; a ??= 3; return a === 3; })()',
		'class fields': 'new (class { a = 4; })().a === 4',
		'private fields': 'new (class { #a = 5; get b() { return this.#a; } })().b === 5',
		'private methods': 'new (class { #a() { return 6; } b() { return this.#a(); } })().b() === 6',
		'static blocks': '(class { static a; static { this.a = 7; } }).a === 7',
		'numeric separators': '1_000 === 1000',
		'BigInt literals': 'typeof 1n === "bigint"',
		'async functions': 'typeof (async () => 1)().then === "function"',
		'regexp lookbehind': '/(?<=a)b/.test("ab")',
		'regexp v flag': '/[\\p{L}--[a-z]]/v.test("A")',
		'using declarations': '(function () { { using a = null; } return true; })()',
	});

	var library = attemptAll({
		'Array.prototype.at': '[1, 2].at(-1) === 2',
		'Array.prototype.findLast': '[1, 2].findLast(function () { return true; }) === 2',
		'Array.prototype.toSorted': '[2, 1].toSorted()[0] === 1',
		'Object.hasOwn': 'Object.hasOwn({ a: 1 }, "a")',
		'Object.fromEntries': 'Object.fromEntries([["a", 1]]).a === 1',
		'String.prototype.replaceAll': '"aa".replaceAll("a", "b") === "bb"',
		'String.prototype.matchAll': 'typeof "a".matchAll === "function"',
		'Promise.allSettled': 'typeof Promise.allSettled === "function"',
		'Promise.withResolvers': 'typeof Promise.withResolvers === "function"',
		'Atomics.waitAsync': 'typeof Atomics.waitAsync === "function"',
		WeakRef: 'new WeakRef({}).deref() !== null',
		FinalizationRegistry: 'typeof new FinalizationRegistry(function () {}).register === "function"',
		BigInt64Array: 'new BigInt64Array(1).length === 1',
		'resizable ArrayBuffer': 'new ArrayBuffer(8, { maxByteLength: 16 }).resizable === true',
		SharedArrayBuffer: 'new SharedArrayBuffer(8).byteLength === 8',
		'growable SharedArrayBuffer':
			'new SharedArrayBuffer(8, { maxByteLength: 16 }).growable === true',
		Intl: 'typeof Intl.NumberFormat === "function"',
	});

	var host = attemptAll({
		performance: 'typeof performance === "object"',
		queueMicrotask: 'typeof queueMicrotask === "function"',
		setTimeout: 'typeof setTimeout === "function"',
		structuredClone: 'typeof structuredClone === "function"',
		TextEncoder: 'typeof TextEncoder === "function"',
		TextDecoder: 'typeof TextDecoder === "function"',
		URL: 'typeof URL === "function"',
	});

	// A module with one function that adds two numbers.
	var addModule = [
		0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100,
		100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11,
	];
	globalThis.__addModule = new Uint8Array(addModule);

	var webAssembly = attemptAll({
		global: 'typeof WebAssembly === "object"',
		'runs a module':
			'new WebAssembly.Instance(new WebAssembly.Module(__addModule)).exports.add(2, 3) === 5',
		'shared memory':
			'new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true }).buffer instanceof SharedArrayBuffer',
		'memory growth':
			'(function () { var m = new WebAssembly.Memory({ initial: 1, maximum: 2 }); m.grow(1); return m.buffer.byteLength === 131072; })()',
	});

	function time(run) {
		run();
		var start = __now();
		run();
		return Math.round((__now() - start) * 1000) / 1000;
	}

	var values = new Float32Array(65536);
	var timing = {
		typedArrayLoopMs: time(function () {
			for (var pass = 0; pass < 200; pass++)
				for (var index = 0; index < values.length; index++)
					values[index] = values[index] * 0.5 + index;
		}),
		objectLoopMs: time(function () {
			var point = { x: 0, y: 1 };
			for (var index = 0; index < 5000000; index++) {
				point.x = point.x + point.y;
				point.y = point.x * 1e-9;
			}
			return point;
		}),
	};

	return JSON.stringify({
		syntax: syntax,
		library: library,
		host: host,
		webAssembly: webAssembly,
		timing: timing,
	});
})();
