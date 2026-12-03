// biome-ignore-all lint/complexity/noArguments: the probe keeps ES5 arguments objects
// biome-ignore-all lint/correctness/noUnusedVariables: the probe keeps the ES5 catch binding
// biome-ignore-all lint/complexity/useArrowFunction: the probe keeps ES5 function expressions for old JavaScriptCore
// biome-ignore-all lint/correctness/noInnerDeclarations: the probe targets the app's JavaScriptCore and keeps ES5 syntax
// biome-ignore-all lint/style/useTemplate: the probe keeps ES5 string concatenation for old JavaScriptCore
// biome-ignore-all lint/suspicious/noRedundantUseStrict: the probe is a classic script for old JavaScriptCore
// A fixed workload that separates a just-in-time compiler from an interpreter.
// It is not part of the replay result; it shows which mode the process actually used.
(function () {
	'use strict';

	function integerLoop(count) {
		var sum = 0;
		for (var index = 0; index < count; index++) {
			sum = (sum + index * 3) | 0;
		}
		return sum;
	}

	function floatLoop(count) {
		var value = 0.5;
		for (var index = 0; index < count; index++) {
			value = value * 1.0000001 + 0.1;
		}
		return value;
	}

	function warmup() {
		for (var round = 0; round < 40; round++) {
			integerLoop(5000);
			floatLoop(2000);
		}
	}

	warmup();

	var start = performance.now();
	var integerChecksum = integerLoop(5000000);
	var integerMs = performance.now() - start;

	start = performance.now();
	var floatChecksum = floatLoop(2000000);
	var floatMs = performance.now() - start;

	return JSON.stringify({
		probe: 'integer-and-float-v1',
		integerMs: Math.round(integerMs * 1000) / 1000,
		floatMs: Math.round(floatMs * 1000) / 1000,
		integerChecksum: integerChecksum,
		floatChecksum: floatChecksum,
	});
})();
