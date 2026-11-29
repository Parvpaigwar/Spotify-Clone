#!/bin/sh
# usage: met-search.sh "skeleton" [max] -> public-domain objects from The Met open-access API (CC0): id | title | artist | image URLids=$(curl -s -G "https://collectionapi.metmuseum.org/public/collection/v1/search" --data-urlencode "hasImages=true" --data-urlencode "q=$1" | python3 -I -c 'import json,sys; print(" ".join(map(str,(json.load(sys.stdin).get("objectIDs") or [])[:int(sys.argv[1])])))' "${2:-40}")
for i in $ids; do curl -s "https://collectionapi.metmuseum.org/public/collection/v1/objects/$i" | python3 -I -c 'import json,sys
d=json.load(sys.stdin)
if d.get("isPublicDomain"): print(d["objectID"],"|",d["title"][:110],"|",d["artistDisplayName"],"|",d["primaryImageSmall"])'; done
