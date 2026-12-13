#!/usr/bin/env python3
"""Authenticated Stockfish API with MultiPV candidate lines for RIZXENN.

Perubahan (fix mode Lava/varian):
- sanitize_fen(): FEN dari engine varian game punya field ke-7 "x:checksW,checksB,sub,lava,gply"
  (mis. Lava Floor). Dulu valid_fen() menolaknya -> HTTP 400 invalid_fen -> klien jatuh ke Vortex.
  Sekarang field ekstra dibuang dan FEN dinormalisasi ke 6 field standar sebelum divalidasi.
  Tanda promosi "~", kantong drop "[...]", dan bebek "*" juga dibersihkan.
- Posisi ilegal untuk Stockfish (raja hilang/ganda, pion di rank 1/8, raja berdampingan)
  ditolak dengan 400 invalid_position, bukan membuat engine crash.
- Bila proses Stockfish crash/hang, engine di-restart dan permintaan diulang sekali,
  bukan error 500 selamanya sampai server di-restart manual.
"""

import hmac
import json
import os
import re
import shutil
import subprocess
import threading
from collections import OrderedDict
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
STATE_LOCK = threading.Lock()   # melindungi status pencarian yang sedang berjalan
CACHE_LOCK = threading.Lock()
CACHE_MAX = max(0, int(os.environ.get("CACHE_MAX", "500")))   # jumlah posisi yang disimpan; 0 = nonaktif
CACHE = OrderedDict()
CURRENT = {"prio": -1}          # prioritas pencarian yang sedang jalan (-1 = engine menganggur)
LATEST = {0: 0, 1: 0}           # nomor permintaan terbaru per prioritas (0 = prefetch, 1 = utama)
SEQ = [0]
ENGINE = None
UCI_MOVE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")


def sanitize_fen(fen):
    """Normalisasi FEN varian game menjadi FEN standar 6 field, atau None bila tidak masuk akal.

    Engine varian (Lava Floor, Duck, Crazyhouse, 3-check, dll.) menambahkan field
    "x:checksW,checksB,sub,lava,gply" dan penanda lain. Stockfish hanya paham FEN standar,
    jadi semua penanda varian dibuang di sini. Petak lava di FEN memang sudah kosong,
    jadi posisi yang dianalisis Stockfish adalah posisi papan saat ini.
    """
    if not isinstance(fen, str) or len(fen) > 200 or "\n" in fen or "\r" in fen:
        return None
    parts = fen.split()
    if len(parts) < 2:
        return None
    placement, turn = parts[0], parts[1]
    castling = parts[2] if len(parts) > 2 else "-"
    ep = parts[3] if len(parts) > 3 else "-"
    halfmove = parts[4] if len(parts) > 4 else "0"
    fullmove = parts[5] if len(parts) > 5 else "1"
    # Field ke-7 dst. (x:...) sengaja diabaikan.

    if turn not in ("w", "b"):
        return None

    # Buang kantong drop "[...]" dan tanda promosi "~"; bebek "*" = petak kosong.
    placement = re.sub(r"\[.*?\]", "", placement).replace("~", "")
    ranks = placement.split("/")
    if len(ranks) != 8:
        return None
    clean_ranks = []
    for rank in ranks:
        squares = []
        for ch in rank:
            if ch.isdigit():
                squares.extend("." * int(ch))
            elif ch == "*":
                squares.append(".")
            elif ch in "prnbqkPRNBQK":
                squares.append(ch)
            else:
                return None
        if len(squares) != 8:
            return None
        # Encode ulang supaya tidak ada digit berurutan (mis. "314").
        out, empty = "", 0
        for sq in squares:
            if sq == ".":
                empty += 1
            else:
                if empty:
                    out += str(empty)
                    empty = 0
                out += sq
        if empty:
            out += str(empty)
        clean_ranks.append(out or "8")
    placement = "/".join(clean_ranks)

    # Hak rokade: terima KQkq; huruf file Chess960 (A-H/a-h) dipetakan kasar ke K/Q;
    # selain itu buang hak rokade daripada menolak seluruh posisi.
    rights = ""
    if castling != "-":
        for ch in castling:
            if ch in "KQkq":
                mapped = ch
            elif ch in "ABCDEFGH":
                mapped = "Q" if ch <= "D" else "K"
            elif ch in "abcdefgh":
                mapped = "q" if ch <= "d" else "k"
            else:
                mapped = ""
            if mapped and mapped not in rights:
                rights += mapped
        rights = "".join(c for c in "KQkq" if c in rights)
    castling = rights or "-"

    if ep != "-" and not re.fullmatch(r"[a-h][36]", ep):
        ep = "-"
    if not re.fullmatch(r"0|[1-9][0-9]*", halfmove):
        halfmove = "0"
    if not re.fullmatch(r"[1-9][0-9]*", fullmove):
        fullmove = "1"

    return " ".join([placement, turn, castling, ep, halfmove, fullmove])


