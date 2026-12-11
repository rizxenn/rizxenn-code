#!/usr/bin/env python3
"""Authenticated Stockfish API with MultiPV candidate lines for RIZXENN."""

import hmac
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
# Urutan pencarian binary: STOCKFISH_PATH, Stockfish resmi terbaru dari Dockerfile, lalu versi apt.
ENGINE_CANDIDATES = [
    p for p in (
        os.environ.get("STOCKFISH_PATH"),
        "/usr/local/bin/stockfish-new",
        shutil.which("stockfish"),
        "/usr/games/stockfish",
    ) if p
]
ENGINE_PATH = ENGINE_CANDIDATES[0] if ENGINE_CANDIDATES else "stockfish"
# Batas waktu per analisis (ms). Stockfish berhenti di depth ATAU waktu ini, mana yang tercapai duluan.
MOVETIME_MS = max(100, min(20000, int(os.environ.get("MOVETIME_MS", "1500"))))
MAX_DEPTH = max(1, min(40, int(os.environ.get("MAX_DEPTH", "30"))))
THREADS = max(1, min(16, int(os.environ.get("ENGINE_THREADS", "2"))))
HASH_MB = max(16, min(2048, int(os.environ.get("ENGINE_HASH_MB", "256"))))
MULTIPV = max(1, min(5, int(os.environ.get("ENGINE_MULTIPV", "3"))))
ENGINE_LOCK = threading.Lock()
ENGINE = None
UCI_MOVE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")


def valid_fen(fen):
    # Strictly validate all six FEN fields; disallow newlines/UCI command injection.
    if not isinstance(fen, str) or len(fen) > 120 or "\n" in fen or "\r" in fen:
        return False
    parts = fen.split(" ")
    if len(parts) != 6 or any(not p for p in parts):
        return False
    board, turn, castling, ep, halfmove, fullmove = parts
    if turn not in ("w", "b"):
        return False
    if castling != "-" and (not re.fullmatch(r"K?Q?k?q?", castling) or not castling):
        return False
    if ep != "-" and not re.fullmatch(r"[a-h][36]", ep):
        return False
    if not re.fullmatch(r"0|[1-9][0-9]*", halfmove):
        return False
    if not re.fullmatch(r"[1-9][0-9]*", fullmove):
        return False
    ranks = board.split("/")
    if len(ranks) != 8:
        return False
    for rank in ranks:
        if not re.fullmatch(r"[prnbqkPRNBQK1-8]+", rank):
            return False
        if sum(int(c) if c.isdigit() else 1 for c in rank) != 8:
            return False
    return True


class Stockfish:
    def __init__(self):
        last_error = None
        for path in ENGINE_CANDIDATES or [ENGINE_PATH]:
            if not os.path.isfile(path) and not shutil.which(path):
                continue
            try:
                self._start(path)
                return
            except Exception as exc:  # binary tidak cocok dengan CPU, dll. -> coba kandidat berikutnya
                last_error = exc
                try:
                    self.proc.kill()
                except Exception:
                    pass
        raise RuntimeError("Stockfish binary not usable: %s" % last_error)

    def _start(self, path):
        self.path = path
        self.name = "stockfish"
        self.proc = subprocess.Popen(
            [path], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, bufsize=1
        )
        self.send("uci")
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("Stockfish stopped unexpectedly")
            line = line.strip()
            if line.startswith("id name "):
                self.name = line[8:]
            if line == "uciok":
                break
        self.send(f"setoption name Threads value {THREADS}")
        self.send(f"setoption name Hash value {HASH_MB}")
        self.send(f"setoption name MultiPV value {MULTIPV}")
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
        # Tanpa "ucinewgame": tabel hash dipertahankan antar posisi supaya analisis berurutan makin cepat.
        self.send("position fen " + fen)
        self.send(f"go depth {depth} movetime {MOVETIME_MS}")

        bestmove = None
        lines = {}
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("Stockfish stopped unexpectedly")
            line = line.strip()

            if line.startswith("info "):
                # Each MultiPV rank is reported independently by UCI.
                rank_match = re.search(r"\bmultipv\s+(\d+)", line)
                rank = int(rank_match.group(1)) if rank_match else 1
                depth_match = re.search(r"\bdepth\s+(\d+)", line)
                cp_match = re.search(r"\bscore cp (-?\d+)", line)
                mate_match = re.search(r"\bscore mate (-?\d+)", line)
                pv_match = re.search(r"\bpv (.+)$", line)
                if pv_match:
                    entry = lines.setdefault(rank, {})
                    if depth_match:
                        entry["depth"] = int(depth_match.group(1))
                    if cp_match:
                        entry["score"] = int(cp_match.group(1))
                        entry["mate"] = None
                    elif mate_match:
                        entry["mate"] = int(mate_match.group(1))
                        entry["score"] = None
                    entry["pv"] = pv_match.group(1)
            elif line.startswith("bestmove "):
                parts = line.split()
                bestmove = parts[1] if len(parts) > 1 else None
                break

        # Scores are converted from side-to-move POV to White POV for the Lua client.
        sign = 1 if fen.split()[1] == "w" else -1
        candidates = []
        for rank in sorted(lines):
            item = lines[rank]
            pv = item.get("pv", "")
            move = pv.split()[0] if pv else None
            if not move or not UCI_MOVE.fullmatch(move):
                continue
            score = item.get("score")
            mate = item.get("mate")
            if score is not None:
                score *= sign
            if mate is not None:
                mate *= sign
            candidates.append({
                "rank": rank,
                "best": move,
                "score": score,
                "mate": mate,
                "pv": pv,
                "depth": item.get("depth", depth),
            })

        # Keep the original response fields for backward compatibility.
        primary = candidates[0] if candidates else {}
        primary_best = primary.get("best") or bestmove
        return {
            "best": primary_best,
            "score": primary.get("score"),
            "mate": primary.get("mate"),
            "pv": primary.get("pv", ""),
            "depth": primary.get("depth", depth),
            "multipv": len(candidates),
            "candidates": candidates[:MULTIPV],
        }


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
            info = {"ok": True, "engine": "stockfish", "multipv": MULTIPV, "movetime_ms": MOVETIME_MS}
            if ENGINE is not None:
                info["engine_name"] = ENGINE.name
            return self.respond(200, info)
        if parsed.path != "/analyse":
            return self.respond(404, {"error": "not_found"})
        if not API_KEY:
            return self.respond(503, {"error": "server_api_key_not_configured"})
        if not hmac.compare_digest(self.headers.get("X-API-Key", "").encode("utf-8"), API_KEY.encode("utf-8")):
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
        print("%s - request" % self.address_string())


if __name__ == "__main__":
    if not API_KEY:
        raise SystemExit("Set API_KEY in Railway Variables before starting.")
    print(
        f"Starting Stockfish API on {HOST}:{PORT}; engine={ENGINE_PATH}; "
        f"depth<={MAX_DEPTH}; movetime={MOVETIME_MS}ms; MultiPV={MULTIPV}; threads={THREADS}; hash={HASH_MB}MB"
    )
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
