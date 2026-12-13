#!/usr/bin/env bash
# Renders the calligraphy textures the office art uses (tools/office-art/textures/*.png) with headless Chrome,
# which shapes Arabic and places the tashkeel properly (ffmpeg's drawtext does not). Run on a machine with a GPU:
#   bash tools/office-art/make_textures.sh
# Fonts: Windows' "Arabic Typesetting" (Naskh). A throwaway Chrome profile, never the user's. (Headless Edge exits without writing on this PC.)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/textures"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp" 2>/dev/null || true' EXIT
mkdir -p "$out"
edge="/c/Program Files/Google/Chrome/Application/chrome.exe"

page() { # name width height background colour size text
  cat > "$tmp/$1.html" <<EOF
<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
html,body{margin:0;width:$2px;height:$3px;background:$4;overflow:hidden}
div{width:100%;height:100%;display:flex;align-items:center;justify-content:center;
font-family:'Arabic Typesetting','Sakkal Majalla',serif;font-size:$6px;color:$5;line-height:1;white-space:nowrap}
</style></head><body><div>$7</div></body></html>
EOF
  "$edge" --headless=new --disable-gpu --hide-scrollbars --no-first-run --no-default-browser-check \
    --user-data-dir="$(cygpath -w "$tmp/profile-$1")" \
    --window-size="$2,$3" --screenshot="$(cygpath -w "$out/$1.png")" "file:///$(cygpath -m "$tmp/$1.html")" >/dev/null 2>&1 || true
  [ -s "$out/$1.png" ] || { echo "make_textures: $1.png was not written" >&2; exit 1; }
}

page frieze 2048 220 '#1d2f5c' '#e0bd62' 150 'إِنَّ الصَّلَاةَ كَانَتْ عَلَى الْمُؤْمِنِينَ كِتَابًا مَوْقُوتًا'
page basmala 1400 480 '#efe6d2' '#2a2118' 210 'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ'
page iamalu 1400 480 '#efe6d2' '#2a2118' 190 'وَقُلِ اعْمَلُوا فَسَيَرَى اللَّهُ عَمَلَكُمْ'
ls -la "$out"
