"""Serve the made-up elevation tiles for the browser tests: ``python scripts/terrain_server.py 8776``."""

import sys

from make_fixtures import terrain_server

if __name__ == "__main__":
    terrain_server(int(sys.argv[1])).serve_forever()
