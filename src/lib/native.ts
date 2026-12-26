/* Everything the Android app needs that a website does not have. `isApk` is fixed at build time. */

import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export const isApk: boolean = typeof __APK__ !== 'undefined' && __APK__;
export const WEBSITE = 'https://mist-walk.vercel.app/';

export interface TrackerStatus {
	running: boolean;
	pending: number;
	allowed: boolean;
	locationOn: boolean;
}

interface WalkTracker {
	status(): Promise<TrackerStatus>;
	start(options: { ask: boolean }): Promise<void>;
	stop(): Promise<void>;
	read(options: { after: number; limit: number }): Promise<{ rows: string[]; seq: number }>;
	saved(options: { seq: number }): Promise<void>;
	keepAwake(options: { on: boolean }): Promise<void>;
	openSettings(options: { page: 'app' | 'location' }): Promise<void>;
	addListener(event: 'point', listener: () => void): Promise<PluginListenerHandle>;
	addListener(
		event: 'provider',
		listener: (data: { on: boolean }) => void
	): Promise<PluginListenerHandle>;
	addListener(
		event: 'stopped',
		listener: (data: { reason: string }) => void
	): Promise<PluginListenerHandle>;
}

/** The Android GPS service. In a desktop browser the tests supply a stand-in. */
export const tracker = registerPlugin<WalkTracker>('WalkTracker', {
	web: () => (globalThis as { walkTrackerTest?: WalkTracker }).walkTrackerTest
});

/** Turns one stored line "time,lat,lng,accuracy,speed,bearing,speedAccuracy" into a browser-style GPS fix. */
export function parsePoint(row: string): GeolocationPosition | null {
	const [t, latitude, longitude, accuracy, speed, heading, speedAccuracy] = row.split(',').map(Number);
	if (![t, latitude, longitude].every(Number.isFinite)) return null;
	return {
		timestamp: t,
		coords: {
			latitude,
			longitude,
			accuracy: Number.isFinite(accuracy) ? accuracy : 999,
			speed: speed >= 0 ? speed : null,
			speedAccuracy: speedAccuracy > 0 ? speedAccuracy : null,
			heading: heading >= 0 ? heading : null,
			altitude: null,
			altitudeAccuracy: null
		}
	} as unknown as GeolocationPosition;
}

export function trackerErrorText(code: unknown): { message: string; page: 'app' | 'location' } {
	if (code === 'off')
		return {
			message: 'Location is turned off on this phone. Turn it on, then try again.',
			page: 'location'
		};
	if (code === 'approximate')
		return {
			message:
				'MistWalk needs your precise location to clear 12-metre tiles. Turn on "Use precise location".',
			page: 'app'
		};
	if (code === 'denied')
		return { message: 'MistWalk is not allowed to use your location yet.', page: 'app' };
	return { message: 'GPS could not start. Close MistWalk, open it again and retry.', page: 'app' };
}

function toBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

/** Opens Android's share window for a file. Returns false when the person closed it. */
export async function shareFile(name: string, blob: Blob): Promise<boolean> {
	const [{ Filesystem, Directory }, { Share }] = await Promise.all([
		import('@capacitor/filesystem'),
		import('@capacitor/share')
	]);
	const { uri } = await Filesystem.writeFile({
		path: name,
		data: await toBase64(blob),
		directory: Directory.Cache
	});
	try {
		await Share.share({ title: name, files: [uri] });
		return true;
	} catch (err) {
		if (/cancel/i.test(String(err))) return false;
		throw err;
	}
}

export async function shareLink(text: string, url: string): Promise<boolean> {
	const { Share } = await import('@capacitor/share');
	try {
		await Share.share({ text, url });
		return true;
	} catch (err) {
		if (/cancel/i.test(String(err))) return false;
		throw err;
	}
}

/** `onBack` returns true when it closed something; otherwise the app moves to the background. */
export async function handleBackButton(onBack: () => boolean): Promise<void> {
	const { App } = await import('@capacitor/app');
	await App.addListener('backButton', () => {
		if (!onBack()) void App.minimizeApp();
	});
}
