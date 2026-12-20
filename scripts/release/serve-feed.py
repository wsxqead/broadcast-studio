"""Static server for an update feed folder, bound to 127.0.0.1 only (Phase 7 tests). Prints the port on the first line.
  py -I serve-feed.py <folder> [port]      Stops with the process that started it (its PID is the caller's to track).
Optional behaviours for negative tests: a file named redirect.txt makes /update-manifest.json answer 302 to its content."""
import http.server, os, sys, functools

folder, port = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0


class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        r = os.path.join(folder, "redirect.txt")
        if self.path.endswith("update-manifest.json") and os.path.exists(r):
            self.send_response(302)
            self.send_header("Location", open(r).read().strip())
            self.end_headers()
            return
        super().do_GET()


srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(H, directory=folder))
print(srv.server_address[1], flush=True)
srv.serve_forever()
