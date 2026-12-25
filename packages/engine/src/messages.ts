// The shared A2 message contract for sketch/page and sketch/native UI messages. A contract names
// each message and gives its JSON value shape; the typed helpers validate both directions and
// require JSON-compatible values. Existing untyped page.post and ctx.page.onMessage calls keep
// their existing behavior.

import {
	parseStrictJson,
	serializeStrictJson,
	validateMessageName,
} from './host/services/strict-json.ts';

/**
 * A JSON value: the only values that may cross the native message wire.
 *
 * @category api/ui
 */
export type JsonValue =
	| null
	| boolean
	| number
	| string
	| JsonValue[]
	| { readonly [key: string]: JsonValue };

/**
 * A message value schema. Objects have exactly the named fields.
 *
 * @category api/ui
 */
export type MessageSchema =
	| 'null'
	| 'boolean'
	| 'number'
	| 'string'
	| 'json'
	| { readonly kind: 'array'; readonly items?: MessageSchema }
	| { readonly kind: 'object'; readonly fields: Readonly<Record<string, MessageSchema>> };

/**
 * The TypeScript value for a message schema.
 *
 * @category api/ui
 */
export type MessageValue<S extends MessageSchema> = S extends 'null'
	? null
	: S extends 'boolean'
		? boolean
		: S extends 'number'
			? number
			: S extends 'string'
				? string
				: S extends 'json'
					? JsonValue
					: S extends { readonly kind: 'array'; readonly items: infer I }
						? I extends MessageSchema
							? MessageValue<I>[]
							: JsonValue[]
						: S extends { readonly kind: 'object'; readonly fields: infer F }
							? F extends Readonly<Record<string, MessageSchema>>
								? { -readonly [K in keyof F]: MessageValue<F[K]> }
								: never
							: never;

/**
 * A map of message names to their value schemas.
 *
 * @category api/ui
 */
export type MessageSchemaMap = Readonly<Record<string, MessageSchema>>;

/**
 * A sketch page messaging surface, as `ctx.page` provides it.
 *
 * @category api/ui
 */
export interface SketchMessagePage {
	/** Sends a message from the sketch to the page. */
	post(name: string, data?: unknown, transfer?: Transferable[]): void;
	/** Receives messages that the page sends to the sketch. */
	onMessage(handler: (name: string, data: unknown) => void): () => void;
}

/**
 * A page engine messaging surface, as `engine` provides it.
 *
 * @category api/ui
 */
export interface EngineMessagePage {
	/** Sends a message from the page to the sketch. */
	postToSketch(name: string, data?: unknown, transfer?: Transferable[]): void;
	/** Receives messages that the sketch sends to the page. */
	onSketchMessage(handler: (name: string, data: unknown) => void): () => void;
}

/**
 * The message names and value for one schema.
 *
 * @category api/ui
 */
export type MessageEvent<S extends MessageSchemaMap> = {
	[K in keyof S & string]: { readonly name: K; readonly data: MessageValue<S[K]> };
}[keyof S & string];

/**
 * One typed end of a message channel.
 *
 * @category api/ui
 */
export interface MessageEndpoint<S extends MessageSchemaMap> {
	/** Sends one named message after validating its value against the contract. */
	send<K extends keyof S & string>(name: K, data: MessageValue<S[K]>): void;
	/** Receives every valid message of the contract, or the named message when a name is given. */
	on(handler: (event: MessageEvent<S>) => void): () => void;
	/** Receives one named message of the contract. */
	on<K extends keyof S & string>(name: K, handler: (data: MessageValue<S[K]>) => void): () => void;
}

/**
 * The runtime schema and typed helpers for a message contract.
 *
 * @category api/ui
 */
export interface DefinedMessages<S extends MessageSchemaMap> {
	/** The declared message schemas. */
	readonly schema: S;
	/** The declared message names, in declaration order. */
	readonly names: readonly (keyof S & string)[];
	/** True when a name and value satisfy the contract and JSON bounds. */
	validate(name: string, value: unknown): boolean;
	/** Sends a validated message through a page or engine sender. */
	send<K extends keyof S & string>(
		sender:
			| { post(name: string, data?: unknown): void }
			| { postToSketch(name: string, data?: unknown): void },
		name: K,
		data: MessageValue<S[K]>,
	): void;
	/** Wraps a sketch's `ctx.page` messaging surface with this contract. */
	sketch(page: SketchMessagePage): MessageEndpoint<S>;
	/** Wraps a page's engine messaging surface with this contract. */
	engine(engine: EngineMessagePage): MessageEndpoint<S>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value) as unknown;
	return prototype === Object.prototype || prototype === null;
}

