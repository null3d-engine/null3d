// Runs functions of a WGSL text on the CPU, so a unit test can check what a shader works out without
// a GPU. It reads the part of WGSL that the examples' small functions use: numbers, booleans, vectors
// with their swizzles, a matrix times a vector, `let`, `var`, assignments, `if`, `for`, `break`,
// `continue` and `return`. An assignment to a name that the function does not hold writes the global of that name. A
// division of whole numbers drops its remainder: the runner knows them by the types that the text
// writes, its structs' fields among them. A test gives the globals, the textures' reads and any
// function that it stands in for. For tests alone: no example loads it.

/** A value of the shader: a vector is an array, and a struct is an object. */
export type Value = number | boolean | string | undefined | Value[] | { [name: string]: Value };
/** A function that a test stands in for, or one of WGSL's own. */
type Native = (...values: never[]) => Value;
type Scope = Map<string, Value>;
/** Reads a value. `whole` is true where the type is `i32`, `u32` or a vector of them. */
type Read = ((scope: Scope) => Value) & { whole?: boolean };
/** A statement. It returns an array that holds the function's value once the function returned. */
type Run = (scope: Scope) => [Value] | undefined;
/** What a `break` returns: the loop round it ends there. */
const BREAK: [Value] = [undefined];
/** What a `continue` returns: the loop goes on with its next round. */
const CONTINUE: [Value] = [undefined];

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
/** The product, which for a matrix, an array of its columns, and a vector is a vector. */
const product = (a: Value, b: Value): Value =>
	Array.isArray(a) && Array.isArray(a[0]) && Array.isArray(b)
		? a.map((column, c) => each(column, b[c], TIMES)).reduce((sum, v) => each(sum, v, PLUS))
		: each(a, b, TIMES);
const TIMES = (a: number, b: number) => a * b;
const PLUS = (a: number, b: number) => a + b;
const MINUS = (a: number, b: number) => a - b;

/** Whether the type that `words` write is of whole numbers. */
const isWhole = (words: string) => /^\s*(?:[iu]32|vec[234](?:[iu]|<[iu]32>))\b/.test(words);
/** The functions whose value has the type of what they take, and how many of those say it. */
const KEEPS: Record<string, number> = { abs: 1, min: 2, max: 2, clamp: 3, select: 2 };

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
	fract: one((v) => v - Math.floor(v)),
	sqrt: one(Math.sqrt),
	log2: one(Math.log2),
	exp2: one((v) => 2 ** v),
	sin: one(Math.sin),
	cos: one(Math.cos),
	saturate: one((v) => Math.min(1, Math.max(0, v))),
	min: two(Math.min),
	max: two(Math.max),
	clamp: (v: Value, low: Value, high: Value) => each(each(v, low, Math.max), high, Math.min),
	mix: (a: Value, b: Value, share: Value) =>
		each(each(a, each(1, share, MINUS), TIMES), each(b, share, TIMES), PLUS),
	normalize: (v: number[]) => v.map((c) => c / Math.sqrt(dot(v, v))),
	dot,
	cross: ([a = 0, b = 0, c = 0]: number[], [d = 0, e = 0, f = 0]: number[]) => [
		b * f - c * e,
		c * d - a * f,
		a * e - b * d,
	],
	any: (v: boolean[]) => v.some(Boolean),
	all: (v: boolean[]) => v.every(Boolean),
	select: (no: Value, yes: Value, when: Value) =>
		Array.isArray(when) && Array.isArray(no) && Array.isArray(yes)
			? when.map((yesHere, c) => (yesHere ? yes[c] : no[c]))
			: when
				? yes
				: no,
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
	{ '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b },
];

class Parser {
	private at = 0;
	private readonly words: string[];
	/** The function's own names so far, and whether each is of whole numbers. */
	private readonly own = new Map<string, boolean>();

