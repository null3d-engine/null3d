// A small parser for the runner's command lines. An option that takes a value may appear once,
// a flag takes none, and anything else is a positional argument. A name such as --custom-id
// becomes `customId` in the result.

const keyOf = (name) =>
	name.replace(/^--/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

/**
 * Parses arguments into options and positional arguments. `values` names the options that take
 * a value, `flags` names the options that take none, and `rawValues` names options whose value
 * may itself start with `--`, such as an Android intent string.
 */
export function parseOptions(argv, { values = [], flags = [], rawValues = [] } = {}) {
	const options = {};
	const rest = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (flags.includes(arg)) {
			options[keyOf(arg)] = true;
			continue;
		}
		if (values.includes(arg) || rawValues.includes(arg)) {
			const value = argv[++i];
			if (value === undefined) throw new Error(`${arg} needs a value`);
			if (!rawValues.includes(arg) && value.startsWith('--'))
				throw new Error(`${arg} needs a value`);
			options[keyOf(arg)] = value;
			continue;
		}
		if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
		rest.push(arg);
	}
	return { options, rest };
}

/** A positive whole number from an option, or the fallback when the option is absent. */
export function positiveNumber(value, fallback, what) {
	if (value === undefined) return fallback;
	const number = Number(value);
	if (!(Number.isSafeInteger(number) && number > 0))
		throw new Error(`${what} needs a whole number above zero, not ${value}`);
	return number;
}

/** A comma-separated list from an option, without empty entries. */
export function listOption(value) {
	return (value ?? '')
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean);
}
