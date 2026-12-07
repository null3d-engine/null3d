// The checks of a light map's payloads: the report that a load asks for, and the warnings W1440,
// W1441 and W1442, from the light-map figures that the engine and the asset tool share. The asset
// loader loads this module only for a load that measures its payloads: one that asks for a report,
// one in a development build, or one whose direction check refuses a fault. So a release page that
// loads a light map without them downloads none of the figures.

import {
	DIRECTION_TOLERANCE,
	DIRECTION_UNIT,
	type DirectionStats,
	directionStats,
	type LightMapFinding,
	lightMapFindings,
	lightMapReport,
	radianceZeros,
} from '../../baked-light/stats.js';
import type { EngineWarning, WarningCode } from '../errors/warnings';
import {
	type BakedLightMapData,
	type BakedLightMapFile,
	type LightMapChecks,
	type LightMapReport,
	lightMapShape,
	mapWarning,
} from './baked-light';

/**
 * Measures a light map's payloads, and gives the report that the load asked for and the warnings
 * that the payloads raise. `radiance` and `direction` are the downloaded files, and `map` is what
 * `readLightMapPayloads` made of them. W1440 counts the zero radiance texels that lit texels
 * enclose after the padding: holes that the padding could not fill, while zero texels joined to the
 * page's edge are gutter. W1441 counts the zero-length direction texels at the direction level,
 * after the padding and the resample, which can blend opposing directions to zero, whose radiance
 * in the file is lit; an all-zero direction file raises it too. W1442 counts the texels of the
 * direction file that are not unit vectors, before the resample shortens blended ones. With
 * `directionCheck: 'error'`, a W1441 or W1442 fault throws an `Error` that names it.
 *
 * @internal
 */
export function checkLightMapPayloads(
	file: BakedLightMapFile,
	radiance: ArrayBuffer,
	direction: ArrayBuffer | undefined,
	map: BakedLightMapData,
	address: string,
	checks: LightMapChecks,
): { report: LightMapReport | undefined; warnings: EngineWarning[] } {
	const warnings: EngineWarning[] = [];
	const hasDirection = file.directionFile !== undefined && direction !== undefined;
	const raise = checks.report || checks.dev;
	const directionChecks =
		hasDirection && checks.directionCheck !== 'off' && (raise || checks.directionCheck === 'error');
	if (!raise && !directionChecks) return { report: undefined, warnings };
	const { width, height, encoding, scale } = file;
	const fileRadiance = { bytes: new Uint8Array(radiance), width, height, encoding, scale };
	const fileDirection = hasDirection
		? { bytes: new Int8Array(direction), width: file.directionWidth, height: file.directionHeight }
		: undefined;
	const loadedRadiance = { bytes: map.radiance, width, height, encoding, scale };
	const loadedDirection = map.direction && {
		bytes: map.direction,
		width: map.directionWidth,
		height: map.directionHeight,
	};
	// A load that neither padded nor resampled keeps the files' own bytes, so their figures serve.
	const unchanged =
		map.radiance.buffer === radiance &&
		(map.direction === undefined ||
			(map.direction.buffer === direction &&
				map.directionWidth === file.directionWidth &&
				map.directionHeight === file.directionHeight));
	const report = checks.report
		? lightMapReport(
				lightMapShape(file, checks.padding, true),
				{ radiance: fileRadiance, direction: fileDirection },
				unchanged ? undefined : { radiance: loadedRadiance, direction: loadedDirection },
			)
		: undefined;
	// Without a report, each check measures only what its warning needs: W1440 counts no near-black
	// texels.
	const loaded = report
		? report.loaded.radiance
		: raise
			? radianceZeros(loadedRadiance)
			: undefined;
	const directions =
		directionChecks && fileDirection && loadedDirection
			? {
					fileDirection: report?.file.direction ?? directionStats(fileDirection),
					loadedDirection:
						report?.loaded.direction ?? directionStats(loadedDirection, fileRadiance),
				}
			: undefined;
	const findings = lightMapFindings({ ...(loaded && { loadedRadiance: loaded }), ...directions });
	const faults: { code: WarningCode; detail: string }[] = [];
	for (const finding of findings) {
		const detail = findingDetail(finding, directions);
		if (finding.code === 'W1440') warnings.push(mapWarning(finding.code, address, detail));
		else faults.push({ code: finding.code, detail });
	}
	const first = faults[0];
	if (checks.directionCheck === 'error' && first)
		throw new Error(`directionCheck 'error' refused it for ${first.code}: ${first.detail}`);
	if (raise)
		for (const fault of faults) warnings.push(mapWarning(fault.code, address, fault.detail));
	return { report, warnings };
}

/** The message's detail of a light map's finding, from the direction's figures for W1441 and W1442. */
function findingDetail(
	finding: LightMapFinding,
	directions: { fileDirection: DirectionStats; loadedDirection: DirectionStats } | undefined,
): string {
	const counted = count(finding.texels, finding.of);
	if (finding.code === 'W1440')
		return `${counted} radiance texels are exactly zero in holes that lit texels enclose after the load's padding, so a surface whose light map coordinates land on them draws no baked light. A hole that no mesh samples, such as gutter that charts close off, does no harm: run \`bunx @null3d/cli assets lightmap-report\` with a \`--mesh\` for each of the scene's models to find the holes that a mesh samples, and re-bake the charts that hold them. Zero texels joined to the page's edge are gutter, which raises nothing`;
	if (finding.code === 'W1441') {
		if (finding.all)
			return "its direction file holds only zero-length texels, so every surface lights as if the light fell straight onto it, and loses the normal map's relief. Re-bake the direction, or leave directionFile out of the metadata for a map without one";
		const level = directions?.loadedDirection;
		return `${counted} texels of its ${level?.width} x ${level?.height} direction level have zero length after the load's padding and resample, where the file's radiance is lit. A surface on those texels lights as if the light fell straight onto it, and loses the normal map's relief. Check that the bake wrote the direction for every lit texel, and write the direction file at half the radiance's sides so the load does not resample it`;
	}
	const inFile = directions?.fileDirection;
	return `${counted} texels of its direction file are not unit vectors: their lengths run from ${steps(inFile?.lengthMin ?? 0)} to ${steps(inFile?.lengthMax ?? 0)} steps, and a unit vector is ${DIRECTION_UNIT} within ${DIRECTION_TOLERANCE}. Write each direction as its unit vector times ${DIRECTION_UNIT}`;
}

/** `part` of `whole`, as a message gives it. */
function count(part: number, whole: number): string {
	return `${part.toLocaleString('en-US')} of ${whole.toLocaleString('en-US')}`;
}

/** A length in a direction payload's steps, to one decimal. */
function steps(length: number): string {
	return length.toFixed(1);
}
