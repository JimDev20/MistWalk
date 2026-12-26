/* MistWalk map for the Android app: MapLibre drawing OpenFreeMap data. No key, and it works offline. */

import { addProtocol, setWorkerUrl, Map as MapLibre, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { mapFile } from './map-cache.ts';
import type { Basemap, CellBounds, LatLng, MapStyle } from './types.ts';

setWorkerUrl(workerUrl);
addProtocol('ofm', async (request, abort) => {
	const data = await mapFile(request.url.replace(/^ofm:\/\//, ''), abort.signal);
	return { data: request.type === 'json' ? JSON.parse(new TextDecoder().decode(data)) : data };
});

const STYLES = {
	liberty: () => import('./map-styles/liberty.json'),
	bright: () => import('./map-styles/bright.json'),
	dark: () => import('./map-styles/dark.json')
};
const LABELS: Record<MapStyle, string> = { liberty: 'Colour', bright: 'Bright', dark: 'Dark' };

async function loadStyle(name: MapStyle): Promise<StyleSpecification> {
	return (await (STYLES[name] || STYLES.liberty)()).default as unknown as StyleSpecification;
}

/** The rest of the app counts zoom in 256 px tiles; MapLibre uses 512 px, one level apart. */
const ZOOM_SHIFT = 1;

interface FreeMapOptions {
	container: HTMLElement;
	fogHost: HTMLElement;
	center: LatLng;
	zoom?: number;
	mapStyle: MapStyle;
	onViewChange?: () => void;
	onReady?: () => void;
	onTileError?: () => void;
	onClick?: (lat: number, lng: number) => void;
	onUserDrag?: () => void;
}

export class FreeMap {
	basemap: Basemap = 'osm';
	canvas: HTMLCanvasElement;
	map: MapLibre;
	container: HTMLElement;
	mapStyle: MapStyle;
	destroyed = false;
	pending = false;
	errors = 0;
	onViewChange?: () => void;

	static async create(options: FreeMapOptions): Promise<FreeMap> {
		return new FreeMap(options, await loadStyle(options.mapStyle));
	}

	constructor(options: FreeMapOptions, style: StyleSpecification) {
		this.container = options.container;
		this.mapStyle = options.mapStyle;
		this.onViewChange = options.onViewChange;
		this.map = new MapLibre({
			container: options.container,
			style,
			center: [options.center.lng, options.center.lat],
			zoom: (options.zoom ?? 17) - ZOOM_SHIFT,
			minZoom: 1,
			maxZoom: 20 - ZOOM_SHIFT,
			maxPitch: 0,
			dragRotate: false,
			pitchWithRotate: false,
			touchPitch: false,
			attributionControl: false,
			fadeDuration: 0
		});
		this.map.touchZoomRotate.disableRotation();
		this.map.keyboard.disableRotation();

		this.canvas = document.createElement('canvas');
		this.canvas.className = 'fog-canvas fog-canvas--osm';
		this.canvas.setAttribute('aria-hidden', 'true');
		options.fogHost.appendChild(this.canvas);

		this.map.on('move', () => this.scheduleChange());
		this.map.on('resize', () => this.scheduleChange());
		this.map.on('click', (event) => options.onClick?.(event.lngLat.lat, event.lngLat.wrap().lng));
		this.map.on('dragstart', () => options.onUserDrag?.());
		this.map.on('error', () => {
			this.errors += 1;
			if (this.errors === 6 && navigator.onLine) options.onTileError?.();
		});
		requestAnimationFrame(() => {
			if (this.destroyed) return;
			this.resize();
			options.onReady?.();
		});
	}

	scheduleChange(): void {
		if (this.destroyed || this.pending) return;
		this.pending = true;
		requestAnimationFrame(() => {
			this.pending = false;
			if (!this.destroyed) this.onViewChange?.();
		});
	}

	get providerLabel(): string {
		return `OpenFreeMap · ${LABELS[this.mapStyle]}`;
	}

	get zoom(): number {
		return this.map.getZoom() + ZOOM_SHIFT;
	}

	get center(): LatLng {
		const c = this.map.getCenter().wrap();
		return { lat: c.lat, lng: c.lng };
	}

	get bounds(): CellBounds {
		const b = this.map.getBounds();
		return { north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest() };
	}

	project(lat: number, lng: number): { x: number; y: number } | null {
		const p = this.map.project([lng, lat]);
		return Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
	}

	unproject(x: number, y: number): LatLng {
		const p = this.map.unproject([x, y]);
		return { lat: p.lat, lng: p.lng };
	}

	setView(lat: number, lng: number, zoom = this.zoom, animate = false): void {
		const view = { center: [lng, lat] as [number, number], zoom: zoom - ZOOM_SHIFT };
		if (animate) this.map.easeTo(view);
		else this.map.jumpTo(view);
	}

	panTo(lat: number, lng: number, animate = true): void {
		this.setView(lat, lng, this.zoom, animate);
	}

	zoomBy(delta: number): void {
		this.map.easeTo({ zoom: this.map.getZoom() + delta, duration: 220 });
	}

	fitBounds(bounds: CellBounds, padding = 48): void {
		this.map.fitBounds(
			[
				[bounds.west, bounds.south],
				[bounds.east, bounds.north]
			],
			{ padding, maxZoom: 18 - ZOOM_SHIFT }
		);
	}

	async setMapStyle(name: MapStyle): Promise<void> {
		this.mapStyle = name;
		const style = await loadStyle(name);
		if (!this.destroyed && this.mapStyle === name) this.map.setStyle(style, { diff: false });
	}

	resize(): void {
		this.map.resize();
		this.scheduleChange();
	}

	destroy(): void {
		this.destroyed = true;
		this.canvas.remove();
		this.map.remove();
		this.container.innerHTML = '';
	}
}
