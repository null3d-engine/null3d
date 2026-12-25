// The address of the area light tables. It keeps the literal form that bundlers read, so the builds
// ship the file beside the engine's code.

/** The area light lookup tables. */
export const areaLightTablesUrl = new URL(
	'../../../vendor/ltc/area-light-tables.bin',
	import.meta.url,
);
