"""Uses the app on a test phone like a new user: Android's permission questions, saving an area, sharing, phone settings."""
import re, subprocess, sys, threading, time
from pathlib import Path
from phone_page import page_nodes

ID = 'io.github.jimdev20.mistwalk'
SHOTS = Path('shots')
SHOTS.mkdir(exist_ok=True)
done = threading.Event()


def sh(*args, check=False):
    r = subprocess.run(['adb', *args], capture_output=True, text=True, errors='replace', timeout=90)
    if check and r.returncode:
        raise SystemExit(f'RESULT adb {" ".join(args)} failed: {r.stderr[-300:]}')
    return r.stdout


def shell(cmd):
    return sh('shell', cmd)


def say(text):
    print('RESULT', text, flush=True)


def shot(name):
    (SHOTS / f'{name}.png').write_bytes(subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True).stdout)


def nodes():
    # The app's own page when it is in front and answers; Android's tool for system windows and questions.
    if ID in top():
        found = page_nodes()
        if found:
            (SHOTS / 'last.xml').write_text('\n'.join(found), encoding='utf8')
            return found
    shell('rm -f /sdcard/ui.xml')
    shell('uiautomator dump /sdcard/ui.xml')
    xml = shell('cat /sdcard/ui.xml')
    (SHOTS / 'last.xml').write_text(xml, encoding='utf8')
    return re.findall(r'<node[^>]*>', xml)


def box(node):
    return list(map(int, re.search(r'bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"', node).groups()))


def find(pattern, visible=False):
    for n in nodes():
        if re.search(pattern, n, re.I):
            a, b, c, d = box(n)
            if not visible or (c - a > 20 and d - b > 20 and b > 60):
                return n
    return None


def wait(pattern, seconds=40, visible=False):
    end = time.time() + seconds
    while time.time() < end:
        n = find(pattern, visible)
        if n:
            return n
        time.sleep(1)
    raise SystemExit(f'RESULT "{pattern}" did not appear')


def tap(node):
    a, b, c, d = box(node)
    shell(f'input tap {(a + c) // 2} {(b + d) // 2}')
    time.sleep(1.5)


def scroll_to(pattern):
    """Swipes up inside an open window until the button is really on the screen."""
    for _ in range(24):
        n = find(pattern, visible=True)
        if n:
            # The list may still be sliding. Only trust a button that stays where it is.
            time.sleep(0.7)
            again = find(pattern, visible=True)
            if again and box(again) == box(n):
                return again
            continue
        shell('input swipe 160 470 160 270 500')
        time.sleep(1)
    raise SystemExit(f'RESULT "{pattern}" could not be scrolled to')


def top():
    m = re.search(r'(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:]\s*(.*)', shell('dumpsys activity activities'))
    return m.group(1) if m else ''


def wait_top(pattern, seconds=30):
    end = time.time() + seconds
    while time.time() < end:
        if re.search(pattern, top(), re.I):
            return
        time.sleep(1)
    raise SystemExit(f'RESULT expected the screen "{pattern}", got: {top()}')


def walker():
    t0 = time.time()
    while not done.is_set():
        lat = 14.5547 + (time.time() - t0) * 1.3 / 111320
        subprocess.run(['adb', 'emu', 'geo', 'fix', '121.0244', f'{lat:.7f}', '20'], stdout=subprocess.DEVNULL)
        time.sleep(1)


def share(button, label):
    tap(scroll_to(f'text="{button}"'))
    wait_top('chooser|resolver')
    time.sleep(2)
    shot('share-' + label)
    shell('input keyevent 4')
    wait_top(re.escape(ID))
    if find('could not be shared|Copy this challenge link'):
        raise SystemExit(f'RESULT sharing the {label} showed an error')
    say(f'share window opens and closes: {label}')


def play_services_ended_it():
    """A WebView loads fonts from Google Play Services. When that updates itself, Android ends every app using it."""
    return re.search(r'Killing \d+:' + re.escape(ID) + r'.*depends on provider com.google.android.gms', sh('logcat', '-d'))


