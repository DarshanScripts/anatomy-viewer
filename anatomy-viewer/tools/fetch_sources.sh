#!/usr/bin/env bash
# Download the BodyParts3D meshes used by build_atlas.py into ./raw (about 60 MB).
# Both sources are BodyParts3D, (c) DBCLS, CC BY-SA 2.1 JP.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p raw/bp30 raw/bp43
R30=https://raw.githubusercontent.com/Kevin-Mattheus-Moerman/BodyParts3D/main/assets/BodyParts3D_data/stl
R43=https://media.githubusercontent.com/media/olivercase/body_parts_3d_api/fd527e6f4daf732fd814314d9257df5877b844bc/meshes
BP30="FMA7148 FMA7131 FMA7206 FMA7197 FMA7202 FMA7196 FMA13295 FMA7205 FMA7204 FMA3784 FMA10951 FMA50737
FMA14768 FMA14771 FMA14773 FMA14331 FMA10037 FMA10059 FMA10081 FMA13072 FMA13073 FMA8229 FMA8256 FMA8283
FMA8310 FMA8364 FMA8391 FMA8445 FMA8472 FMA8531 FMA8532 FMA8533 FMA8534
FMA7337 FMA7371 FMA7383 FMA7333 FMA7370 FMA7487 FMA7488 FMA8248 FMA8275 FMA8066 FMA8093 FMA8175 FMA8202"
for f in $BP30; do [ -s "raw/bp30/$f.stl" ] || curl -fsSL -o "raw/bp30/$f.stl" "$R30/$f.stl"; done
while IFS= read -r f; do
  [ -z "$f" ] && continue
  enc=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" "$f")
  [ -s "raw/bp43/$f" ] || curl -fsSL -o "raw/bp43/$f" "$R43/$enc"
done < bp43-files.txt
echo "done: $(ls raw/bp30 | wc -l) BP3D 3.0 STL, $(ls raw/bp43 | wc -l) BP3D 4.3 OBJ"
