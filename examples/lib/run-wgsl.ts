// Runs functions of a WGSL text on the CPU, so a unit test can check what a shader works out without
// a GPU. It reads the part of WGSL that the examples' small functions use: numbers, booleans, vectors
// with their swizzles, `let`, `var`, assignments, `if`, `for` and `return`. A test gives the globals,
// the textures' reads and any function that it stands in for. For tests alone: no example loads it.

/** A value of the shader: a vector is an array, and a struct is an object. */
export type Value = number | boolean | string | undefined | Value[] | { [name: string]: Value };
/** A function that a test stands in for, or one of WGSL's own. */
type Native = (...values: never[]) => Value;
type Scope = Map<string, Value>;
type Read = (scope: Scope) => Value;
/** A statement. It returns an array that holds the function's value once the function returned. */
type Run = (scope: Scope) => [Value] | undefined;

const AXES: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };
const each = (a: Value, b: Value, make: (a: number, b: number) => number | boolean): Value => {
	if (Array.isArray(a)) return a.map((v, c) => each(v, Array.isArray(b) ? b[c] : b, make));
	if (Array.isArray(b)) return b.map((v) => each(a, v, make));
	return make(a as number, b as number);
};
const one =
	(make: (v: number) => number): Native =>
	(v: Value) =>
		each(v, 0, make);
const two =
	(make: (a: number, b: number) => number): Native =>
	(a: Value, b: Value) =>
		each(a, b, make);
const dot = (a: number[], b: number[]) => a.reduce((sum, v, c) => sum + v * (b[c] as number), 0);
const vector =
	(size: number, whole = (v: number) => v): Native =>
	(...parts: Value[]) => {
		const all = parts.flat() as number[];
		return Array.from({ length: size }, (_, c) =>
			whole((all.length === 1 ? all[0] : all[c]) as number),
		);
	};
const whole = one(Math.trunc);

const NATIVE: Record<string, Native> = {
	vec2f: vector(2),
	vec3f: vector(3),
	vec4f: vector(4),
	vec2i: vector(2, Math.trunc),
	vec2u: vector(2, Math.trunc),
	vec3u: vector(3, Math.trunc),
	f32: one(Number),
	i32: whole,
	u32: whole,
	abs: one(Math.abs),
	floor: one(Math.floor),
	sqrt: one(Math.sqrt),
	log2: one(Math.log2),
	exp2: one((v) => 2 ** v),
	sin: one(Math.sin),
	cos: one(Math.cos),
	saturate: one((v) => Math.min(1, Math.max(0, v))),
	min: two(Math.min),
	max: two(Math.max),
	clamp: (v: Value, low: Value, high: Value) => each(each(v, low, Math.max), high, Math.min),
	normalize: (v: number[]) => v.map((c) => c / Math.sqrt(dot(v, v))),
	dot,
	cross: ([a = 0, b = 0, c = 0]: number[], [d = 0, e = 0, f = 0]: number[]) => [
		b * f - c * e,
		c * d - a * f,
		a * e - b * d,
	],
	any: (v: boolean[]) => v.some(Boolean),
	all: (v: boolean[]) => v.every(Boolean),
	select: (no: Value, yes: Value, when: boolean) => (when ? yes : no),
};

/** The operators that take two values, from the loosest to the tightest. */
const BINARY: Record<string, (a: number, b: number) => number | boolean>[] = [
	{ '||': (a, b) => a || b },
	{ '&&': (a, b) => a && b },
	{ '|': (a, b) => (a | b) >>> 0 },
	{ '^': (a, b) => (a ^ b) >>> 0 },
	{ '&': (a, b) => (a & b) >>> 0 },
	{ '==': (a, b) => a === b, '!=': (a, b) => a !== b },
	{
		'<': (a, b) => a < b,
		'>': (a, b) => a > b,
		'<=': (a, b) => a <= b,
		'>=': (a, b) => a >= b,
	},
	{ '<<': (a, b) => (a << b) >>> 0, '>>': (a, b) => a >>> b },
	{ '+': (a, b) => a + b, '-': (a, b) => a - b },
	{ '*': (a, b) => a * b, '/': (a, b) => a / b },
];

class Parser {
	private at = 0;
	private readonly words: string[];

	constructor(
		text: string,
		private readonly known: (name: string) => Native,
		private readonly globals: { [name: string]: Value },
	) {
		const code = text.replace(/\/\/[^\n]*/g, '');
		this.words =
			code.match(
				/\d+\.?\d*(?:e[-+]?\d+)?[fuih]?|\w+|&&|\|\||<<|>>|->|[-+*/]=|[<>=!]=|\+\+|--|[^\s\w]/g,
			) ?? [];
	}

	private get next(): string {
		return this.words[this.at] ?? '';
	}

	private take(word?: string): string {
		const found = this.next;
		if (word !== undefined && found !== word)
			throw new Error(`run-wgsl: ${word} expected, not ${found || 'the end'}`);
		this.at++;
		return found;
	}

	private had(word: string): boolean {
		if (this.next !== word) return false;
		this.at++;
		return true;
	}

	/** Passes over a type, up to the word that ends it. */
	private skipType(ends: readonly string[]): void {
		while (!ends.includes(this.next)) this.take();
	}

	/** A whole function: the names of what it takes, and its body. */
	fn(): { names: string[]; body: Run } {
		this.take('fn');
		this.take();
		this.take('(');
		const names: string[] = [];
		while (!this.had(')')) {
			names.push(this.take());
			this.skipType([',', ')']);
			this.had(',');
		}
		this.skipType(['{']);
		return { names, body: this.block() };
	}

	private block(): Run {
		this.take('{');
		const lines: Run[] = [];
		while (!this.had('}')) lines.push(this.line());
		return (scope) => {
			for (const line of lines) {
				const done = line(scope);
				if (done) return done;
			}
			return undefined;
		};
	}

