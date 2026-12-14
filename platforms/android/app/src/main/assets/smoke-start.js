function check(condition, message) {
	if (!condition) throw new Error(message);
}

const functions = Object.keys(glue);
check(functions.length === 322, `glue has ${functions.length} functions, expected 322`);
for (const name of functions)
	check(typeof glue[name] === 'function', `glue.${name} is not a function`);
check(memory !== null && typeof memory === 'object', 'the memory global is missing');
check(memory.buffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer');

const hooks = globalThis.__null3dHost;
check(hooks !== null && typeof hooks === 'object', 'the host hooks are missing');
for (const name of [
	'setJobWorkersYielded',
	'stopJobWorkersThroughControlBlock',
	'wakeJobWorkers',
]) {
	check(typeof hooks[name] === 'function', `__null3dHost.${name} is not a function`);
}

const version = glue.engineVersion();
check(typeof version === 'string' && version.length > 0, `engineVersion returned ${version}`);
check(glue.isThreadedBuild() === true, 'isThreadedBuild is not true');
check(glue.setMemoryMaximum(0) === undefined, 'setMemoryMaximum did not return undefined');

const code = glue.initEngine(
	1,
	0,
	64,
	4096,
	0,
	true,
	8 | 65536,
	4096,
	10,
	true,
	1,
	false,
	true,
	false,
	0,
	1,
	false,
	false,
	false,
	false,
	16,
);
check(code === 0, `initEngine returned ${code}, last error ${glue.lastErrorCode()}`);
check(memory.buffer instanceof ArrayBuffer, 'memory.buffer is not an ArrayBuffer after initEngine');
check(memory.buffer.byteLength > 0, 'memory.buffer is empty after initEngine');
const capacity = glue.sceneCapacity();
check(capacity > 0, `sceneCapacity is ${capacity}`);
check(
	hooks.setJobWorkersYielded(true) === true,
	'the yield hook failed while an engine was active',
);
check(hooks.setJobWorkersYielded(false) === true, 'the yield release hook failed');

globalThis.__smokeCapacity = capacity;
globalThis.__smokeMemoryBytes = memory.buffer.byteLength;
