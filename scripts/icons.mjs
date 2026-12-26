// Draws the Android icons and splash pictures from static/icons/icon.svg. Usage: node scripts/icons.mjs (needs Chrome).
import { chromium } from 'playwright-core';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const svg = readFileSync('static/icons/icon.svg', 'utf8');
// The walker without the two background squares, for Android's own icon shapes.
const inner = svg.slice(svg.indexOf('<circle cx="266"'), svg.lastIndexOf('</svg>'));
const defs = svg.slice(svg.indexOf('<defs>'), svg.indexOf('</defs>') + 7);
const DARK = '#111111';
const draw = (w, h, { bg, k, round }) => {
	const s = Math.min(w, h) * k;
	return `<style>*{margin:0}svg{display:block}</style><svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${bg ? `<rect width="${w}" height="${h}" rx="${w * (round || 0)}" fill="${bg}"/>` : ''}<svg x="${(w - s) / 2}" y="${(h - s) / 2}" width="${s}" height="${s}" viewBox="0 0 512 512">${defs}${inner}</svg></svg>`;
};
const res = 'android/app/src/main/res/';
const jobs = [];
for (const [d, m] of [
	['mdpi', 1],
	['hdpi', 1.5],
	['xhdpi', 2],
	['xxhdpi', 3],
	['xxxhdpi', 4]
])
	jobs.push(
		[`${res}mipmap-${d}/ic_launcher.png`, 48 * m, 48 * m, { bg: DARK, k: 0.9, round: 0.22 }],
		[`${res}mipmap-${d}/ic_launcher_round.png`, 48 * m, 48 * m, { bg: DARK, k: 0.76, round: 0.5 }],
		[`${res}mipmap-${d}/ic_launcher_foreground.png`, 108 * m, 108 * m, { k: 0.56 }]
	);
// Width and height are at bytes 16 to 23 of a PNG file.
for (const d of readdirSync(res).filter((x) => x.startsWith('drawable')))
	for (const f of readdirSync(res + d).filter((x) => x === 'splash.png')) {
		const head = readFileSync(`${res}${d}/${f}`);
		jobs.push([
			`${res}${d}/${f}`,
			head.readUInt32BE(16),
			head.readUInt32BE(20),
			{ bg: '#070707', k: 0.34 }
		]);
	}
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const [path, width, height, options] of jobs) {
	await page.setViewportSize({ width, height });
	await page.setContent(draw(width, height, options));
	await page.screenshot({ path, omitBackground: true });
}
await browser.close();
writeFileSync(
	`${res}values/ic_launcher_background.xml`,
	`<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${DARK}</color>\n</resources>\n`
);
console.log(`${jobs.length} pictures drawn`);
