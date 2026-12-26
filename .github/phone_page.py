"""Reads what the app's page shows, straight from its WebView. Android's own dump tool often gets stuck on web pages.

Test phones allow this for every app; normal phones do not. The result looks like uiautomator's: <node text bounds>.
Usage: python3 phone_page.py FILE   (exit code 1 when the page cannot be read, for example behind a system window)
"""
import html, json, os, subprocess, sys, urllib.request
import websocket

ID = 'io.github.jimdev20.mistwalk'
PORT = int(os.environ.get('PAGE_PORT', 9333))
STATUS_BAR = 24  # the WebView starts below it on the 320 x 640 test phones, where one CSS pixel is one screen pixel
READ = r'''(function () {
  var out = [[document.title, 0, 0, innerWidth, innerHeight]];
  document.querySelectorAll('body *').forEach(function (e) {
    var label = e.getAttribute('aria-label');
    var button = e.tagName === 'BUTTON';
    if (!label && !button && e.children.length) return;
    var text = (label || e.innerText || '').replace(/\s+/g, ' ').trim();
    if (!text || getComputedStyle(e).visibility === 'hidden') return;
    var r = e.getBoundingClientRect(), l = r.left, t = r.top, w = r.right, b = r.bottom;
    if (!r.width || !r.height) return;
    for (var p = e.parentElement; p; p = p.parentElement) {
      if (getComputedStyle(p).overflowY === 'visible') continue;
      var c = p.getBoundingClientRect();
      l = Math.max(l, c.left); t = Math.max(t, c.top); w = Math.min(w, c.right); b = Math.min(b, c.bottom);
    }
    l = Math.max(0, l); t = Math.max(0, t); w = Math.min(innerWidth, w); b = Math.min(innerHeight, b);
    if (w <= l || b <= t) l = t = w = b = 0;
    out.push([text, l, t, w, b]);
  });
  return JSON.stringify(out);
})()'''


def forward():
    pid = subprocess.run(['adb', 'shell', 'pidof', ID], capture_output=True, text=True).stdout.split()
    if not pid:
        return False
    target = f'localabstract:webview_devtools_remote_{pid[0]}'
    return subprocess.run(['adb', 'forward', f'tcp:{PORT}', target], capture_output=True).returncode == 0


def page_nodes(link=forward):
    """A list of node strings, or None when the page cannot answer."""
    try:
        if not link():
            return None
        pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json', timeout=5))
        url = next(p['webSocketDebuggerUrl'] for p in pages if p['type'] == 'page')
        ws = websocket.create_connection(url, timeout=5, suppress_origin=True)
        try:
            ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': READ}}))
            answer = {}
            while answer.get('id') != 1:
                answer = json.loads(ws.recv())
        finally:
            ws.close()
        rows = json.loads(answer['result']['result']['value'])
    except Exception:
        return None
    nodes = []
    for text, a, b, c, d in rows:
        top = STATUS_BAR if d > b else 0
        nodes.append(f'<node text="{html.escape(text)}" bounds="[{a:.0f},{b + top:.0f}][{c:.0f},{d + top:.0f}]">')
    return nodes


if __name__ == '__main__':
    found = page_nodes()
    if not found:
        sys.exit(1)
    open(sys.argv[1], 'w', encoding='utf8').write('\n'.join(found))
