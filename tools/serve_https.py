#!/usr/bin/env python3
"""Serve web/ over HTTPS on the local network, for testing on an iPhone.

WebGPU only works on secure pages, so plain http will not do. A self-signed
certificate is created in ~/.pocket-darkroom (outside the repository).
"""
import http.server, socket, ssl, subprocess, sys
from pathlib import Path

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8443
web = Path(__file__).resolve().parent.parent / "web"
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
try:
    s.connect(("192.0.2.1", 9))  # sends nothing; only picks the outgoing interface
    ip = s.getsockname()[0]
except OSError:
    ip = "127.0.0.1"
store = Path.home() / ".pocket-darkroom"
store.mkdir(mode=0o700, exist_ok=True)
key, cert, conf = store / f"{ip}.key", store / f"{ip}.crt", store / "openssl.cnf"
if not cert.exists():
    conf.write_text(f"[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=Pocket Darkroom test\n"
                    f"[ext]\nsubjectAltName=IP:{ip},DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-config", conf,
                    "-keyout", key, "-out", cert], check=True, stderr=subprocess.DEVNULL)
    key.chmod(0o600)


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".wasm": "application/wasm", ".md": "text/plain"}

    def __init__(self, *a):
        super().__init__(*a, directory=str(web))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
httpd = http.server.ThreadingHTTPServer(("", port), Handler)
httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True, do_handshake_on_connect=False)
print(f"On the iPhone (same Wi-Fi) open  https://{ip}:{port}/\n"
      "Safari warns about the certificate: Show Details > visit this website.\nCtrl-C stops.")
try:
    httpd.serve_forever()
except KeyboardInterrupt:
    pass
