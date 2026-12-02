// biome-ignore-all lint/complexity/noArguments: the driver keeps ES5 arguments objects
// biome-ignore-all lint/correctness/noUnusedVariables: the driver keeps the ES5 catch binding
// biome-ignore-all lint/complexity/useArrowFunction: the driver keeps ES5 function expressions for old JavaScriptCore
// biome-ignore-all lint/correctness/noInnerDeclarations: the driver targets the app's JavaScriptCore and keeps ES5 syntax
// biome-ignore-all lint/style/useTemplate: the driver keeps ES5 string concatenation for old JavaScriptCore
// biome-ignore-all lint/suspicious/noRedundantUseStrict: the driver is a classic script for old JavaScriptCore
// Runs the benchmark that was loaded before this script. The benchmark publishes
// globalThis.Null3DReplayBench with an asynchronous runJSON, or a plain entry function.
// Asynchronous runs are pumped by the host: setTimeout only queues a callback, and the
// native side calls __h2Pump until the result arrives.
(function () {
	'use strict';

	var options = globalThis.__h2Options || {};
	var captured = [];
	var originals = {
		log: console.log,
		info: console.info,
		warn: console.warn,
		error: console.error,
	};
	var timers = [];
	var state = { done: false };

	globalThis.__h2State = state;
	globalThis.setTimeout = function (callback) {
		timers.push(callback);
		return timers.length;
	};
	globalThis.clearTimeout = function () {};

	globalThis.__h2Pump = function () {
		var due = timers;
		timers = [];
		for (var index = 0; index < due.length; index++) {
			try {
				due[index]();
			} catch (error) {
				state.done = true;
				state.error = describe(error);
				break;
			}
		}
		return JSON.stringify(state);
	};

	function describe(error) {
		if (error === null || error === undefined) {
			return String(error);
		}
		if (typeof error.stack === 'string') {
			return String(error) + '\n' + error.stack;
		}
		return String(error);
	}

	function record(level) {
		return function () {
			var parts = [];
			for (var index = 0; index < arguments.length; index++) {
				var item = arguments[index];
				if (typeof item === 'string') {
					parts.push(item);
				} else {
					try {
						parts.push(JSON.stringify(item));
					} catch (error) {
						parts.push(String(item));
					}
				}
			}
			captured.push(parts.join(' '));
			originals[level].apply(console, arguments);
		};
	}

	console.log = record('log');
	console.info = record('info');
	console.warn = record('warn');
	console.error = record('error');

	function stringResult(value) {
		return typeof value === 'string' ? value : JSON.stringify(value);
	}

	var entry = null;
	var entryName = null;
	var candidates = [
		'runBenchmark',
		'runReplayBenchmark',
		'runReplayBench',
		'h2ReplayBenchmark',
		'benchmark',
	];

	for (var index = 0; index < candidates.length; index++) {
		var name = candidates[index];
		if (typeof globalThis[name] === 'function') {
			entry = globalThis[name];
			entryName = name;
			break;
		}
	}

	if (
		entry === null &&
		typeof globalThis.Null3DReplayBench === 'object' &&
		globalThis.Null3DReplayBench !== null
	) {
		var bench = globalThis.Null3DReplayBench;
		if (typeof bench.runModesJSON === 'function') {
			if (typeof globalThis.__h2NativeCall !== 'function') {
				throw new Error('Null3DReplayBench.runModesJSON needs globalThis.__h2NativeCall');
			}
			if (typeof globalThis.__h2NativeCallObject !== 'function') {
				throw new Error('Null3DReplayBench.runModesJSON needs globalThis.__h2NativeCallObject');
			}
			if (typeof globalThis.__h2NativeCallPacked !== 'function') {
				throw new Error('Null3DReplayBench.runModesJSON needs globalThis.__h2NativeCallPacked');
			}
			entry = function (settings) {
				return bench.runModesJSON(settings);
			};
			entryName = 'Null3DReplayBench.runModesJSON';
		} else if (typeof bench.runJSON === 'function') {
			entry = function (settings) {
				return bench.runJSON(settings);
			};
			entryName = 'Null3DReplayBench.runJSON';
		} else if (typeof bench.run === 'function') {
			entry = function (settings) {
				return bench.run(settings);
			};
			entryName = 'Null3DReplayBench.run';
		}
	}

	if (entry === null) {
		throw new Error(
			'No benchmark entry point found. Tried: ' +
				candidates.join(', ') +
				', Null3DReplayBench.runModesJSON, Null3DReplayBench.runJSON and Null3DReplayBench.run',
		);
	}

	var value = entry(options);
	if (value !== null && typeof value === 'object' && typeof value.then === 'function') {
		value.then(
			function (result) {
				try {
					var text = stringResult(result);
					JSON.parse(text);
					state.done = true;
					state.value = text;
				} catch (error) {
					state.done = true;
					state.error = 'The benchmark result is not valid JSON: ' + describe(error);
				}
			},
			function (error) {
				state.done = true;
				state.error = describe(error);
			},
		);
		return '__H2_PENDING__';
	}

	var text = null;
	if (typeof value === 'string') {
		text = value;
	} else if (value !== undefined) {
		text = JSON.stringify(value);
	} else {
		for (var line = captured.length - 1; line >= 0; line--) {
			var marker = captured[line].indexOf('H2RESULT:');
			if (marker !== -1) {
				text = captured[line].slice(marker + 'H2RESULT:'.length).trim();
				break;
			}
		}
	}

	if (text === null) {
		throw new Error(
			'The benchmark through ' +
				entryName +
				' returned no value and printed no line prefixed with H2RESULT:',
		);
	}

	JSON.parse(text);
	return text;
})();
