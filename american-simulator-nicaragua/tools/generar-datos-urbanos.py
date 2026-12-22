#!/usr/bin/env python3
"""Genera los paquetes urbanos del juego desde el ZIP del mapa completo.

Uso:
  python3 tools/generar-datos-urbanos.py /ruta/mapa-nicaragua-completo.zip

El ZIP debe traer public/urban/*.pbf (teselas z14) y public/plantas/*.bin
(huellas Microsoft). Salida: public/assets/urban/pack-*.b64.txt,
public/assets/plantas/*.bin.b64.txt y src/urban-index.json.
"""
import base64
import collections
import json
import shutil
import struct
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
if len(sys.argv) != 2:
    raise SystemExit(__doc__)
zip_path = Path(sys.argv[1]).expanduser()

urban_out = root / "public/assets/urban"
plantas_out = root / "public/assets/plantas"
for folder in (urban_out, plantas_out):
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)

packs = collections.defaultdict(list)
plant_keys = []
with zipfile.ZipFile(zip_path) as archive:
    for name in archive.namelist():
        if name.startswith("public/urban/") and name.endswith(".pbf"):
            i, j = map(int, Path(name).stem.split("-"))
            packs[(i // 4, j // 4)].append((i, j, archive.read(name)))
        elif name.startswith("public/plantas/") and name.endswith(".bin"):
            out = plantas_out / (Path(name).name + ".b64.txt")
            out.write_text(base64.b64encode(archive.read(name)).decode())
            plant_keys.append(Path(name).stem)

pack_keys = []
for (px, py), items in sorted(packs.items()):
    buf = bytearray(b"ASU1")
    buf += struct.pack("<H", len(items))
    for i, j, data in sorted(items):
        buf += struct.pack("<HHI", i, j, len(data)) + data
    (urban_out / f"pack-{px}-{py}.b64.txt").write_text(
        base64.b64encode(buf).decode()
    )
    pack_keys.append(f"{px}-{py}")

index = {
    "urbanPacks": pack_keys,
    "footprintTiles": sorted(plant_keys),
    "urbanTiles": sum(len(v) for v in packs.values()),
}
(root / "src/urban-index.json").write_text(json.dumps(index, separators=(",", ":")))
print(f"paquetes urbanos: {len(pack_keys)}")
print(f"teselas urbanas: {index['urbanTiles']}")
print(f"teselas de huellas: {len(plant_keys)}")
