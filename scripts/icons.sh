#!/bin/bash
# Rebuilds every app icon from src-tauri/icons/icon.svg.
#
#   scripts/icons.sh
#
# Writes, next to the SVG:
#   Icon.icon/Assets/art.svg   the picture alone, for the layered icon
#   Assets.car                 the layered icon, compiled. macOS 26 and later use it
#                              and draw the tile themselves. Needs Xcode 26 or later;
#                              without it this step is skipped and the file is kept.
#   icon.icns, *.png           the classic icon for macOS 15 and earlier
#   icon.ico                   kept because the Tauri config lists it
#
# Icon.icon/icon.json holds the layered icon's settings (background colour,
# shadow). It opens in Icon Composer, which comes with Xcode.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ICONS="$ROOT/src-tauri/icons"
SVG="$ICONS/icon.svg"
[ -f "$SVG" ] || { echo "Missing $SVG" >&2; exit 1; }

# 1. The layered icon: the #art group alone, enlarged to fill the canvas the
#    tile used to frame.
mkdir -p "$ICONS/Icon.icon/Assets"
python3 - "$SVG" "$ICONS/Icon.icon/Assets/art.svg" <<'PY'
import sys
import xml.etree.ElementTree as ET

NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", NS)
root = ET.parse(sys.argv[1]).getroot()
art = next((g for g in root.iter(f"{{{NS}}}g") if g.get("id") == "art"), None)
if art is None:
    sys.exit('icon.svg has no <g id="art"> group')
out = ET.Element(f"{{{NS}}}svg", {"width": "1024", "height": "1024", "viewBox": "0 0 1024 1024"})
SCALE = 1.16   # the picture was drawn inside an 824-wide tile; the layered icon has no margin
wrap = ET.SubElement(out, f"{{{NS}}}g", {"transform": f"translate(512 512) scale({SCALE}) translate(-512 -512)"})
wrap.append(art)
ET.ElementTree(out).write(sys.argv[2], encoding="UTF-8", xml_declaration=True)
PY

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 2. Compile the layered icon.
ACTOOL_MAJOR="$(xcrun actool --version --output-format=human-readable-text 2>/dev/null | sed -n 's/^short-bundle-version: *\([0-9]*\).*/\1/p')"
if [ "${ACTOOL_MAJOR:-0}" -ge 26 ]; then
  cp -R "$ICONS/Icon.icon" "$TMP/Icon.icon"
  mkdir "$TMP/car"
  if ! LOG="$(xcrun actool "$TMP/Icon.icon" --compile "$TMP/car" --app-icon Icon --include-all-app-icons \
      --output-partial-info-plist "$TMP/car/partial.plist" --enable-on-demand-resources NO \
      --development-region en --target-device mac --platform macosx --minimum-deployment-target 26.0 \
      --output-format human-readable-text --warnings --errors 2>&1)" || [ ! -f "$TMP/car/Assets.car" ]; then
    echo "$LOG" >&2; echo "actool could not compile Icon.icon" >&2; exit 1
  fi
  cp "$TMP/car/Assets.car" "$ICONS/Assets.car"
else
  echo "Xcode 26 or later not found: keeping the existing Assets.car (the icon for macOS 26 and later)." >&2
fi

# 3. The classic icon: the whole SVG, drawn at every size.
mkdir "$TMP/classic"
if ! LOG="$(cd "$ROOT/src-tauri" && cargo tauri icon "$SVG" --output "$TMP/classic" 2>&1)"; then
  echo "$LOG" >&2; exit 1
fi
for f in 32x32.png 128x128.png 128x128@2x.png icon.png icon.icns icon.ico; do
  cp "$TMP/classic/$f" "$ICONS/$f"
done

echo "Icons rebuilt in $ICONS"
