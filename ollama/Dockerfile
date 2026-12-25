FROM ollama/ollama:latest

RUN set -eu; \
    ollama serve >/tmp/ollama-serve.log 2>&1 & \
    server_pid=$!; \
    trap 'kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true' EXIT; \
    attempt=0; \
    until ollama list >/dev/null 2>&1; do \
      attempt=$((attempt + 1)); \
      if [ "$attempt" -ge 60 ]; then \
        cat /tmp/ollama-serve.log; \
        echo "Ollama did not start during the image build" >&2; \
        exit 1; \
      fi; \
      sleep 1; \
    done; \
    ollama pull qwen3-embedding:latest
