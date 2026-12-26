import type { NormalizedFix } from './types.ts';

export interface Motion {
	/** Smoothed ground speed in m/s. */
	speed: number;
	/** Metres travelled since the previous fix. */
	moved: number;
	/** False while there is no usable speed, for example just after the start. */
	known: boolean;
}

const WINDOW_MS = 8_000;
const MAX_GAP_S = 10;
const STILL_MPS = 0.35;
/** How quickly people and bicycles change speed, in m/s per second. */
const CHANGE = 0.3;

function metres(a: NormalizedFix, b: NormalizedFix): number {
	const rad = Math.PI / 180;
	const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
	return Math.hypot(x, (b.lat - a.lat) * rad) * 6378137;
}

/**
 * Speed and distance for walking, running and cycling.
 *
 * A GPS chip measures speed from the satellite signal itself, to a few tenths of a km/h in the open. The distance
 * between two positions is far less exact, because each position can be metres off. So the chip's speed comes first,
 * and positions only step in when it is missing or clearly wrong. Distance is that speed added up over time, which
 * also keeps a phone lying still from collecting metres.
 */
export class SpeedMeter {
	history: NormalizedFix[] = [];
	speed = 0;
	variance = 0;
	known = false;

	reset(): void {
		this.history = [];
		this.speed = 0;
		this.variance = 0;
		this.known = false;
	}

	/** Net speed over the last seconds. Only sure when the way is longer than the position error. */
	private byPosition(): { speed: number; error: number; sure: boolean } | null {
		const first = this.history[0];
		const last = this.history[this.history.length - 1];
		const seconds = (last.t - first.t) / 1000;
		if (seconds < 3) return null;
		const way = metres(first, last);
		const error = Math.max(4, first.accuracy ?? 15, last.accuracy ?? 15);
		return { speed: way / seconds, error: error / seconds, sure: way > Math.max(8, error) };
	}

	update(fix: NormalizedFix): Motion {
		const last = this.history[this.history.length - 1];
		const dt = last ? (fix.t - last.t) / 1000 : 0;
		if (last && dt < 0.15) return { speed: this.speed, moved: 0, known: this.known };
		if (dt > MAX_GAP_S) this.reset();
		this.history.push(fix);
		while (fix.t - this.history[0].t > WINDOW_MS) this.history.shift();

		const position = this.byPosition();
		let measured = fix.speed;
		let error = Math.max(0.15, fix.speedAccuracy ?? 0.4);
		if (measured !== null && position?.sure) {
			// Some phones report 0 while moving, or a wild value in a street with tall buildings.
			const stuck = measured < STILL_MPS && position.speed > 0.7;
			const wild = measured > position.speed * 3 + 1.5;
			if (stuck || wild) measured = null;
		}
		if (measured === null && position) {
			measured = position.sure ? position.speed : 0;
			error = Math.max(0.4, position.error / 2);
		}

		const before = this.speed;
		if (measured !== null) {
			if (!this.known) {
				this.speed = measured;
				this.variance = error * error;
				this.known = true;
			} else {
				this.variance += (CHANGE * dt) ** 2;
				const gain = this.variance / (this.variance + error * error);
				this.speed += gain * (measured - this.speed);
				this.variance *= 1 - gain;
			}
			const still = Math.max(STILL_MPS, Math.min(0.6, error));
			if (measured < still && this.speed < still) this.speed = 0;
		}
		const moved = dt > 0 && dt <= MAX_GAP_S ? ((before + this.speed) / 2) * dt : 0;
		return { speed: this.speed, moved, known: this.known };
	}
}
