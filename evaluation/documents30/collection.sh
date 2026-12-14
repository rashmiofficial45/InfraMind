set -eu
curl -fsS --max-time 20 https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm -o calendars
grep -oE '/monetarypolicy/files/monetary20[0-9]{6}a1.pdf' calendars |sort -u |head -48 >paths
while read -r path; do
 name=$(basename "$path")
 if curl -fsS --max-time 16 --max-filesize 5242880 "https://www.federalreserve.gov$path" -o "pdf/$name.tmp" && grep -aq '^%PDF-' "pdf/$name.tmp";then
   mv "pdf/$name.tmp" "pdf/$name"
   sha256sum "pdf/$name"
 else echo "Skipped $path";fi
 sleep 3
done <paths
