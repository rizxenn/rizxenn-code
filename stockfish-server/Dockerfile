FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends stockfish \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server.py /app/server.py

ENV HOST=0.0.0.0
ENV PORT=8765
ENV STOCKFISH_PATH=/usr/games/stockfish
ENV MAX_DEPTH=30
ENV ENGINE_THREADS=2
ENV ENGINE_HASH_MB=256

EXPOSE 8765
CMD ["python", "-u", "server.py"]
