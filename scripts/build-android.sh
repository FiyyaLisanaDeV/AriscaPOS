#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Ensure Node.js 24 (required by Vite 8) is first in PATH if installed via Herd/nvm
if [ -d "$HOME/Library/Application Support/Herd/config/nvm/versions/node/v24.20.0/bin" ]; then
  export PATH="$HOME/Library/Application Support/Herd/config/nvm/versions/node/v24.20.0/bin:$PATH"
fi

# Discover local JDK 17 (Temurin) if JAVA_HOME is unset
if [ -z "${JAVA_HOME:-}" ]; then
  JDK_HOME="$(ls -d "$HOME/.local/jdks"/jdk-17*/Contents/Home 2>/dev/null | head -n 1 || true)"
  if [ -n "$JDK_HOME" ]; then
    export JAVA_HOME="$JDK_HOME"
    export PATH="$JAVA_HOME/bin:$PATH"
  fi
fi

# Android SDK & NDK paths
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
if [ -z "${NDK_HOME:-}" ]; then
  LATEST_NDK="$(ls -d "$ANDROID_HOME/ndk"/* 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NDK" ]; then
    export NDK_HOME="$LATEST_NDK"
  fi
fi
export PATH="$ANDROID_HOME/platform-tools:$HOME/.local/bin:$PATH"

APP_VERSION="$(node -e "console.log(require('./src-tauri/tauri.conf.json').version)")"

echo "==> Arisca POS v${APP_VERSION} Android Build Environment"
echo "    Node     : $(node -v)"
echo "    JAVA_HOME: ${JAVA_HOME:-<unset>}"
echo "    ANDROID  : $ANDROID_HOME"
echo "    NDK_HOME : ${NDK_HOME:-<unset>}"

echo "==> Building Web Bundle (@kasmini/web)..."
pnpm build:web

if [ ! -d "$ROOT_DIR/src-tauri/gen/android" ]; then
  echo "==> Initializing Tauri Android Gradle project..."
  pnpm tauri android init --ci
fi

echo "==> Building Android Release APK (aarch64)..."
pnpm tauri android build --apk --target aarch64

APK_DIR="$ROOT_DIR/src-tauri/gen/android/app/build/outputs/apk/universal/release"
mkdir -p "$ROOT_DIR/dist-android"

UNSIGNED_APK="$(ls "$APK_DIR"/*unsigned.apk 2>/dev/null | head -n 1 || true)"
SIGNED_APK="$(ls "$APK_DIR"/*release.apk 2>/dev/null | grep -v unsigned | head -n 1 || true)"
OUT_APK="$ROOT_DIR/dist-android/Arisca-POS-v${APP_VERSION}-arm64.apk"

if [ -n "$SIGNED_APK" ] && [ -f "$SIGNED_APK" ]; then
  cp "$SIGNED_APK" "$OUT_APK"
  echo "==> Signed APK copied to: $OUT_APK"
elif [ -n "$UNSIGNED_APK" ] && [ -f "$UNSIGNED_APK" ]; then
  PROPS_FILE="$ROOT_DIR/src-tauri/gen/android/keystore.properties"
  if [ -f "$PROPS_FILE" ]; then
    # shellcheck disable=SC1090
    source "$PROPS_FILE"
  fi
  KEYSTORE="${ARISCA_KEYSTORE_FILE:-$ROOT_DIR/src-tauri/gen/android/${storeFile:-kasmini-release.jks}}"
  KEY_ALIAS="${ARISCA_KEY_ALIAS:-${keyAlias:-kasmini-pos}}"
  STORE_PASS="${ARISCA_KEYSTORE_PASS:-${storePassword:-}}"
  KEY_PASS="${ARISCA_KEY_PASS:-${keyPassword:-$STORE_PASS}}"

  if [ -z "$STORE_PASS" ]; then
    echo "ERROR: Set ARISCA_KEYSTORE_PASS or provide src-tauri/gen/android/keystore.properties" >&2
    exit 1
  fi
  if [ ! -f "$KEYSTORE" ]; then
    echo "ERROR: Keystore not found at $KEYSTORE" >&2
    exit 1
  fi

  BUILD_TOOLS="$(ls -d "$ANDROID_HOME/build-tools"/* 2>/dev/null | sort -V | tail -n 1)"
  ALIGNED_TMP="$(mktemp "${TMPDIR:-/tmp}/arisca-aligned.XXXXXX.apk")"
  trap 'rm -f "$ALIGNED_TMP"' EXIT
  "$BUILD_TOOLS/zipalign" -f -p 4 "$UNSIGNED_APK" "$ALIGNED_TMP"
  "$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" \
    --ks-pass "pass:${STORE_PASS}" --key-pass "pass:${KEY_PASS}" \
    --out "$OUT_APK" "$ALIGNED_TMP"
  echo "==> Signed release APK ready at: $OUT_APK"
else
  echo "ERROR: APK output not found in $APK_DIR" >&2
  exit 1
fi
