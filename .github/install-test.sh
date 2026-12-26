#!/usr/bin/env bash
# Opens the app with no network, takes a fake walk with the screen on and then off, and updates the app.
set -euo pipefail
ID=io.github.jimdev20.mistwalk
mkdir -p shots
WALKER=
report() {
  local code=$?
  if [ -n "$WALKER" ]; then kill "$WALKER" 2>/dev/null || true; fi
  if [ "$code" -ne 0 ]; then
    adb exec-out screencap -p > shots/failure.png || true
    adb logcat -d > shots/failure.log || true
    adb shell dumpsys activity services "$ID" > shots/services.txt || true
    adb shell dumpsys location > shots/location.txt || true
    echo "RESULT failed; app process: $(adb shell pidof "$ID" || echo none)"
    grep -iE "FATAL EXCEPTION|ANR in|has died|MistWalk|Capacitor/Console.*(E |rror)" shots/failure.log | tail -25 || true
  fi
}
trap report EXIT
# look NAME PATTERN: waits until the screen shows the text.
look() {
  for n in $(seq 30); do
    # Stuck: leave the app and come back, which rebuilds what the dump tool sees. The walk goes on meanwhile.
    if [ $((n % 8)) = 0 ]; then adb shell input keyevent 3; sleep 2; adb shell am start -W -n "$ID/.MainActivity" >/dev/null; sleep 3; fi
    # Android's dump tool itself sometimes crashes on a web page; its compressed form then still works.
    adb shell rm -f /sdcard/ui.xml
    adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
    adb shell ls /sdcard/ui.xml >/dev/null 2>&1 || adb shell uiautomator dump --compressed /sdcard/ui.xml >/dev/null 2>&1 || true
    adb pull /sdcard/ui.xml "shots/$1.xml" >/dev/null 2>&1 || true
    if grep -qiE "$2" "shots/$1.xml" 2>/dev/null; then adb exec-out screencap -p > "shots/$1.png"; return 0; fi
    sleep 2
  done
  echo "RESULT $1: \"$2\" did not appear"; return 1
}
tap() {
  read -r X Y < <(python3 - "$1" "$2" <<'PY'
import re,sys
n=next(x for x in re.findall(r'<node[^>]*>',open(f'shots/{sys.argv[1]}.xml',encoding='utf8').read()) if re.search(sys.argv[2],x))
a,b,c,d=map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',n).groups()); print((a+c)//2,(b+d)//2)
PY
)
  adb shell input tap "$X" "$Y"
}
# Tiles cleared so far, read from the window title ("MistWalk: 13 tiles revealed"). Every Android version reports it.
tiles() { grep -oE 'MistWalk: [0-9,]+ tiles revealed' "shots/$1.xml" | head -1 | tr -cd '0-9'; }
walk() {
  exec python3 - <<'PY' # exec: so that stopping the walk really stops it
import subprocess,time
t0=time.time()
while time.time()-t0<900:
    metres=(time.time()-t0)*1.3
    subprocess.run(['adb','emu','geo','fix','121.0244',f'{14.5547+metres/111320:.7f}','20'],stdout=subprocess.DEVNULL)
    time.sleep(1)
PY
}
adb install mistwalk.apk
adb shell pm grant "$ID" android.permission.ACCESS_FINE_LOCATION
adb shell pm grant "$ID" android.permission.ACCESS_COARSE_LOCATION
adb shell pm grant "$ID" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb shell settings put secure location_mode 3 || true
adb shell cmd connectivity airplane-mode enable || true
adb shell svc wifi disable; adb shell svc data disable
# A failed ping proves nothing on an emulator, so ask Android itself.
for n in $(seq 15); do
  if adb shell dumpsys connectivity | grep -q 'Active default network: none'; then echo "RESULT no network, confirmed by Android"; break; fi
  [ "$n" = 15 ] && { echo "RESULT still online"; exit 1; }
  sleep 2
done
adb shell dumpsys package com.google.android.webview | grep -m1 versionName || true
adb logcat -c
adb shell am start -W -n "$ID/.MainActivity"
# The WebView of the Android 12 test phone often reports only the window title. Then the button's known place is used,
# and the tile count below proves that the app really started.
look open-offline 'Enable live GPS|MistWalk: walk to uncover'; sleep 8; look open-offline 'Enable live GPS|MistWalk: walk to uncover'; echo "RESULT opens with no network"
walk & WALKER=$!
if grep -q 'Enable live GPS' shots/open-offline.xml; then tap open-offline 'Enable live GPS'
else echo "RESULT button not reported, tapping its known place"; adb shell input tap 160 391; fi
look walking '[0-9] tiles revealed'; sleep 15; look walking '[0-9] tiles revealed'
A=$(tiles walking); echo "RESULT walking with the screen on: $A tiles"
adb shell dumpsys activity services "$ID" | grep -q 'isForeground=true'; echo "RESULT the tracking service is on"
adb shell input keyevent 223; sleep 2
adb shell dumpsys power | grep -E 'mWakefulness=' | head -1
sleep 75
adb shell dumpsys power | grep -qE 'mWakefulness=(Asleep|Dozing)' || { echo "RESULT the screen did not stay off"; exit 1; }
adb shell input keyevent 224; sleep 1; adb shell wm dismiss-keyguard || adb shell input keyevent 82; sleep 5
look screen-back-on '[0-9] tiles revealed'
B=$(tiles screen-back-on); echo "RESULT after 75 s with the screen off: $B tiles"
# 75 s is about 97 m, or 8 tiles. Ask for at least 5 new ones.
python3 -c "import sys; sys.exit(0 if float('$B')-float('$A')>=5 else 1)" || { echo "RESULT the walk was not kept"; exit 1; }
# Close the app's window the way a phone does; the service goes on alone.
TASK=$(adb shell am stack list 2>/dev/null | grep "$ID" | grep -oE 'taskId=[0-9]+' | head -1 | cut -d= -f2 || true)
if [ -n "$TASK" ] && adb shell am stack remove "$TASK" >/dev/null 2>&1; then
  sleep 25
  adb shell dumpsys activity services "$ID" | grep -q 'isForeground=true'
  adb shell am start -W -n "$ID/.MainActivity" >/dev/null
  look after-swipe '[0-9] tiles revealed'; sleep 6; look after-swipe '[0-9] tiles revealed'
  C=$(tiles after-swipe); echo "RESULT after the app was swiped away: $C tiles"
  python3 -c "import sys; sys.exit(0 if float('$C')-float('$B')>=2 else 1)" || { echo "RESULT the swiped-away part was not kept"; exit 1; }
else echo "RESULT swipe test not available here"; fi
adb logcat -d > shots/run.log
if grep -E "AndroidRuntime: Process: $ID|ANR in $ID" shots/run.log; then echo "RESULT the app crashed"; exit 1; fi
adb install -r next.apk
adb shell dumpsys package "$ID" | grep versionCode=999999
adb shell am start -W -n "$ID/.MainActivity" >/dev/null
look after-update '[0-9] tiles revealed'
D=$(tiles after-update); echo "RESULT after the update: $D tiles"
python3 -c "import sys; sys.exit(0 if float('$D')>=float('$B') else 1)" || { echo "RESULT the update lost tiles"; exit 1; }
