// Finishes the Android app build: removes website-only files and helps old Android WebViews.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
for (const name of ['admin.html', 'sw.js', 'robots.txt', 'manifest.webmanifest'])
	rmSync(`build-apk/${name}`, { force: true });

const file = 'build-apk/index.html';
let html = readFileSync(file, 'utf8');
const swap = (from, to) => {
	if (html.split(from).length !== 2) throw new Error(`index.html changed: ${from}`);
	html = html.replace(from, () => to);
};
swap('<head>', `<head>\n<script>\n${readFileSync('scripts/old-webview.js', 'utf8')}</script>`);
// Old WebViews hide everything inside "display: contents" from screen readers.
swap('<div style="display: contents">', '<div>');
swap('<link rel="manifest" href="/manifest.webmanifest" />', '');
writeFileSync(file, html);
