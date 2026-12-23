// Times the GPU API calls of the thread that runs it: shader compiles and links, pipeline builds,
// uploads and first draws. It wraps the browser's own prototypes before any other script runs, so it
// sees every call where the engine draws on the page's thread, as it does in Safari without
// cross-origin isolation. Where a worker draws, only the page's marks and downloads are seen.
(() => {
	const probe = {
		marks: [],
		programs: [],
		pipelines: [],
		modules: [],
		uploads: { calls: 0, ms: 0, bytes: 0, firstMs: 0, lastMs: 0 },
		blocking: {},
		slow: [],
		errors: [],
	};
	window.__firstVisit = probe;
	addEventListener('error', (event) => probe.errors.push(String(event.message ?? event.type)));
	addEventListener('unhandledrejection', (event) => probe.errors.push(String(event.reason)));
	const now = () => performance.now();
	probe.mark = (name, detail) => probe.marks.push({ name, at: now(), ...(detail && { detail }) });
	performance.setResourceTimingBufferSize?.(2000);

	/** Adds a call's time to its total, and keeps the ones that held the thread for 20 ms or more. */
	const spent = (name, from) => {
		const ms = now() - from;
		probe.blocking[name] ??= { calls: 0, ms: 0 };
		const total = probe.blocking[name];
		total.calls++;
		total.ms += ms;
		if (ms >= 20) probe.slow.push({ name, at: from, ms });
		return ms;
	};
	const wrap = (proto, name, make) => {
		const own = proto?.[name];
		if (own) proto[name] = make(own);
	};

	const gl = window.WebGL2RenderingContext?.prototype;
	if (gl) {
		const sources = new WeakMap();
		const parts = new WeakMap();
		const known = new WeakMap();
		let used;
		wrap(
			gl,
			'shaderSource',
			(own) =>
				function (shader, text) {
					sources.set(shader, text.length);
					const from = now();
					own.call(this, shader, text);
					spent('shaderSource', from);
				},
		);
		wrap(
			gl,
			'attachShader',
			(own) =>
				function (program, shader) {
					const list = parts.get(program) ?? [];
					list.push(sources.get(shader) ?? 0);
					parts.set(program, list);
					own.call(this, program, shader);
				},
		);
		wrap(
			gl,
			'linkProgram',
			(own) =>
				function (program) {
					const record = {
						from: now(),
						chars: parts.get(program) ?? [],
						done: null,
						used: null,
						draw: null,
					};
					known.set(program, record);
					probe.programs.push(record);
					own.call(this, program);
					spent('linkProgram', record.from);
				},
		);
		wrap(
			gl,
			'getProgramParameter',
			(own) =>
				function (program, name) {
					const from = now();
					const value = own.call(this, program, name);
					spent(name === 0x91b1 ? 'completionStatus' : 'linkStatus', from);
					const record = known.get(program);
					if (record && record.done === null && (name !== 0x91b1 || value === true))
						record.done = now();
					return value;
				},
		);
		wrap(
			gl,
			'useProgram',
			(own) =>
				function (program) {
					used = program ? known.get(program) : undefined;
					if (used && used.used === null) used.used = now();
					own.call(this, program);
				},
		);
		for (const name of [
			'compileShader',
			'getUniformLocation',
			'getUniformBlockIndex',
			'clientWaitSync',
			'getSyncParameter',
			'readPixels',
			'getBufferSubData',
			'finish',
			'flush',
			'getError',
			'checkFramebufferStatus',
			'getParameter',
		])
			wrap(
				gl,
				name,
				(own) =>
					function (...args) {
						const from = now();
						const value = own.apply(this, args);
						spent(name, from);
						return value;
					},
			);
		for (const name of [
			'drawElements',
			'drawArrays',
			'drawElementsInstanced',
			'drawArraysInstanced',
		])
			wrap(
				gl,
				name,
				(own) =>
					function (...args) {
						const from = now();
						own.apply(this, args);
						spent('draw', from);
						if (used && used.draw === null) used.draw = now();
					},
			);
		// The engine draws most objects through the multi-draw extension, whose calls are on the
		// extension's own object.
		const wrapped = new WeakSet();
		wrap(
			gl,
			'getExtension',
			(own) =>
				function (name) {
					const extension = own.call(this, name);
					if (!extension || !/multi_draw/i.test(name) || wrapped.has(extension)) return extension;
					wrapped.add(extension);
					for (const key in extension) {
						const draw = extension[key];
						if (typeof draw !== 'function') continue;
						extension[key] = (...args) => {
							const from = now();
							draw.apply(extension, args);
							spent('draw', from);
							if (used && used.draw === null) used.draw = now();
						};
					}
					return extension;
				},
		);
		for (const name of [
			'texImage2D',
			'texSubImage2D',
			'texImage3D',
			'texSubImage3D',
			'bufferData',
			'bufferSubData',
			'generateMipmap',
		])
			wrap(
				gl,
				name,
				(own) =>
					function (...args) {
						const from = now();
						own.apply(this, args);
						const uploads = probe.uploads;
						uploads.calls++;
						uploads.ms += now() - from;
						const data = args.find((arg) => ArrayBuffer.isView(arg));
						uploads.bytes += data?.byteLength ?? 0;
						uploads.firstMs ||= from;
						uploads.lastMs = now();
					},
			);
	}

	const device = window.GPUDevice?.prototype;
	if (device) {
		const chars = new WeakMap();
		// `?serial` builds one pipeline at a time, so each record holds the time of its own build. A
		// browser that builds them one after another settles all their promises together otherwise.
		const serial = new URLSearchParams(location.search).has('serial');
		let last = Promise.resolve();
		wrap(
			device,
			'createShaderModule',
			(own) =>
				function (descriptor) {
					const from = now();
					const made = own.call(this, descriptor);
					probe.modules.push({ from, ms: now() - from, chars: descriptor.code.length });
					chars.set(made, descriptor.code.length);
					return made;
				},
		);
		for (const [name, kind] of [
			['createRenderPipelineAsync', 'render'],
			['createComputePipelineAsync', 'compute'],
		])
			wrap(
				device,
				name,
				(own) =>
					function (descriptor) {
						const record = { kind, from: now(), done: null, label: descriptor.label ?? '' };
						record.chars = [descriptor.vertex, descriptor.fragment, descriptor.compute].map(
							(stage) => (stage ? chars.get(stage.module) : 0),
						);
						probe.pipelines.push(record);
						const build = () => {
							record.began = now();
							return own.call(this, descriptor);
						};
						const made = serial ? last.then(build) : build();
						if (serial) last = made.catch(() => undefined);
						made.then(
							() => (record.done = now()),
							() => (record.done = -1),
						);
						return made;
					},
			);
		for (const [name, kind] of [
			['createRenderPipeline', 'render'],
			['createComputePipeline', 'compute'],
		])
			wrap(
				device,
				name,
				(own) =>
					function (descriptor) {
						const record = {
							kind,
							from: now(),
							done: null,
							sync: true,
							label: descriptor.label ?? '',
						};
						probe.pipelines.push(record);
						const made = own.call(this, descriptor);
						record.done = now();
						return made;
					},
			);
	}
})();

// `?seed=<name>` stores the pipeline lists of `seed-<name>.json` before the engine starts, so a
// first visit runs as if its site had shipped the list. The file holds pairs of a key and a value.
const seed = new URLSearchParams(location.search).get('seed');
if (seed) {
	const request = new XMLHttpRequest();
	request.open('GET', `./seed-${seed}.json`, false);
	request.send();
	for (const [key, value] of JSON.parse(request.responseText)) localStorage.setItem(key, value);
}
