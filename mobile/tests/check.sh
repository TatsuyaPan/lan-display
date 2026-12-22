#!/bin/sh
set -eu
cd "$(dirname "$0")"
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
swiftc ../ios/DisplayControl/Address.swift ../ios/DisplayControl/ReleaseCheck.swift main.swift -o "$build/addresses"
"$build/addresses"
"$JAVA_HOME/bin/javac" -d "$build" ../android/app/src/main/java/io/github/tatsuyapan/landisplay/Address.java AddressTest.java
"$JAVA_HOME/bin/java" -ea -cp "$build" io.github.tatsuyapan.landisplay.AddressTest
"$JAVA_HOME/bin/javac" -d "$build" ../android/app/src/main/java/io/github/tatsuyapan/landisplay/RemoteServer.java RemoteTest.java
"$JAVA_HOME/bin/java" -ea -cp "$build" io.github.tatsuyapan.landisplay.RemoteTest
"$JAVA_HOME/bin/javac" -d "$build" ../android/app/src/main/java/io/github/tatsuyapan/landisplay/LocalShow.java LocalShowTest.java
"$JAVA_HOME/bin/java" -ea -cp "$build" io.github.tatsuyapan.landisplay.LocalShowTest "$build/imports" "$@"
"$JAVA_HOME/bin/javac" -d "$build" ../android/app/src/main/java/io/github/tatsuyapan/landisplay/AppVersion.java AppVersionTest.java
"$JAVA_HOME/bin/java" -ea -cp "$build" io.github.tatsuyapan.landisplay.AppVersionTest
