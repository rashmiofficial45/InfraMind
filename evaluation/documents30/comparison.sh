# Build a diagnostic subset without changing the frozen runner or its case IDs.
# Separate database and namespace. Run once on the disposable staging host.
set -eu
cd evaluation/documents30
sed -e 's/27930\/im30_eval/27930\/im30_comparison/' \
    -e '/for(const name of new Set/a\
 if(!["fed-sept","fed-nov","minutes"].includes(name))continue
' -e '/const id=i+1/a\
 if(![3].includes(id))continue
' run.mjs >comparison.mjs
sudo -n docker exec im30-eval node lab/comparison.mjs
