"""Localhost TCP listener that accepts connections and never answers.

Used to make an RTMP reconnect attempt hang in the handshake, so the test can
measure how long obs_output_stop() blocks while the output is reconnecting.
Binds to 127.0.0.1 only. Usage: blackhole-server.py <port> <seconds>
"""
import socket
import sys
import time

port = int(sys.argv[1])
lifetime = float(sys.argv[2])

server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind(("127.0.0.1", port))
server.listen(8)
server.settimeout(0.5)
held = []
deadline = time.monotonic() + lifetime
print(f"blackhole listening on 127.0.0.1:{port} for {lifetime:.0f}s", flush=True)
while time.monotonic() < deadline:
    try:
        conn, addr = server.accept()
        held.append(conn)  # keep it open, send nothing
        print(f"accepted {addr}", flush=True)
    except socket.timeout:
        pass
for c in held:
    c.close()
server.close()
