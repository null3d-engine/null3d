import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';

const source = readFileSync(
	join(import.meta.dir, '../native-h2/jsc-choice/scripts/stand-ins.js'),
	'utf8',
);

test('the compatibility stand-ins fill missing functions without recursing', () => {
	const context = createContext({});
	runInContext(
		`
		delete Object.hasOwn;
		delete globalThis.Atomics;
		delete globalThis.WeakRef;
		delete globalThis.FinalizationRegistry;
		Array.prototype.at = undefined;
		String.prototype.at = undefined;
		`,
		context,
	);
	runInContext(source, context);
	const answers = runInContext(
		`({
			own: Object.hasOwn({ a: 1 }, 'a'),
			ownUndefined: Object.hasOwn({ a: undefined }, 'a'),
			missing: Object.hasOwn({ a: 1 }, 'b'),
			atomic: Atomics.add(new Int32Array(1), 0, 2),
			weak: new WeakRef({}).deref() !== null,
			arrayAt: [1, 2].at(-1),
			stringAt: 'ab'.at(-1),
		})`,
		context,
	);
	expect(answers).toEqual({
		own: true,
		ownUndefined: true,
		missing: false,
		atomic: 0,
		weak: true,
		arrayAt: 2,
		stringAt: 'b',
	});
});
