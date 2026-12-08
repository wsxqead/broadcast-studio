#!/usr/bin/env bash
# Phase 6: RTMPS certificate check against a local MediaMTX with a SELF-SIGNED certificate.
# Starts one extra MediaMTX (127.0.0.1:1938 RTMPS, 1946 RTMP unused, API 9967) with its own PID,
# runs ?platformTest=3 through run-ui-test.sh, then stops only that MediaMTX.
# Expected: the app refuses the certificate (no publisher ever appears on the server).
# Usage: run-rtmps-test.sh <workdir>     Env as run-ui-test.sh (BS_PREVIEW, BS_MEDIAMTX_EXE)
set -u
work=$1; tls="$work/tls"; mkdir -p "$tls"
if [ ! -f "$tls/cert.pem" ]; then
  ( cd "$tls" && MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 2 \
      -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1" >/dev/null 2>&1 )
fi
cat > "$tls/mediamtx.yml" <<YML
logLevel: info
logDestinations: [file]
logFile: mediamtx.log
api: true
apiAddress: 127.0.0.1:9967
metrics: false
pprof: false
playback: false
rtsp: false
hls: false
webrtc: false
srt: false
moq: false
rtmp: true
rtmpEncryption: "strict"
rtmpAddress: 127.0.0.1:1946
rtmpsAddress: 127.0.0.1:1938
rtmpServerKey: key.pem
rtmpServerCert: cert.pem
authMethod: internal
authInternalUsers:
  - user: any
    pass:
    ips: ["127.0.0.1", "::1"]
    permissions:
      - action: publish
        path:
      - action: read
        path:
      - action: api
paths:
  all_others:
YML
( cd "$tls" && exec "$BS_MEDIAMTX_EXE" mediamtx.yml >/dev/null 2>&1 ) &
srv=$!
sleep 2
rm -f "$tls/api.txt"
( for i in $(seq 1 60); do curl -s --max-time 1 http://127.0.0.1:9967/v3/paths/list >> "$tls/api.txt"; echo >> "$tls/api.txt"; sleep 1; done ) &
poll=$!
bash "$(dirname "$0")/run-ui-test.sh" platformTest 3 "$work" --fresh
kill $poll $srv 2>/dev/null
echo "published paths seen on the TLS server: $(grep -c '"name"' "$tls/api.txt")"
echo "server log (handshake errors):"; grep -ai "tls\|cert\|handshake\|conn" "$tls/mediamtx.log" | tail -5 | cut -c1-200
