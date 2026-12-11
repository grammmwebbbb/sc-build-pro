#!/usr/bin/env bash
set -Eeuo pipefail

# Idempotent Flutter/JDK/Android SDK bootstrap for Ubuntu/Debian CI or VPS hosts.
FLUTTER_HOME="${FLUTTER_HOME:-$HOME/flutter}"
ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}"
ANDROID_CMDLINE_TOOLS_REV="${ANDROID_CMDLINE_TOOLS_REV:-13114758}"
ANDROID_PLATFORM_PACKAGE="${ANDROID_PLATFORM_PACKAGE:-platforms;android-35}"
ANDROID_BUILD_TOOLS_PACKAGE="${ANDROID_BUILD_TOOLS_PACKAGE:-build-tools;35.0.0}"
ANDROID_NDK_VERSION="${ANDROID_NDK_VERSION:-}"
FLUTTER_CHANNEL="${FLUTTER_CHANNEL:-stable}"
JAVA_PACKAGE="${JAVA_PACKAGE:-openjdk-17-jdk}"

log(){ printf '\n[%s] %s\n' "$(date -Is)" "$*"; }
fail(){ printf 'ERROR: %s\n' "$*" >&2; exit 1; }
command_exists(){ command -v "$1" >/dev/null 2>&1; }

if ! command_exists git || ! command_exists curl || ! command_exists unzip || ! command_exists gcc || ! command_exists make || ! command_exists python3; then
  if command_exists apt-get && [ "$(id -u)" -eq 0 ]; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y git curl unzip xz-utils zip ca-certificates build-essential python3
  else
    fail 'git, curl, unzip, gcc, make and python3 are required. Install them using the host package manager.'
  fi
fi

if ! command_exists java; then
  if command_exists apt-get && [ "$(id -u)" -eq 0 ]; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y "$JAVA_PACKAGE"
  else
    fail 'JDK is missing. Install JDK 17 or set JAVA_HOME before running this script.'
  fi
fi

if [ -x "$FLUTTER_HOME/bin/flutter" ]; then
  log "Flutter already exists at $FLUTTER_HOME; refreshing stable channel metadata."
  git -C "$FLUTTER_HOME" fetch --depth 1 origin "$FLUTTER_CHANNEL"
  git -C "$FLUTTER_HOME" checkout "$FLUTTER_CHANNEL"
  git -C "$FLUTTER_HOME" pull --ff-only origin "$FLUTTER_CHANNEL"
elif command_exists flutter; then
  FLUTTER_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v flutter)")")")"
  log "Using system Flutter at $FLUTTER_HOME."
else
  log "Installing Flutter channel $FLUTTER_CHANNEL into $FLUTTER_HOME."
  git clone --depth 1 --branch "$FLUTTER_CHANNEL" https://github.com/flutter/flutter.git "$FLUTTER_HOME"
fi

export FLUTTER_HOME ANDROID_SDK_ROOT
export ANDROID_HOME="$ANDROID_SDK_ROOT"
export PATH="$FLUTTER_HOME/bin:$ANDROID_SDK_ROOT/platform-tools:$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$PATH"
mkdir -p "$ANDROID_SDK_ROOT/cmdline-tools" "$ANDROID_SDK_ROOT/platform-tools"

SDKMANAGER="$ANDROID_SDK_ROOT/cmdline-tools/latest/bin/sdkmanager"
if [ ! -x "$SDKMANAGER" ] && command_exists sdkmanager; then
  SDKMANAGER="$(command -v sdkmanager)"
fi

if [ ! -x "$SDKMANAGER" ]; then
  TOOLS_DIR="$ANDROID_SDK_ROOT/cmdline-tools/latest"
  TEMP_ZIP="$(mktemp)"
  TEMP_DIR="$(mktemp -d)"
  URL="https://dl.google.com/android/repository/commandlinetools-linux-${ANDROID_CMDLINE_TOOLS_REV}_latest.zip"
  log 'Installing Android command-line tools.'
  curl --fail --location --retry 3 --retry-delay 2 "$URL" --output "$TEMP_ZIP"
  unzip -q "$TEMP_ZIP" -d "$TEMP_DIR"
  if [ -e "$TOOLS_DIR" ]; then
    fail "Android command-line tools directory already exists but sdkmanager is missing. Existing files were preserved; inspect or back up $TOOLS_DIR before retrying."
  fi
  mkdir -p "$TOOLS_DIR"
  cp -a "$TEMP_DIR/cmdline-tools/." "$TOOLS_DIR/"
  rm -rf "$TEMP_DIR" "$TEMP_ZIP"
  SDKMANAGER="$TOOLS_DIR/bin/sdkmanager"
fi

if [ -x "$SDKMANAGER" ]; then
  INSTALLED="$($SDKMANAGER --list_installed 2>/dev/null || true)"
  PACKAGES=('platform-tools' "$ANDROID_PLATFORM_PACKAGE" "$ANDROID_BUILD_TOOLS_PACKAGE")
  if [ -n "$ANDROID_NDK_VERSION" ]; then PACKAGES+=("ndk;$ANDROID_NDK_VERSION"); fi
  for PACKAGE in "${PACKAGES[@]}"; do
    if ! grep -Fq "$PACKAGE" <<<"$INSTALLED"; then
      log "Installing Android SDK package: $PACKAGE"
      "$SDKMANAGER" "$PACKAGE"
    else
      log "Android SDK package already present: $PACKAGE"
    fi
  done
  log 'Review and accept the Android SDK license terms interactively.'
  "$SDKMANAGER" --licenses
else
  log 'Android sdkmanager was not found. Set ANDROID_SDK_ROOT to a directory containing cmdline-tools/latest/bin/sdkmanager.'
fi

"$FLUTTER_HOME/bin/flutter" config --android-sdk "$ANDROID_SDK_ROOT" >/dev/null
"$FLUTTER_HOME/bin/flutter" precache --android
"$FLUTTER_HOME/bin/flutter" doctor --android-licenses
"$FLUTTER_HOME/bin/flutter" doctor -v || log 'Flutter doctor reported warnings; review the diagnostic output above.'

BASHRC="$HOME/.bashrc"
FLUTTER_EXPORT="export FLUTTER_HOME=\"$FLUTTER_HOME\""
SDK_EXPORT="export ANDROID_SDK_ROOT=\"$ANDROID_SDK_ROOT\""
ANDROID_HOME_EXPORT="export ANDROID_HOME=\"$ANDROID_SDK_ROOT\""
PATH_EXPORT='export PATH="$FLUTTER_HOME/bin:$ANDROID_SDK_ROOT/platform-tools:$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$PATH"'
touch "$BASHRC"
grep -Fqx "$FLUTTER_EXPORT" "$BASHRC" || printf '%s\n' "$FLUTTER_EXPORT" >> "$BASHRC"
grep -Fqx "$SDK_EXPORT" "$BASHRC" || printf '%s\n' "$SDK_EXPORT" >> "$BASHRC"
grep -Fqx "$ANDROID_HOME_EXPORT" "$BASHRC" || printf '%s\n' "$ANDROID_HOME_EXPORT" >> "$BASHRC"
grep -Fqx "$PATH_EXPORT" "$BASHRC" || printf '%s\n' "$PATH_EXPORT" >> "$BASHRC"

log 'Toolchain setup completed. Android licenses must be accepted and flutter doctor reviewed before building.'
"$FLUTTER_HOME/bin/flutter" --version | head -n 2
java -version 2>&1 | head -n 2
