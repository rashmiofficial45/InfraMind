set -eu
mkdir -p pdf
while read -r name url;do
 if curl --proto '=https' --max-filesize 5242880 -fsS --max-time 40 "$url" -o "pdf/$name.tmp" && grep -aq '^%PDF-' "pdf/$name.tmp";then
  mv "pdf/$name.tmp" "pdf/$name.pdf"
  sha256sum "pdf/$name.pdf"
 else echo "Unavailable $name";fi
 sleep 1
done <evaluation/documents30/sources.txt
