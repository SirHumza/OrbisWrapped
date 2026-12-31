import threading
from pathlib import Path

import server

_httpd = None


def start(files_dir):
    global _httpd
    if _httpd is None:
        server.WEB_DIR = Path(files_dir) / "web"
        _httpd = server.create_server("127.0.0.1", 8765, Path(files_dir) / "data")
        threading.Thread(target=_httpd.serve_forever, daemon=True).start()
    return "http://127.0.0.1:8765/"
