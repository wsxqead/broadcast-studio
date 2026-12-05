"""Localhost TCP proxy that can freeze a live connection.

Forwards 127.0.0.1:<listen> -> 127.0.0.1:<target>. After <stall_after> seconds
it stops reading from both sides while keeping the sockets open, which looks
like a server that stopped responding (TCP windows fill up, sends block).
After <stall_for> seconds (-1 = until exit) forwarding resumes.
Usage: tcp-stall-proxy.py <listen> <target> <stall_after_s> <stall_for_s> <lifetime_s>
"""
import socket
import sys
import threading
import time

listen_port, target_port = int(sys.argv[1]), int(sys.argv[2])
stall_after, stall_for, lifetime = float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
start = time.monotonic()


def stalled():
    t = time.monotonic() - start
    if t < stall_after:
        return False
    return stall_for < 0 or t < stall_after + stall_for


def pump(src, dst, label):
    try:
        while time.monotonic() - start < lifetime:
            if stalled():
                time.sleep(0.05)  # stop reading: data piles up in the TCP buffers
                continue
            src.settimeout(0.2)
            try:
                data = src.recv(65536)
            except socket.timeout:
                continue
            if not data:
                break
            dst.sendall(data)
    except OSError as exc:
        print(f"{label} ended: {exc}", flush=True)
    finally:
        for s in (src, dst):
            try:
                s.close()
            except OSError:
                pass


server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind(("127.0.0.1", listen_port))
server.listen(8)
server.settimeout(0.5)
print(f"proxy 127.0.0.1:{listen_port} -> 127.0.0.1:{target_port}, stall after {stall_after}s for {stall_for}s", flush=True)
announced = False
while time.monotonic() - start < lifetime:
    if stalled() and not announced:
        print(f"STALL started at {time.monotonic() - start:.1f}s", flush=True)
        announced = True
    try:
        client, _ = server.accept()
    except socket.timeout:
        continue
    upstream = socket.create_connection(("127.0.0.1", target_port))
    print(f"connection at {time.monotonic() - start:.1f}s", flush=True)
    threading.Thread(target=pump, args=(client, upstream, "up"), daemon=True).start()
    threading.Thread(target=pump, args=(upstream, client, "down"), daemon=True).start()
server.close()
