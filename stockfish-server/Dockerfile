FROM python:3.12-slim

# Stockfish versi apt tetap dipasang sebagai cadangan. Stockfish resmi terbaru diunduh di langkah berikutnya.
RUN apt-get update \
    && apt-get install -y --no-install-recommends stockfish curl ca-certificates tar \
    && rm -rf /var/lib/apt/lists/*

# Varian binary: avx2 cocok untuk hampir semua CPU server modern.
# Kalau CPU Railway-mu mendukung BMI2, ganti ke "bmi2" (sedikit lebih cepat). Bila binary tidak cocok dengan CPU,
# server otomatis memakai versi apt.
ARG SF_VARIANT=avx2
RUN set -eux; \
    cd /tmp; \
    if curl -fsSL -o sf.tar "https://github.com/official-stockfish/Stockfish/releases/latest/download/stockfish-ubuntu-x86-64-${SF_VARIANT}.tar"; then \
        tar -xf sf.tar; \
        BIN="$(find /tmp/stockfish -type f -name 'stockfish*' | head -n 1)"; \
        install -m 755 "$BIN" /usr/local/bin/stockfish-new; \
    else \
        echo "Unduhan Stockfish terbaru gagal, memakai versi apt."; \
    fi; \
    rm -rf /tmp/sf.tar /tmp/stockfish

WORKDIR /app
COPY server.py /app/server.py

ENV HOST=0.0.0.0
ENV PORT=8765
ENV MAX_DEPTH=30
ENV MOVETIME_MS=1500
ENV ENGINE_THREADS=2
ENV ENGINE_HASH_MB=256
ENV ENGINE_MULTIPV=3
ENV CACHE_MAX=500

EXPOSE 8765
CMD ["python", "-u", "server.py"]

# Tidak ada paket Python pihak ketiga. Cukup library standar dan Stockfish.
# Variabel yang diatur di Railway (Variables): API_KEY (wajib), ENGINE_THREADS (samakan dengan vCPU paketmu),
# MOVETIME_MS (naik = lebih kuat, turun = lebih cepat).
