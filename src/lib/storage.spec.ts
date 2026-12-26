import { describe, expect, it } from 'vitest';
import { createProgress } from './core.ts';
import { DEFAULT_SETTINGS, exportBackup, importBackup, normalizeSettings } from './storage.ts';

describe('settings normalization', () => {
	it('falls back to defaults for missing or invalid values', () => {
		expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
		expect(
			normalizeSettings({
				provider: 'bing',
				basemap: 'satellite',
				googleKey: 42,
				units: 'miles',
				sound: 'loud',
				haptics: null,
				wakeLock: 1,
				showGrid: 'yes',
				showFavorites: 0,
				theme: 'day',
				highContrast: 'no',
				reduceMotion: 1,
				autoTrack: 'on',
				onboarded: 1,
				lastProfile: 'guest'
			})
		).toEqual(DEFAULT_SETTINGS);
	});

	it('keeps valid settings and trims the Google key', () => {
		expect(
			normalizeSettings({
				provider: 'google',
				basemap: 'cyclosm',
				googleKey: '  abc123  ',
				units: 'imperial',
				sound: false,
				haptics: false,
				wakeLock: false,
				showGrid: false,
				showFavorites: false,
				theme: 'paper',
				highContrast: true,
				reduceMotion: true,
				autoTrack: false,
				onboarded: true,
				lastProfile: 'demo'
			})
		).toEqual({
			provider: 'google',
			basemap: 'cyclosm',
			mapStyle: 'liberty',
			googleKey: 'abc123',
			units: 'imperial',
			sound: false,
			haptics: false,
			wakeLock: false,
			showGrid: false,
			showFavorites: false,
			theme: 'paper',
			highContrast: true,
			reduceMotion: true,
			autoTrack: false,
			onboarded: true,
			lastProfile: 'demo'
		});
	});

	it('normalizes settings during backup export and import', () => {
		const backup = exportBackup(createProgress(), createProgress(), DEFAULT_SETTINGS);
		expect(backup.settings).toEqual(DEFAULT_SETTINGS);
		const imported = importBackup({
			app: 'MistWalk',
			profiles: { live: {}, demo: {} },
			settings: {
				provider: 'bing',
				basemap: 'weird',
				units: 'miles',
				sound: 'yes',
				lastProfile: 'guest'
			}
		});
		expect(imported.settings).toEqual(DEFAULT_SETTINGS);
	});
});
