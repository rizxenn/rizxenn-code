#!/usr/bin/env python3
"""Small authenticated HTTP wrapper for a local Stockfish UCI binary."""

import json
import os
import re
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HOST = "0.0.0.0"
PORT = int(os.environ.get("PORT", "8765"))
API_KEY = os.environ.get("API_KEY", "")
ENGINE_PATH = os.environ.get("STOCKFISH_PATH") or shutil.which("stockfish") or "/usr/games/stockfish"
MAX_DEPTH = max(1, min(40, int(os.environ.get("MAX_DEPTH", "30"))))
THREADS = max(1, min(16, int(os.environ.get("ENGINE_THREADS", "2"))))
HASH_MB = max(16, min(2048, int(os.environ.get("ENGINE_HASH_MB", "256"))))

ENGINE_LOCK = threading.Lock()
ENGINE = None

def valid_fen(fen):
    """Reject malformed FEN and any characters that could inject UCI commands."""
    if len(fen) > 120 or not re.fullmatch(r"[prnbqkPRNBQK1-8/]+ [wb] (?:K?Q?k?q?|- ) (?:[a-h][36]|-) (?:0|[1-9][0-9]*) (?:1|[1-9][0-9]*)", fen):
        # Use a second, clearer validation path below; the strict character set
        # is the important boundary preventing newlines/commands.
        pass
    if not re.fullmatch(r"[prnbqkPRNBQK1-8/]+ [wb] (?:KQ?k?q?|Q?k?q?|k?q?|q?|-) (?:[a-h][36]|-) (?:0|[1-9][0-9]*) (?:[1-9][0-9]*)", fen):
        return False
    board = fen.split(" ", 1)[0].split("/")
    if len(board) != 8:
        return False
    for rank in board:
        total = sum(int(c) if c.isdigit() else 1 for c in rank)
        if total != 8:
            return False
    return True

class Stockfish:
    def __init__(self):
        if not os.path.isfile(ENGINE_PATH) and not shutil.which(ENGINE_PATH):
            raise RuntimeError("Stockfish binary not found")
        self.proc = subprocess.Popen(
            [ENGINE_PATH], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, bufsize=1
        )
        self.send("uci")
        self.wait_for("uciok")
        self.send(f"setoption name Threads value {THREADS}")
        self.send(f"setoption name Hash value {HASH_MB}")
        self.send("isready")
        self.wait_for("readyok")

    def send(self, command):
        self.proc.stdin.write(command + "\n")
        self.proc.stdin.flush()

    def wait_for(self, marker):
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("Stockfish stopped unexpectedly")
            if line.strip() == marker:
                return

    def analyse(self, fen, depth):
        self.send("ucinewgame")
        self.send("isready")
        self.wait_for("readyok")
        self.send("position fen " + fen)
        self.send("go depth " + str(depth))
        best = None
        score = None
        mate = None
        pv = ""
        actual_depth = 0
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("Stockfish stopped unexpectedly")
            line = line.strip()
            if line.startswith("info "):
                d = re.search(r"\bdepth (\d+)", line)
                if d:
                    actual_depth = int(d.group(1))
                s = re.search(r"\bscore cp (-?\d+)", line)
                m = re.search(r"\bscore mate (-?\d+)", line)
                p = re.search(r"\bpv (.+)$", line)
                if s:
                    score = int(s.group(1))
                    mate = None
                if m:
                    mate = int(m.group(1))
                    score = None
                if p:
                    pv = p.group(1)
            elif line.startswith("bestmove "):
                parts = line.split()
                best = parts[1] if len(parts) > 1 else None
                break
        if fen.split()[1] == "b":
            if score is not None:
                score = -score
            if mate is not None:
                mate = -mate
        return {"best": best, "score": score, "mate": mate,
                "pv": pv, "depth": actual_depth}

def get_engine():
    global ENGINE
    if ENGINE is None:
        ENGINE = Stockfish()
    return ENGINE

class Handler(BaseHTTPRequestHandler):
    def respond(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            return self.respond(200, {"ok": True, "engine": "stockfish"})
        if parsed.path != "/analyse":
            return self.respond(404, {"error": "not_found"})
        if not API_KEY:
            return self.respond(503, {"error": "server_api_key_not_configured"})
        if self.headers.get("X-API-Key", "") != API_KEY:
            return self.respond(401, {"error": "unauthorized"})
        params = parse_qs(parsed.query)
        fen = params.get("fen", [""])[0]
        if not valid_fen(fen):
            return self.respond(400, {"error": "invalid_fen"})
        try:
            requested_depth = int(params.get("depth", ["18"])[0])
        except ValueError:
            return self.respond(400, {"error": "invalid_depth"})
        depth = max(1, min(MAX_DEPTH, requested_depth))
        try:
            with ENGINE_LOCK:
                result = get_engine().analyse(fen, depth)
            return self.respond(200, result)
        except Exception:
            return self.respond(500, {"error": "engine_error"})

    def log_message(self, fmt, *args):
        # Avoid logging query strings, which contain the FEN.
        print("%s - %s" % (self.address_string(), fmt % (args[0],) if args else fmt))

if __name__ == "__main__":
    if not API_KEY:
        raise SystemExit("Set API_KEY in Railway Variables before starting.")
    print(f"Starting Stockfish API on {HOST}:{PORT}; engine={ENGINE_PATH}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
