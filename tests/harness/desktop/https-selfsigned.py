"""Local HTTPS test server with a self-signed certificate (127.0.0.1 only), for the Browser Dock TLS check.
Usage: https-selfsigned.py <port> <cert.pem> <key.pem> <logfile>   (openssl creates the cert; see run notes)
Logs every completed TLS handshake + request and every failed handshake; a dock that rejects the
certificate must produce failed handshakes and no request."""
import http.server, ssl, sys
port, cert, key, logf = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
log = open(logf, "a", buffering=1)
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        log.write(f"REQUEST {self.path}\n")
        self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers(); self.wfile.write(b"<title>tls-page</title>")
    def log_message(self, *a): pass
class S(http.server.ThreadingHTTPServer):
    def get_request(self):
        sock, addr = super().get_request()
        try:
            return ctx.wrap_socket(sock, server_side=True), addr
        except Exception as e:
            log.write(f"HANDSHAKE-FAILED {type(e).__name__}\n"); raise
    def handle_error(self, request, client_address): pass
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(cert, key)
S(("127.0.0.1", port), H).serve_forever()