	private line(): Run {
		if (this.next === '{') return this.block();
		if (this.had('if')) {
			const test = this.value();
			const yes = this.block();
			const no = this.had('else') ? this.line() : undefined;
			return (scope) => (test(scope) ? yes(scope) : no?.(scope));
		}
		if (this.had('for')) {
			this.take('(');
			const first = this.simple();
			this.take(';');
			const test = this.value();
			this.take(';');
			const step = this.simple();
			this.take(')');
			const body = this.block();
			return (scope) => {
				for (first(scope); test(scope); step(scope)) {
					const done = body(scope);
					if (done) return done;
				}
				return undefined;
			};
		}
		if (this.had('return')) {
			const value = this.next === ';' ? () => undefined : this.value();
			this.take(';');
			return (scope) => [value(scope)];
		}
		const line = this.simple();
		this.take(';');
		return line;
	}

	/** A declaration, an assignment to a whole name, or a call. */
	private simple(): Run {
		const start = this.at;
		const word = this.take();
		if (word === 'let' || word === 'var' || word === 'const') {
			const name = this.take();
			this.skipType(['=']);
			this.take('=');
			const value = this.value();
			return (scope) => void scope.set(name, value(scope));
		}
		const then = this.take();
		if (then === '++') return (scope) => void scope.set(word, (scope.get(word) as number) + 1);
		if (then === '=' || /^[-+*/]=$/.test(then)) {
			const value = this.value();
			const make = then === '=' ? undefined : this.operator(then[0] as string);
			return (scope) =>
				void scope.set(word, make ? each(scope.get(word), value(scope), make) : value(scope));
		}
		this.at = start;
		const call = this.value();
		return (scope) => void call(scope);
	}

	private operator(word: string): (a: number, b: number) => number | boolean {
		const found = BINARY.find((level) => word in level)?.[word];
		if (!found) throw new Error(`run-wgsl: ${word} is no operator`);
		return found;
	}

	private value(level = 0): Read {
		const makes = BINARY[level];
		if (!makes) return this.unary();
		let left = this.value(level + 1);
		while (Object.hasOwn(makes, this.next)) {
			const word = this.take();
			const [a, b] = [left, this.value(level + 1)];
			const make = makes[word] as (a: number, b: number) => number | boolean;
			if (word === '&&') left = (scope) => (a(scope) ? b(scope) : false);
			else if (word === '||') left = (scope) => (a(scope) ? true : b(scope));
			else left = (scope) => each(a(scope), b(scope), make);
		}
		return left;
	}

	private unary(): Read {
		if (this.had('-')) {
			const value = this.unary();
			return (scope) => each(value(scope), 0, (v) => -v);
		}
		if (this.had('!')) {
			const value = this.unary();
			return (scope) => !value(scope);
		}
		return this.after(this.single());
	}

	private single(): Read {
		if (this.had('(')) {
			const value = this.value();
			this.take(')');
			return value;
		}
		const word = this.take();
		if (/^\d/.test(word)) {
			const number = Number.parseFloat(word);
			return () => number;
		}
		if (word === 'true' || word === 'false') return () => word === 'true';
		if (this.had('(')) {
			const values: Read[] = [];
			while (!this.had(')')) {
				values.push(this.value());
				this.had(',');
			}
			return (scope) => this.known(word)(...(values.map((value) => value(scope)) as never[]));
		}
		return (scope) => {
			if (scope.has(word)) return scope.get(word);
			if (word in this.globals) return this.globals[word];
			throw new Error(`run-wgsl: ${word} has no value`);
		};
	}

	/** The fields, swizzles and places that follow a value. */
	private after(value: Read): Read {
		if (this.had('.')) {
			const name = this.take();
			return this.after((scope) => {
				const of = value(scope) as Value[] & Record<string, Value>;
				if (!Array.isArray(of)) return (of as Record<string, Value>)[name];
				const places = [...name].map((axis) => of[AXES[axis] as number]);
				return places.length === 1 ? places[0] : places;
			});
		}
		if (this.had('[')) {
			const place = this.value();
			this.take(']');
			return this.after((scope) => (value(scope) as Value[])[place(scope) as number]);
		}
		return value;
	}
}

/**
 * The functions of a WGSL `text`, to call from a test by their names. `globals` holds the values that
 * they read, which a test may change at any time. `natives` holds the functions that the text
 * takes from elsewhere, or that the test stands in for. The text's own `const` lines come along.
 */
export function runWgsl(
	text: string,
	globals: { [name: string]: Value },
	natives: Record<string, Native> = {},
): (name: string, ...values: Value[]) => Value {
	const constants: Scope = new Map();
	const made = new Map<string, Native>();
	const known = (name: string): Native => {
		const found = natives[name] ?? made.get(name) ?? NATIVE[name];
		if (found) return found;
		const from = text.search(new RegExp(`^fn ${name}\\(`, 'm'));
		if (from < 0) throw new Error(`run-wgsl: no function ${name}`);
		const { names, body } = new Parser(
			text.slice(from, text.indexOf('\n}', from) + 2),
			known,
			globals,
		).fn();
		const call = (...values: Value[]) => {
			const scope: Scope = new Map(constants);
			for (const [at, name] of names.entries()) scope.set(name, values[at]);
			return body(scope)?.[0];
		};
		made.set(name, call as Native);
		return call as Native;
	};
	for (const [, name, value] of text.matchAll(/^const (\w+)[^=\n]*= ([^;]+);/gm)) {
		const { body } = new Parser(`fn value() { return ${value}; }`, known, globals).fn();
		constants.set(name as string, body(constants)?.[0]);
	}
	return (name, ...values) => known(name)(...(values as never[]));
}