	constructor(
		text: string,
		private readonly known: (name: string) => Native,
		private readonly globals: { [name: string]: Value },
		/** Whether a constant, a function or a struct's field of the text is of whole numbers. */
		private readonly wholes: ReadonlySet<string> = new Set(),
	) {
		const code = text.replace(/\/\/[^\n]*/g, '');
		this.words =
			code.match(
				/0x[\da-f]+[iu]?|\d+\.?\d*(?:e[-+]?\d+)?[fuih]?|\w+|&&|\|\||<<|>>|->|[-+*/]=|[<>=!]=|\+\+|--|[^\s\w]/gi,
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

	/** Passes over a type, up to the word that ends it, and says whether it is of whole numbers. */
	private skipType(ends: readonly string[]): boolean {
		let words = '';
		while (!ends.includes(this.next)) words += this.take();
		return isWhole(words.replace(/^(?::|->)/, ''));
	}

	/** Passes over an attribute, whose `@` is taken, such as `@builtin(position)`. */
	private skipAttribute(): void {
		this.take();
		if (this.had('(')) while (!this.had(')')) this.take();
	}

	/** A whole function: the names of what it takes, and its body. */
	fn(): { names: string[]; body: Run } {
		this.take('fn');
		this.take();
		this.take('(');
		const names: string[] = [];
		while (!this.had(')')) {
			while (this.had('@')) this.skipAttribute();
			const name = this.take();
			names.push(name);
			this.own.set(name, this.skipType([',', ')']));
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
					if (done === BREAK) break;
					if (done && done !== CONTINUE) return done;
				}
				return undefined;
			};
		}
		if (this.had('break')) {
			this.take(';');
			return () => BREAK;
		}
		if (this.had('continue')) {
			this.take(';');
			return () => CONTINUE;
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

	/** A declaration, an assignment to a name or to one part of it, or a call. */
	private simple(): Run {
		const start = this.at;
		const word = this.take();
		if (word === 'let' || word === 'var' || word === 'const') {
			const name = this.take();
			const typed = this.next === ':';
			const whole = this.skipType(['=']);
			this.take('=');
			const value = this.value();
			this.own.set(name, typed ? whole : value.whole === true);
			return (scope) => void scope.set(name, value(scope));
		}
		const part = this.next === '.' ? this.part() : undefined;
		if (part !== undefined) return this.writePart(word, part);
		const then = this.take();
		/** Writes a value where the name lives: in the function, or in the globals. */
		const set = (scope: Scope, value: Value): undefined => {
			if (!scope.has(word) && word in this.globals) this.globals[word] = value;
			else scope.set(word, value);
			return undefined;
		};
		const left: Read = (scope) => (scope.has(word) ? scope.get(word) : this.globals[word]);
		left.whole = this.own.get(word);
		if (then === '++') return (scope) => set(scope, (left(scope) as number) + 1);
		if (then === '=' || /^[-+*/]=$/.test(then)) {
			const value = this.value();
			if (then === '=') return (scope) => set(scope, value(scope));
			const made = this.binary(then[0] as string, left, value);
			return (scope) => set(scope, made(scope));
		}
		this.at = start;
		const call = this.value();
		return (scope) => void call(scope);
	}

	/** The part that a statement writes, such as the `x` of `shade.x = 1.0`; undefined for any other. */
	private part(): string | undefined {
		const start = this.at;
		this.take('.');
		const name = this.take();
		if (/^[-+*/]?=$/.test(this.next)) return name;
		this.at = start;
		return undefined;
	}

	/**
	 * Writes the part `name` of the value `word`. The value is copied first, because a `var` that
	 * took its value from another name must not change that one.
	 */
	private writePart(word: string, name: string): Run {
		const then = this.take();
		const given = this.value();
		const at = (of: Value) => (Array.isArray(of) ? (AXES[name] as number) : name);
		const whole: Read = (scope) => (scope.has(word) ? scope.get(word) : this.globals[word]);
		const old: Read = (scope) => {
			const of = whole(scope);
			return (of as Record<string | number, Value>)[at(of)];
		};
		const made = then === '=' ? given : this.binary(then[0] as string, old, given);
		return (scope) => {
			const of = whole(scope);
			const copy = (Array.isArray(of) ? [...of] : { ...(of as object) }) as Value;
			(copy as Record<string | number, Value>)[at(of)] = made(scope);
			if (!scope.has(word) && word in this.globals) this.globals[word] = copy;
			else scope.set(word, copy);
			return undefined;
		};
	}

	/** The value that the operator `word` makes of two. */
	private binary(word: string, a: Read, b: Read): Read {
		const make = BINARY.find((level) => Object.hasOwn(level, word))?.[word];
		if (!make) throw new Error(`run-wgsl: ${word} is no operator`);
		const whole = a.whole === true && b.whole === true;
		if (word === '&&') return (scope) => (a(scope) ? b(scope) : false);
		if (word === '||') return (scope) => (a(scope) ? true : b(scope));
		const found: Read =
			word === '*'
				? (scope) => product(a(scope), b(scope))
				: whole && word === '/'
					? (scope) => each(a(scope), b(scope), (a, b) => Math.trunc(a / b))
					: (scope) => each(a(scope), b(scope), make);
		found.whole = whole;
		return found;
	}

	private value(level = 0): Read {
		const makes = BINARY[level];
		if (!makes) return this.unary();
		let left = this.value(level + 1);
		while (Object.hasOwn(makes, this.next)) {
			left = this.binary(this.take(), left, this.value(level + 1));
		}
		return left;
	}

	private unary(): Read {
		if (this.had('-')) {
			const value = this.unary();
			return this.typed((scope) => each(value(scope), 0, (v) => -v), value.whole);
		}
		if (this.had('!')) {
			const value = this.unary();
			return (scope) => !value(scope);
		}
		return this.after(this.single());
	}

	/** `read`, of whole numbers where `whole` is true. */
	private typed(read: Read, whole: boolean | undefined): Read {
		read.whole = whole === true;
		return read;
	}

	private single(): Read {
		if (this.had('(')) {
			const value = this.value();
			this.take(')');
			return value;
		}
		const word = this.take();
		if (/^\d/.test(word)) {
			const number = /^0x/i.test(word)
				? Number(word.replace(/[iu]$/, ''))
				: Number.parseFloat(word);
			return this.typed(() => number, /^(?:0x[\da-f]+|\d+)[iu]?$/i.test(word));
		}
		if (word === 'true' || word === 'false') return () => word === 'true';
		if (this.had('(')) {
			const values: Read[] = [];
			while (!this.had(')')) {
				values.push(this.value());
				this.had(',');
			}
			const says = KEEPS[word];
			const whole =
				says === undefined
					? isWhole(word) || this.wholes.has(word)
					: values.slice(0, says).every((value) => value.whole);
			return this.typed(
				(scope) => this.known(word)(...(values.map((value) => value(scope)) as never[])),
				whole,
			);
		}
		return this.typed((scope) => {
			if (scope.has(word)) return scope.get(word);
			if (word in this.globals) return this.globals[word];
			throw new Error(`run-wgsl: ${word} has no value`);
		}, this.own.get(word) ?? this.wholes.has(word));
	}

	/** The fields, swizzles and places that follow a value. */
	private after(value: Read): Read {
		if (this.had('.')) {
			const name = this.take();
			const part: Read = (scope) => {
				const of = value(scope) as Value[] & Record<string, Value>;
				if (!Array.isArray(of)) return (of as Record<string, Value>)[name];
				const places = [...name].map((axis) => of[AXES[axis] as number]);
				return places.length === 1 ? places[0] : places;
			};
			return this.after(this.typed(part, value.whole || this.wholes.has(name)));
		}
		if (this.had('[')) {
			const place = this.value();
			this.take(']');
			const part: Read = (scope) => (value(scope) as Value[])[place(scope) as number];
			return this.after(this.typed(part, value.whole));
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
	const wholes = new Set<string>();
	for (const [, name, type] of text.matchAll(/^(?:const|[ \t]+)[ \t]*(\w+): ([\w<>]+)(?: =|,$)/gm))
		if (isWhole(type as string)) wholes.add(name as string);
	for (const [, name, type] of text.matchAll(/^fn (\w+)\([^{]*\) -> ([\w<>]+)/gm))
		if (isWhole(type as string)) wholes.add(name as string);
	const known = (name: string): Native => {
		const found = natives[name] ?? made.get(name) ?? NATIVE[name];
		if (found) return found;
		const from = text.search(new RegExp(`^fn ${name}\\(`, 'm'));
		if (from < 0) throw new Error(`run-wgsl: no function ${name}`);
		const { names, body } = new Parser(
			text.slice(from, text.indexOf('\n}', from) + 2),
			known,
			globals,
			wholes,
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
		const { body } = new Parser(`fn value() { return ${value}; }`, known, globals, wholes).fn();
		constants.set(name as string, body(constants)?.[0]);
	}
	return (name, ...values) => known(name)(...(values as never[]));
}
