// Stands in for the library functions that the oldest engine under test does not have, so its speed
// can be measured on the same work. An engine that has a function keeps its own. These are not fit
// for an app: the weak reference is strong, and the atomic calls are plain reads and writes.
(() => {
	const define = (owner, name, value) => {
		if (owner[name] === undefined)
			Object.defineProperty(owner, name, { value, writable: true, configurable: true });
	};

	/** Writes a value and returns the one before it, as the atomic calls do. */
	const replace = (view, index, value) => {
		const before = view[index];
		view[index] = value;
		return before;
	};
	define(globalThis, 'Atomics', {
		load: (view, index) => view[index],
		store: (view, index, value) => {
			view[index] = value;
			return value;
		},
		add: (view, index, value) => replace(view, index, view[index] + value),
		sub: (view, index, value) => replace(view, index, view[index] - value),
		exchange: replace,
		notify: () => 0,
	});
	define(
		globalThis,
		'WeakRef',
		class {
			constructor(target) {
				this.target = target;
			}
			deref() {
				return this.target;
			}
		},
	);
	define(
		globalThis,
		'FinalizationRegistry',
		class {
			register() {}
			unregister() {}
		},
	);
	// biome-ignore lint/suspicious/noPrototypeBuiltins: this defines the function that the engine lacks.
	define(Object, 'hasOwn', (object, key) => Object.prototype.hasOwnProperty.call(object, key));
	const at = {
		at(index) {
			return this[index < 0 ? this.length + index : index];
		},
	}.at;
	define(Array.prototype, 'at', at);
	define(String.prototype, 'at', at);

	const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
	define(typedArray, 'at', at);
	// The oldest engine returns nothing when it sorts an empty typed array.
	if (new Float64Array(0).sort() === undefined) {
		const { sort } = typedArray;
		typedArray.sort = function (...args) {
			sort.apply(this, args);
			return this;
		};
	}
})();
