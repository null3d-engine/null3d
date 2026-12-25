// Lets a page set the quality settings of a sketch: at the start and during play.
import type { SketchContext } from '@null3d/engine';

/** Quality settings, after the whole preset that `preset` names. */
type QualityChange = Parameters<SketchContext['quality']['set']>[0] & {
	preset?: Parameters<SketchContext['quality']['setPreset']>[0];
};

/**
 * Starts a sketch with the quality settings that the `quality` switch of its address `url` holds as
 * JSON. The page's 'quality' message sets others during play, and the sketch posts 'settled' once
 * their pipelines are built. A `preset` among them sets the whole preset first.
 */
export function followQuality(
	{ page, quality, scene }: Pick<SketchContext, 'page' | 'quality' | 'scene'>,
	url: string,
): void {
	const take = (settings: QualityChange) => {
		const { preset, ...rest } = settings;
		if (preset) quality.setPreset(preset);
		quality.set(rest);
	};
	const start = new URL(url).searchParams.get('quality');
	if (start) take(JSON.parse(start));
	page.onMessage((message, settings) => {
		if (message !== 'quality') return;
		take(settings as QualityChange);
		void scene.warmUp().then(() => page.post('settled', null));
	});
}
