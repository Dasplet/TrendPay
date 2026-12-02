#!/usr/bin/env bash
# Genera la APK de TrendPay SIN Gradle, solo con las herramientas del SDK de Android (aapt2, javac, d8, zipalign, apksigner).
# Uso:  bash apps/android/build-apk.sh        → deja la APK firmada en apps/android/dist/TrendPay.apk
# Requiere: JDK 17+ y Android SDK con build-tools 34 y platforms/android-34. La firma sale de keystore.properties (no va a git).
set -euo pipefail
cd "$(dirname "$0")"

SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}}"
BT="$SDK/build-tools/34.0.0"
JAR="$SDK/platforms/android-34/android.jar"
PAQUETE="co.trendpay.app"
VERSION_CODE=$(grep -oE "versionCode [0-9]+" app/build.gradle | grep -oE "[0-9]+")
VERSION_NAME=$(grep -oE "versionName '[^']+'" app/build.gradle | grep -oE "[0-9][0-9.]*")
OBJ="build/manual"

rm -rf "$OBJ" dist && mkdir -p "$OBJ/gen" "$OBJ/clases" dist

# El manifiesto de Gradle usa "namespace"; aapt2 necesita el paquete dentro del archivo
sed "s|<manifest |<manifest package=\"$PAQUETE\" |" app/src/main/AndroidManifest.xml > "$OBJ/AndroidManifest.xml"

"$BT/aapt2.exe" compile --dir app/src/main/res -o "$OBJ/recursos.zip"
"$BT/aapt2.exe" link -o "$OBJ/sin-dex.apk" -I "$JAR" --manifest "$OBJ/AndroidManifest.xml" \
  --min-sdk-version 24 --target-sdk-version 34 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  --java "$OBJ/gen" -R "$OBJ/recursos.zip" --auto-add-overlay

javac -nowarn -encoding UTF-8 -g:none -source 8 -target 8 -classpath "$JAR" -d "$OBJ/clases" $(find app/src/main/java "$OBJ/gen" -name '*.java') 2>&1 | grep -v "^warning\|^Note" || true
java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 24 --lib "$JAR" --output "$OBJ" $(find "$OBJ/clases" -name '*.class')

# Se agrega el código (classes.dex) al paquete
python - "$OBJ/sin-dex.apk" "$OBJ/classes.dex" "$OBJ/sin-alinear.apk" <<'PY'
import sys, zipfile
origen, dex, destino = sys.argv[1:4]
with zipfile.ZipFile(origen) as z, zipfile.ZipFile(destino, "w", zipfile.ZIP_DEFLATED) as out:
    for item in z.infolist():
        out.writestr(item, z.read(item.filename))
    out.write(dex, "classes.dex")
PY

"$BT/zipalign.exe" -f -p 4 "$OBJ/sin-alinear.apk" "$OBJ/alineada.apk"

if [ -f keystore.properties ]; then
  prop() { grep "^$1=" keystore.properties | cut -d= -f2-; }
  java -jar "$BT/lib/apksigner.jar" sign --ks "$(prop storeFile)" --ks-key-alias "$(prop keyAlias)" \
    --ks-pass "pass:$(prop storePassword)" --key-pass "pass:$(prop keyPassword)" --out dist/TrendPay.apk "$OBJ/alineada.apk"
else
  echo "Falta keystore.properties: se firma con la llave de depuración (solo para pruebas)"
  java -jar "$BT/lib/apksigner.jar" sign --ks "$HOME/.android/debug.keystore" --ks-pass pass:android --key-pass pass:android --out dist/TrendPay.apk "$OBJ/alineada.apk"
fi

java -jar "$BT/lib/apksigner.jar" verify --print-certs dist/TrendPay.apk | head -3
ls -la dist/TrendPay.apk
