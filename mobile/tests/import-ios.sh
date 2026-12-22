#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
device=${IOS_SIMULATOR:-booted}
folder="$(xcrun simctl get_app_container "$device" com.apple.DocumentsApp groups | awk -F'\t' '/FileProvider.LocalStorage/ {print $2}')/File Provider Storage"
test -d "$folder"
fixture="$folder/LocalShowFixture.zip"
python3 - "$fixture" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "x", compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr("展厅/index.html", '<meta charset="utf-8"><p id="result"></p><a rel="next" href="第二页.html">下一页</a><script src="资源.js"></script>')
    z.writestr("展厅/第二页.html", '<meta charset="utf-8"><h1>第二页内容</h1>')
    z.writestr("展厅/资源.js", 'document.querySelector("#result").textContent="资源加载成功";')
PY
trap 'rm -f "$fixture"' EXIT
if [ "$device" = booted ]; then
    device=$(xcrun simctl list devices booted -j | python3 -c 'import json,sys;print(next(d["udid"] for devices in json.load(sys.stdin)["devices"].values() for d in devices))')
fi
xcodebuild -project mobile/ios/DisplayControl.xcodeproj -scheme DisplayControl \
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath tmp/ios-build \
  -parallel-testing-enabled NO -only-testing:ConnectionTests/ConnectionTests/testLocalImport \
  LAN_TEST_DISPLAY=local-files test