function checkSchema(
	schema: unknown,
	depth: number,
	seen: Set<object>,
): asserts schema is MessageSchema {
	if (depth > 32) throw new RangeError('a message schema is nested too deeply.');
	if (typeof schema === 'string') {
		if (
			schema === 'null' ||
			schema === 'boolean' ||
			schema === 'number' ||
			schema === 'string' ||
			schema === 'json'
		)
			return;
		throw new TypeError(`unknown message schema "${schema}".`);
	}
	if (schema === null || typeof schema !== 'object' || Array.isArray(schema))
		throw new TypeError('a message schema must be a schema name or a schema object.');
	if (seen.has(schema)) throw new TypeError('a message schema must not contain a cycle.');
	const record = schema as Record<string, unknown>;
	if (record.kind === 'array') {
		if (record.items !== undefined) {
			seen.add(schema);
			checkSchema(record.items, depth + 1, seen);
			seen.delete(schema);
		}
		return;
	}
	if (record.kind !== 'object')
		throw new TypeError('a message schema kind must be array or object.');
	const fields = record.fields;
	if (fields === null || typeof fields !== 'object' || Array.isArray(fields))
		throw new TypeError('an object message schema needs a fields map.');
	seen.add(schema);
	for (const value of Object.values(fields)) checkSchema(value, depth + 1, seen);
	seen.delete(schema);
}

function matchesSchema(schema: MessageSchema, value: unknown): boolean {
	if (schema === 'null') return value === null;
	if (schema === 'boolean') return typeof value === 'boolean';
	if (schema === 'number') return typeof value === 'number' && Number.isFinite(value);
	if (schema === 'string') return typeof value === 'string';
	if (schema === 'json') {
		try {
			serializeStrictJson(value);
			return true;
		} catch {
			return false;
		}
	}
	if (schema.kind === 'array') {
		if (!Array.isArray(value)) return false;
		const items = schema.items ?? 'json';
		return value.every((item) => matchesSchema(items, item));
	}
	if (!isPlainObject(value)) return false;
	const keys = Object.keys(value);
	const fields = Object.keys(schema.fields);
	if (keys.length !== fields.length) return false;
	for (const key of fields) {
		if (!Object.hasOwn(value, key)) return false;
		if (!matchesSchema(schema.fields[key] as MessageSchema, value[key])) return false;
	}
	return true;
}

function validJson(value: unknown): boolean {
	try {
		serializeStrictJson(value);
		return true;
	} catch {
		return false;
	}
}

/**
 * Declares a typed message contract. `send` validates the name, schema and JSON bounds before it
 * posts, and `on` delivers only messages of this contract with valid values.
 *
 * @category api/ui
 */
export function defineMessages<const S extends MessageSchemaMap>(schema: S): DefinedMessages<S> {
	const names = Object.keys(schema) as (keyof S & string)[];
	for (const name of names) {
		validateMessageName(name);
		if (!schema[name]) throw new TypeError(`message "${name}" has no schema.`);
		checkSchema(schema[name], 0, new Set());
	}
	const validate = (name: string, value: unknown): boolean => {
		try {
			validateMessageName(name);
		} catch {
			return false;
		}
		if (!Object.hasOwn(schema, name)) return false;
		if (!validJson(value)) return false;
		return matchesSchema(schema[name] as MessageSchema, value);
	};
	const send = <K extends keyof S & string>(
		sender:
			| { post(name: string, data?: unknown): void }
			| { postToSketch(name: string, data?: unknown): void },
		name: K,
		data: MessageValue<S[K]>,
	): void => {
		validateMessageName(name);
		if (!Object.hasOwn(schema, name))
			throw new RangeError(`"${String(name)}" is not part of this message contract.`);
		if (!validJson(data)) throw new TypeError(`message "${String(name)}" is not JSON-compatible.`);
		if (!matchesSchema(schema[name] as MessageSchema, data))
			throw new TypeError(`message "${String(name)}" does not match its schema.`);
		if ('post' in sender) sender.post(name, data);
		else sender.postToSketch(name, data);
	};
	const endpoint = (
		sender:
			| { post(name: string, data?: unknown): void }
			| { postToSketch(name: string, data?: unknown): void },
		onMessage: (handler: (name: string, data: unknown) => void) => () => void,
	): MessageEndpoint<S> => ({
		send: (name, data) => send(sender, name, data),
		on(
			nameOrHandler: string | ((event: MessageEvent<S>) => void),
			maybeHandler?: (data: never) => void,
		): () => void {
			if (typeof nameOrHandler === 'function') {
				const handler = nameOrHandler;
				return onMessage((name, data) => {
					if (!validate(name, data)) return;
					handler({ name, data } as MessageEvent<S>);
				});
			}
			const name = nameOrHandler;
			if (typeof maybeHandler !== 'function')
				throw new TypeError('a message handler must be a function.');
			if (!Object.hasOwn(schema, name))
				throw new RangeError(`"${name}" is not part of this message contract.`);
			const handler = maybeHandler as (data: unknown) => void;
			return onMessage((incoming, data) => {
				if (incoming !== name || !validate(incoming, data)) return;
				handler(data);
			});
		},
	});
	return {
		schema,
		names,
		validate,
		send,
		sketch(page: SketchMessagePage): MessageEndpoint<S> {
			return endpoint(page, (handler) => page.onMessage(handler));
		},
		engine(engine: EngineMessagePage): MessageEndpoint<S> {
			return endpoint(engine, (handler) => engine.onSketchMessage(handler));
		},
	};
}

/** Parses a JSON payload that came from a message channel with the strict parser. */
export function parseMessageJson(text: string): JsonValue {
	return parseStrictJson(text) as JsonValue;
}
