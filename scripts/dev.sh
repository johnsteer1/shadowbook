#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="/tmp/shadowbook-dev"
API_PID_FILE="$STATE_DIR/api.pid"
WEB_PID_FILE="$STATE_DIR/web.pid"
API_LOG="$STATE_DIR/api.log"
WEB_LOG="$STATE_DIR/web.log"

API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-3000}"

mkdir -p "$STATE_DIR"

usage() {
  cat <<EOF
Usage: ./scripts/dev.sh [command] [options]

Commands:
  up | start      Start local API (:$API_PORT) and Web (:$WEB_PORT) in background (default)
  down | stop     Stop local API and Web servers
  restart         Restart both servers
  status          Show running status and URLs
  logs            Tail API and Web logs (Ctrl+C exits without stopping servers)

Options:
  --prod          Run Next.js production server (pnpm start) instead of pnpm dev
EOF
}

is_pid_running() {
  local pid_file="$1"
  [[ -f "$pid_file" ]] || return 1
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

kill_tree_and_port() {
  local pid_file="$1"
  local port="$2"

  if [[ -f "$pid_file" ]]; then
    local pid
    pid="$(cat "$pid_file" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
    rm -f "$pid_file"
  fi

  local port_pids
  port_pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$port_pids" ]]; then
    echo "$port_pids" | xargs kill 2>/dev/null || true
    sleep 0.5
    port_pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$port_pids" ]]; then
      echo "$port_pids" | xargs kill -9 2>/dev/null || true
    fi
  fi
}

cmd_down() {
  echo "Stopping Shadowbook local servers..."
  kill_tree_and_port "$API_PID_FILE" "$API_PORT"
  kill_tree_and_port "$WEB_PID_FILE" "$WEB_PORT"
  echo "Stopped."
}

cmd_status() {
  local api_up="stopped"
  local web_up="stopped"

  if lsof -tiTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    api_up="running (http://127.0.0.1:$API_PORT)"
  fi
  if lsof -tiTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    web_up="running (http://localhost:$WEB_PORT)"
  fi

  echo "API: $api_up"
  echo "Web: $web_up"
  echo "Logs: $API_LOG | $WEB_LOG"
}

cmd_logs() {
  touch "$API_LOG" "$WEB_LOG"
  echo "Tailing logs (Ctrl+C to exit; servers stay running)..."
  tail -n 40 -f "$API_LOG" "$WEB_LOG"
}

cmd_up() {
  local mode="${1:-dev}"
  local env_file="$ROOT_DIR/.env.local"
  if [[ ! -f "$env_file" ]]; then
    env_file="$ROOT_DIR/.env.example"
    echo "Warning: .env.local not found; falling back to .env.example" >&2
  fi

  # Clean up any stale listeners first
  if lsof -tiTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1 || lsof -tiTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Restarting existing listeners on ports $API_PORT/$WEB_PORT..."
    cmd_down >/dev/null
  fi

  : > "$API_LOG"
  : > "$WEB_LOG"

  echo "Starting API on http://127.0.0.1:$API_PORT ..."
  (
    cd "$ROOT_DIR/apps/api"
    set -a
    # shellcheck disable=SC1090
    source "$env_file"
    set +a
    nohup uv run uvicorn shadowbook.main:app --reload --host 127.0.0.1 --port "$API_PORT" >"$API_LOG" 2>&1 </dev/null &
    echo $! > "$API_PID_FILE"
  )

  echo "Starting Web ($mode) on http://localhost:$WEB_PORT ..."
  (
    cd "$ROOT_DIR/apps/web"
    export API_INTERNAL_URL="http://127.0.0.1:$API_PORT"
    export PORT="$WEB_PORT"
    if [[ "$mode" == "prod" ]]; then
      nohup ./node_modules/.bin/next start --port "$WEB_PORT" >"$WEB_LOG" 2>&1 </dev/null &
    else
      nohup ./node_modules/.bin/next dev --port "$WEB_PORT" >"$WEB_LOG" 2>&1 </dev/null &
    fi
    echo $! > "$WEB_PID_FILE"
  )

  printf "Waiting for servers to be ready"
  local ready=0
  for _ in $(seq 1 40); do
    if curl -sf "http://127.0.0.1:$API_PORT/api/health" >/dev/null 2>&1 \
      && curl -sf "http://127.0.0.1:$WEB_PORT/" >/dev/null 2>&1; then
      ready=1
      break
    fi
    printf "."
    sleep 0.5
  done
  echo ""

  if [[ "$ready" -ne 1 ]]; then
    echo "ERROR: Servers did not become ready in time. Check logs:" >&2
    echo "  tail -n 50 $API_LOG $WEB_LOG" >&2
    exit 1
  fi

  echo "Shadowbook is ready:"
  echo "  Web:  http://localhost:$WEB_PORT"
  echo "  API:  http://127.0.0.1:$API_PORT/docs"
  echo "  Logs: ./scripts/dev.sh logs"
  echo "  Stop: ./scripts/dev.sh down"
}

CMD="${1:-up}"
MODE="dev"
if [[ "${2:-}" == "--prod" || "${1:-}" == "--prod" ]]; then
  MODE="prod"
  [[ "$CMD" == "--prod" ]] && CMD="up"
fi

case "$CMD" in
  up|start)
    cmd_up "$MODE"
    ;;
  down|stop)
    cmd_down
    ;;
  restart)
    cmd_down
    cmd_up "$MODE"
    ;;
  status)
    cmd_status
    ;;
  logs)
    cmd_logs
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    echo "Unknown command: $CMD" >&2
    usage
    exit 1
    ;;
esac