def main():
    sdk = int(shell('getprop ro.build.version.sdk'))
    sh('logcat', '-c')
    shell(f'am start -W -n {ID}/.MainActivity')

    # 1. The person first says no, reads the help, then says yes.
    tap(wait('text="Enable live GPS"', 60))
    n = wait('permission_deny_button')
    shot('ask-location')
    say('Android asks for the location')
    tap(n)
    wait('Location needed')
    shot('refused')
    say('after No, the app explains what to do')
    tap(scroll_to('text="Retry GPS"'))
    tap(wait('permission_allow_(foreground_only_)?button'))
    if sdk >= 33:
        n = wait('permission_allow_button')
        shot('ask-notification')
        say('Android asks for notifications')
        tap(n)
    wait('[1-9][0-9,]* tiles revealed', 60)
    if 'isForeground=true' not in shell(f'dumpsys activity services {ID}'):
        raise SystemExit('RESULT the tracking service is not on')
    say('after Yes, the walk starts and clears mist')
    time.sleep(8)
    shot('map-online')

    # 2. Save this area, with the real map server.
    tap(wait('text="Settings"', visible=False))
    tap(scroll_to('text="Save this area"'))
    n = wait('android:id/button1|text="OK"')
    shot('name-area')
    if not find('text="Area 1"'):
        raise SystemExit('RESULT the suggested name is missing')
    t0 = time.time()
    tap(n)
    wait('Delete Area 1', 200)
    say(f'area saved in {time.time() - t0:.0f} s')
    shot('area-saved')

    # 3. The phone settings page, then back.
    tap(scroll_to('text="Open phone settings"'))
    wait_top('com.android.settings')
    shot('phone-settings')
    shell('input keyevent 4')
    wait_top(re.escape(ID))
    say('phone settings open, Back returns')

    # 4. Files through Android's share window.
    share('Export backup', 'backup')
    tap(scroll_to('text="Restore backup"'))
    wait_top('documentsui|chooser|resolver')
    shell('input keyevent 4')
    wait_top(re.escape(ID))
    say('Restore backup opens the file picker')
    share('Export GPX', 'gpx')
    shell('input keyevent 4')
    time.sleep(1)
    tap(wait('text="Open journey record"'))
    share('Share card', 'card')
    share('Challenge a friend', 'challenge')
    shell('input keyevent 4')

    # 5. Android ends the app in the middle of a walk: the service must come back alone and go on counting.
    def tiles():
        m = re.search(r'MistWalk: ([0-9,]+) tiles', wait('MistWalk: [0-9,]+ tiles'))
        return int(m.group(1).replace(',', ''))
    before = tiles()
    shell('input keyevent 3')
    time.sleep(3)
    old = shell(f'pidof {ID}').strip()
    shell(f'su 0 kill -9 {old}')
    end = time.time() + 60
    while time.time() < end:
        pid = shell(f'pidof {ID}').strip()
        if pid and pid != old and 'isForeground=true' in shell(f'dumpsys activity services {ID}'):
            break
        time.sleep(1)
    else:
        raise SystemExit('RESULT the walk did not come back after Android ended the app')
    time.sleep(35)
    shell(f'am start -W -n {ID}/.MainActivity')
    time.sleep(8)
    after = tiles()
    say(f'ended by Android in a walk: {before} tiles before, {after} after')
    if after - before < 3:
        raise SystemExit('RESULT the walk did not go on')

    # 6. The saved map after a restart without internet. The picture is checked by eye.
    shell('cmd connectivity airplane-mode enable')
    shell('svc wifi disable; svc data disable')
    time.sleep(4)
    if 'Active default network: none' not in shell('dumpsys connectivity'):
        raise SystemExit('RESULT still online')
    shell(f'am force-stop {ID}')
    shell(f'am start -W -n {ID}/.MainActivity')
    wait('tiles revealed', 60)
    time.sleep(12)
    shot('map-offline')
    say('restarted without internet, see map-offline.png')
    log = sh('logcat', '-d')
    if re.search(r'(AndroidRuntime: Process: |ANR in )' + re.escape(ID), log):
        raise SystemExit('RESULT the app crashed')
    say('no crashes')


try:
    sh('install', 'mistwalk.apk', check=True)
    shell('settings put secure location_mode 3')
    threading.Thread(target=walker, daemon=True).start()
    try:
        main()
    except SystemExit:
        if not play_services_ended_it():
            raise
        # New test phones update Play Services in their first minutes. Begin again, once.
        say('Play Services updated itself and Android ended the app; starting over')
        shell(f'pm clear {ID}')
        shell('input keyevent 3')
        main()
except BaseException as e:
    print(e if isinstance(e, SystemExit) else f'RESULT {type(e).__name__}: {e}', flush=True)
    shot('failure')
    log = sh('logcat', '-d')
    (SHOTS / 'failure.log').write_text(log, encoding='utf8')
    print('\n'.join([l for l in log.splitlines() if re.search(r'FATAL EXCEPTION|Capacitor/Console.*(E |rror)', l)][-20:]))
    sys.exit(1)
finally:
    done.set()
