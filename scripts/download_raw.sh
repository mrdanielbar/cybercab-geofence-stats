#!/usr/bin/env bash
# Download the large inputs that are not stored in this repo.
# Needed only to *rebuild* Austin history or a city card from scratch.
# Rendering the committed mockups and geofences/ cards does not need these files.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RAW="$ROOT/raw"
HPMS_DIR="$RAW/hpms"
CENSUS="$RAW/census"
mkdir -p "$HPMS_DIR" "$CENSUS"

# FHWA Highway Performance Monitoring System 2024, via BTS NTAD.
# Item page: https://geodata.bts.gov/datasets/5e6a977c2d7c4ec1bdc82e684d3384f2
# Data as of 31 Dec 2024. The zip expands to HPMS2024.gdb (~2.6 GB download).
HPMS_URL="https://www.arcgis.com/sharing/rest/content/items/5e6a977c2d7c4ec1bdc82e684d3384f2/data"
HPMS_ZIP="$RAW/HPMS2024.zip"

if [[ ! -d "$HPMS_DIR/HPMS2024.gdb" ]]; then
  echo "Downloading HPMS 2024 file geodatabase (~2.6 GB)…"
  curl -L --fail --retry 3 -o "$HPMS_ZIP" "$HPMS_URL"
  echo "Unpacking into $HPMS_DIR"
  unzip -q -o "$HPMS_ZIP" -d "$HPMS_DIR"
  echo "HPMS ready: $HPMS_DIR/HPMS2024.gdb"
else
  echo "HPMS already present: $HPMS_DIR/HPMS2024.gdb"
fi

# 2020 Census TIGER/Line tabulation blocks for the four counties that
# intersect Austin geofence versions. Unzipped folders are read by
# compute_austin_history.py.
# https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/
declare -A COUNTIES=(
  [travis]=48453
  [williamson]=48491
  [bastrop]=48021
  [hays]=48209
)

for name in travis williamson bastrop hays; do
  fips="${COUNTIES[$name]}"
  dest="$CENSUS/$name"
  if compgen -G "$dest/tl_2020_${fips}_tabblock20.shp" > /dev/null; then
    echo "Blocks already present: $dest"
    continue
  fi
  mkdir -p "$dest"
  zip="$CENSUS/tl_2020_${fips}_tabblock20.zip"
  url="https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/tl_2020_${fips}_tabblock20.zip"
  echo "Downloading $name County blocks ($fips)…"
  curl -L --fail --retry 3 -o "$zip" "$url"
  unzip -q -o "$zip" -d "$dest"
  rm -f "$zip"
  echo "Blocks ready: $dest"
done

# Dallas County blocks, used by compute_dallas_card.py
dest="$CENSUS/dallas_co"
if compgen -G "$dest/tl_2020_48113_tabblock20.shp" > /dev/null; then
  echo "Blocks already present: $dest"
else
  mkdir -p "$dest"
  zip="$CENSUS/tl_2020_48113_tabblock20.zip"
  url="https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/tl_2020_48113_tabblock20.zip"
  echo "Downloading Dallas County blocks (48113)…"
  curl -L --fail --retry 3 -o "$zip" "$url"
  unzip -q -o "$zip" -d "$dest"
  rm -f "$zip"
  echo "Blocks ready: $dest"
fi

# 2020 TIGER/Line incorporated places for Texas (Dallas card city coverage)
dest="$CENSUS/places/tx"
if compgen -G "$dest/tl_2020_48_place.shp" > /dev/null; then
  echo "Places already present: $dest"
else
  mkdir -p "$dest"
  zip="$CENSUS/tl_2020_48_place.zip"
  url="https://www2.census.gov/geo/tiger/TIGER2020/PLACE/tl_2020_48_place.zip"
  echo "Downloading Texas 2020 place boundaries…"
  curl -L --fail --retry 3 -o "$zip" "$url"
  unzip -q -o "$zip" -d "$dest"
  rm -f "$zip"
  echo "Places ready: $dest"
fi

# 2020 PL 94-171 for Texas (Dallas card block population)
pl="$CENSUS/pl/tx2020.pl.zip"
if [[ -f "$pl" ]]; then
  echo "PL 94-171 already present: $pl"
else
  mkdir -p "$CENSUS/pl"
  url="https://www2.census.gov/programs-surveys/decennial/2020/data/01-Redistricting_File--PL_94-171/Texas/tx2020.pl.zip"
  echo "Downloading Texas 2020 PL 94-171…"
  curl -L --fail --retry 3 -o "$pl" "$url"
  echo "PL ready: $pl"
fi

# Census Vintage 2025 incorporated-place rank table
popest="$CENSUS/popest/SUB-IP-EST2025-ANNRNK.xlsx"
if [[ -f "$popest" ]]; then
  echo "Place ranks already present: $popest"
else
  mkdir -p "$CENSUS/popest"
  url="https://www2.census.gov/programs-surveys/popest/tables/2020-2025/cities/totals/SUB-IP-EST2025-ANNRNK.xlsx"
  echo "Downloading Vintage 2025 place-rank table…"
  echo "(If this URL 404s, get SUB-IP-EST2025-ANNRNK.xlsx from census.gov and save it at $popest.)"
  curl -L --fail --retry 3 -o "$popest" "$url" || echo "Place-rank download failed; place the Census file at $popest manually."
fi

echo
echo "Raw inputs are in $RAW"
echo "Austin block population counts are already in data/austin_area_block_pop.csv."
echo "Rebuild Austin history with:  python3 compute_austin_history.py"
echo "Rebuild the Dallas card with:  python3 compute_dallas_card.py"
echo
echo "To rebuild any city card with compute_city_card.py <slug> <City> <ST>,"
echo "also place these Census extracts under $CENSUS (not stored in this repo):"
echo "  cb_2020_us_county_500k.zip"
echo "    https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_county_500k.zip"
echo "  pl/{tx,fl,ca}2020.pl.zip"
echo "    https://www2.census.gov/programs-surveys/decennial/2020/data/01-Redistricting_File--PL_94-171/"
echo "  places/{tx,fl,ca}/tl_2020_{48,12,06}_place.zip"
echo "    https://www2.census.gov/geo/tiger/TIGER2020/PLACE/"
echo "  blocks/tl_2020_<STATEFP><COUNTYFP>_tabblock20.zip for each intersecting county,"
echo "    or a combined CA file at ca_tabblock20.zip"
echo "    https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/"
echo "  popest/SUB-IP-EST2025-ANNRNK.xlsx (already fetched above if the URL worked)"
echo "HPMS 2024 GDB is the same file already documented. Do not commit these raw downloads."
echo "Committed card CSVs, polygons, and clipped segments are enough to re-render."
