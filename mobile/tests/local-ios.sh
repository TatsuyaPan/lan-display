#!/bin/sh
set -eu
cd "$(dirname "$0")"
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
python3 - "$build" <<'PY'
import sys, zipfile
from pathlib import Path
for name, files in {
    "ok": ["__MACOSX/._index.html", "展厅/2.html", "展厅/index.html", "展厅/图片/1.png"],
    "empty": ["only.js"],
    "traversal": ["index.html", "../escape"],
    "absolute": ["index.html", "/outside"],
}.items():
    with zipfile.ZipFile(Path(sys.argv[1]) / (name+".zip"), "w", compression=zipfile.ZIP_DEFLATED) as z:
        for path in files:
            z.writestr(path, "example")
PY
swiftc -emit-library -emit-module -module-name ZIPFoundation -emit-module-path "$build/ZIPFoundation.swiftmodule" ../ios/Vendor/ZIPFoundation/Sources/ZIPFoundation/*.swift -o "$build/libZIPFoundation.dylib"
swiftc -I "$build" -L "$build" -lZIPFoundation ../ios/DisplayControl/LocalShow.swift LocalShowTest.swift -o "$build/import"
CFFIXED_USER_HOME="$build" "$build/import" "$build/ok.zip" "$build/empty.zip" "$build/traversal.zip" "$build/absolute.zip"