def position_problem(fen):
    """Cek legalitas dasar yang bisa membuat Stockfish crash. Return alasan atau None."""
    placement = fen.split()[0]
    if placement.count("K") != 1 or placement.count("k") != 1:
        return "king_count"
    ranks = placement.split("/")
    if "P" in ranks[0] or "p" in ranks[0] or "P" in ranks[7] or "p" in ranks[7]:
        return "pawn_on_back_rank"
    # Raja tidak boleh berdampingan.
    pos = {}
    for r, rank in enumerate(ranks):
        f = 0
        for ch in rank:
            if ch.isdigit():
                f += int(ch)
            else:
                if ch in "Kk":
                    pos[ch] = (f, r)
                f += 1
    (kf, kr), (bf, br) = pos["K"], pos["k"]
    if abs(kf - bf) <= 1 and abs(kr - br) <= 1:
        return "kings_adjacent"
    return None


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
        self._write_lock = threading.Lock()
        self.stop_requested = False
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
        self.send("setoption name UCI_ShowWDL value true")   # peluang menang/seri/kalah dari engine sendiri
        self.send("isready")
        self.wait_for("readyok")

    def send(self, command):
        with self._write_lock:
            self.proc.stdin.write(command + "\n")
            self.proc.stdin.flush()

    def stop(self):
        """Hentikan pencarian yang sedang berjalan (dipanggil dari thread lain). Engine tetap membalas bestmove."""
        self.stop_requested = True
        try:
            self.send("stop")
        except Exception:
            pass

    def kill(self):
        try:
            self.proc.kill()
        except Exception:
            pass

    def wait_for(self, marker):
        while True:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("Stockfish stopped unexpectedly")
            if line.strip() == marker:
                return

    def analyse(self, fen, depth):
        # Tanpa "ucinewgame": tabel hash dipertahankan antar posisi supaya analisis berurutan makin cepat.
        self.stop_requested = False
        # Watchdog: posisi aneh tidak boleh menggantung engine selamanya.
        watchdog = threading.Timer(MOVETIME_MS / 1000 + 10, self.kill)
        watchdog.daemon = True
        watchdog.start()
        try:
            return self._analyse(fen, depth)
        finally:
            watchdog.cancel()

    def _analyse(self, fen, depth):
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
                wdl_match = re.search(r"\bwdl (\d+) (\d+) (\d+)", line)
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
                    if wdl_match:
                        entry["wdl"] = [int(wdl_match.group(i)) for i in (1, 2, 3)]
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
            wdl = item.get("wdl")
            if wdl and sign == -1:
                wdl = [wdl[2], wdl[1], wdl[0]]   # tukar menang/kalah supaya dari sisi Putih
            candidates.append({
                "rank": rank,
                "best": move,
                "score": score,
                "mate": mate,
                "pv": pv,
                "wdl": wdl,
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
            "wdl": primary.get("wdl"),
            "stopped": self.stop_requested,
            "depth": primary.get("depth", depth),
            "multipv": len(candidates),
            "candidates": candidates[:MULTIPV],
        }


def get_engine():
    global ENGINE
    if ENGINE is None:
        ENGINE = Stockfish()
    return ENGINE


def reset_engine():
    """Buang proses engine yang crash/hang; permintaan berikutnya memulai yang baru."""
    global ENGINE
    if ENGINE is not None:
        ENGINE.kill()
        ENGINE = None


def cache_key(fen, depth):
    # Hanya 4 field pertama FEN (tanpa penghitung langkah) supaya posisi yang sama dari game berbeda tetap kena cache.
    return (" ".join(fen.split()[:4]), depth, MULTIPV, MOVETIME_MS)


def cache_get(key):
    if CACHE_MAX <= 0:
        return None
    with CACHE_LOCK:
        hit = CACHE.get(key)
        if hit is not None:
            CACHE.move_to_end(key)
        return hit


def cache_put(key, value):
    if CACHE_MAX <= 0:
        return
    with CACHE_LOCK:
        CACHE[key] = value
        CACHE.move_to_end(key)
        while len(CACHE) > CACHE_MAX:
            CACHE.popitem(last=False)


def run_analysis(fen, depth, prio):
    """Jalankan analisis dengan cache, pembatalan pencarian usang, dan antrean sederhana."""
    key = cache_key(fen, depth)
    hit = cache_get(key)
    if hit is not None:
        out = dict(hit)
        out["cached"] = True
        return 200, out

    with STATE_LOCK:
        SEQ[0] += 1
        seq = SEQ[0]
        LATEST[prio] = seq
        # Permintaan baru dengan prioritas sama/lebih tinggi menghentikan pencarian lama yang sudah tidak relevan.
        if CURRENT["prio"] >= 0 and prio >= CURRENT["prio"] and ENGINE is not None:
            ENGINE.stop()

    with ENGINE_LOCK:
        with STATE_LOCK:
            # Sudah ada permintaan yang lebih baru: jawaban ini tidak akan dipakai klien, lewati supaya tidak membuang CPU.
            superseded = seq < LATEST[prio] or (prio == 0 and seq < LATEST[1])
            if not superseded:
                CURRENT["prio"] = prio
        if superseded:
            return 409, {"error": "superseded"}
        try:
            try:
                result = get_engine().analyse(fen, depth)
            except Exception:
                # Engine crash/hang (mis. posisi varian aneh): restart lalu coba sekali lagi.
                reset_engine()
                result = get_engine().analyse(fen, depth)
        finally:
            with STATE_LOCK:
                CURRENT["prio"] = -1

    if not result.get("stopped") and result.get("best"):
        cache_put(key, result)
    return 200, result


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
            info = {"ok": True, "engine": "stockfish", "multipv": MULTIPV, "movetime_ms": MOVETIME_MS,
                    "cache_size": len(CACHE), "cache_max": CACHE_MAX}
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
        raw_fen = params.get("fen", [""])[0]
        fen = sanitize_fen(raw_fen)
        if fen is None or not valid_fen(fen):
            return self.respond(400, {"error": "invalid_fen"})
        problem = position_problem(fen)
        if problem:
            return self.respond(400, {"error": "invalid_position", "detail": problem})
        try:
            requested_depth = int(params.get("depth", ["18"])[0])
        except ValueError:
            return self.respond(400, {"error": "invalid_depth"})
        depth = max(1, min(MAX_DEPTH, requested_depth))
        # prio=1: analisis utama (default), prio=0: prefetch di latar
        prio = 0 if params.get("prio", ["1"])[0] == "0" else 1

        try:
            status, result = run_analysis(fen, depth, prio)
            if status == 200 and fen != raw_fen:
                result = dict(result)
                result["fen_cleaned"] = True
            return self.respond(status, result)
        except Exception:
            reset_engine()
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
