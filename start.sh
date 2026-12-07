#!/usr/bin/env sh
cd "$(dirname "$0")"
python3 -m server.app --port 8000 "$@"
