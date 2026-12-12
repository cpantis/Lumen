#!/bin/sh
# Sandbox for uploaded Python tests (src/platform/tests-runtime.ts), started as `unshare -rnm jail.sh …`:
# no network (new net namespace), and a file system that holds only /usr (read-only), the
# recording and the test (read-only) and its out dir (read-write). Writes elsewhere land in a
# tmpfs that disappears with the namespace.
set -e
PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin; export PATH
REC=$1; SCRIPT=$2; TC=$3; OUT=$4; shift 5
R=$(mktemp -d)
mount -t tmpfs -o size=64m tmpfs "$R"
mkdir -p "$R/usr" "$R/dev" "$R/data" "$R/test" "$R/out" "$R/tmp" "$R/etc"
mount --rbind /usr "$R/usr"; mount -o remount,bind,ro "$R/usr"
ln -s usr/bin "$R/bin"; ln -s usr/lib "$R/lib"; ln -s usr/lib64 "$R/lib64"; ln -s usr/sbin "$R/sbin"
for d in null zero urandom random; do touch "$R/dev/$d"; mount --bind "/dev/$d" "$R/dev/$d"; done
touch "$R/data/recording.mcap" "$R/test/test.py" "$R/test/test_case.json"
mount --bind "$REC" "$R/data/recording.mcap"; mount -o remount,bind,ro "$R/data/recording.mcap"
mount --bind "$SCRIPT" "$R/test/test.py"; mount -o remount,bind,ro "$R/test/test.py"
mount --bind "$TC" "$R/test/test_case.json"; mount -o remount,bind,ro "$R/test/test_case.json"
mount --bind "$OUT" "$R/out"
exec chroot "$R" "$@" python3 -I /test/test.py --recording /data/recording.mcap --test-case /test/test_case.json --out /out
