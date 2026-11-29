#!/bin/sh
# Searches Wikimedia Commons and lists only reusable images (public domain / CC0 / CC BY …). Run it in a scratch dir.# usage: search.sh "query" -> prints title | size | licence | artist ; saves raw json in results/
mkdir -p results
f="results/$(echo "$1" | tr -c 'a-zA-Z0-9' '_').json"
while :; do
  code=$(curl -s -o "$f" -w '%{http_code}' -A "MarrowThemeBot/1.0 (personal research project)" -G "https://commons.wikimedia.org/w/api.php" --data-urlencode "action=query" --data-urlencode "format=json" --data-urlencode "generator=search" --data-urlencode "gsrnamespace=6" --data-urlencode "gsrlimit=50" --data-urlencode "gsrsearch=$1" --data-urlencode "prop=imageinfo" --data-urlencode "iiprop=url|size|extmetadata" --data-urlencode "iiurlwidth=900" --data-urlencode "iiextmetadatafilter=LicenseShortName|Artist")
  [ "$code" = 200 ] && break; sleep 30
done
python3 -I - "$f" <<'PY'
import json,sys,re
d=json.load(open(sys.argv[1]))
for p in d.get("query",{}).get("pages",{}).values():
  ii=p["imageinfo"][0]; m=ii.get("extmetadata",{})
  lic=m.get("LicenseShortName",{}).get("value","")
  if not re.search("public domain|cc0|cc by|pdm",lic,re.I): continue
  a=re.sub("<[^>]+>","",m.get("Artist",{}).get("value","")).strip()[:40]
  print(p["title"][5:],"|",ii["width"],"x",ii["height"],"|",lic,"|",a)
PY
