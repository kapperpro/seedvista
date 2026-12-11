#!/bin/sh
# Builds seedbridge.jar. Only needed after changing the code in src; needs a JDK.
cd "$(dirname "$0")" || exit 1
bin="${JAVA_HOME:-/c/Program Files/Java/jdk-25.0.5.0.3}/bin"
rm -rf out
"$bin/javac" -source 17 -target 17 -nowarn -d out src/seedbridge/*.java || exit 1
printf 'Premain-Class: seedbridge.Bridge\nCan-Redefine-Classes: true\n' > out/manifest
"$bin/jar" cfm seedbridge.jar out/manifest -C out seedbridge
rm -rf out
