#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-3000}"

# Derive an isolated, user-private state directory per checkout + port configuration
_state_key="$(printf '%s:%s:%s' "$ROOT_DIR" "$API_PORT" "$WEB_PORT" | cksum | awk '{print $1}')"
STATE_BASE="${XDG_RUNTIME_DIR:-${HOME}/.cache}/shadowbook-dev"
STATE_DIR="$STATE_BASE/stack-${_state_key}"

ensure_private_dir() {
  local dir="$1"
  if [[ -L "$dir" ]]; then
    echo "ERROR: State directory must not be a symlink: $dir" >&2
    exit 1
  fi
  if [[ -e "$dir" ]]; then
    if [[ ! -d "$dir" || ! -O "$dir" ]]; then
      echo "ERROR: State directory must be a directory owned by the current user: $dir" >&2
      exit 1
    fi
    local perms
    perms="$(stat -f '%Lp' "$dir" 2>/dev/null || stat -c '%a' "$dir" 2>/dev/null || true)"
    if [[ -z "$perms" || "$perms" != "700" ]]; then
      chmod 700 "$dir" 2>/dev/null || {
        echo "ERROR: State directory must not be group/world-writable (mode 700 required): $dir" >&2
        exit 1
      }
    fi
  else
    mkdir -p -m 700 "$dir"
  fi
}

ensure_private_dir "$STATE_BASE"
ensure_private_dir "$STATE_DIR"

API_PID_FILE="$STATE_DIR/api.pid"
WEB_PID_FILE="$STATE_DIR/web.pid"
API_LOG="$STATE_DIR/api.log"
WEB_LOG="$STATE_DIR/web.log"

usage() {
  cat <<EOF
Usage: ./scripts/dev.sh [command] [options]

Commands:
  up | start      Start local API (:$API_PORT) and Web (:$WEB_PORT) in background (default)
  down | stop     Stop managed local API and Web servers
  restart         Restart both servers
  status          Show running status and URLs
  logs            Tail API and Web logs (Ctrl+C exits without stopping servers)

Options:
  --prod          Build and run Next.js production server (next start) instead of next dev
EOF
}

is_pid_running() {
  local pid_file="$1"
  [[ -f "$pid_file" ]] || return 1
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

pid_matches_pattern() {
  local pid="$1"
  local pattern="$2"
  local cmdline
  cmdline="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  [[ -n "$cmdline" && "$cmdline" == *"$pattern"* ]]
}

stop_managed_pid() {
  local pid_file="$1"
  local expected_pattern="$2"

  [[ -f "$pid_file" ]] || return 0
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  rm -f "$pid_file"

  if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi

  if ! pid_matches_pattern "$pid" "$expected_pattern"; then
    echo "Skipping stale PID $pid (no longer matches '$expected_pattern')." >&2
    return 0
  fi

  # Gracefully terminate children first, then the parent process
  pkill -TERM -P "$pid" 2>/dev/null || true
  kill -TERM "$pid" 2>/dev/null || true

  for _ in $(seq 1 10); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.2
  done

  pkill -KILL -P "$pid" 2>/dev/null || true
  kill -KILL "$pid" 2>/dev/null || true
}

port_in_use() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
    return $?
  fi
  curl -sf --connect-timeout 1 --max-time 2 "http://127.0.0.1:$port" >/dev/null 2>&1
}

cmd_down() {
  echo "Stopping Shadowbook local servers..."
  stop_managed_pid "$API_PID_FILE" "uvicorn"
  stop_managed_pid "$WEB_PID_FILE" "next"
  echo "Stopped."
}

cmd_status() {
  local api_up="stopped"
  local web_up="stopped"

  if is_pid_running "$API_PID_FILE" && pid_matches_pattern "$(cat "$API_PID_FILE")" "uvicorn"; then
    api_up="running (http://127.0.0.1:$API_PORT)"
  elif port_in_use "$API_PORT"; then
    api_up="port in use by another process (:$API_PORT)"
  fi

  if is_pid_running "$WEB_PID_FILE" && pid_matches_pattern "$(cat "$WEB_PID_FILE")" "next"; then
    web_up="running (http://localhost:$WEB_PORT)"
  elif port_in_use "$WEB_PORT"; then
    web_up="port in use by another process (:$WEB_PORT)"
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

resolve_env_file() {
  if [[ -f "$ROOT_DIR/.env.local" ]]; then
    echo "$ROOT_DIR/.env.local"
  elif [[ -f "$ROOT_DIR/.env" ]]; then
    echo "$ROOT_DIR/.env"
  else
    echo "Warning: neither .env.local nor .env found; falling back to .env.example" >&2
    echo "$ROOT_DIR/.env.example"
  fi
}

cmd_up() {
  local mode="${1:-dev}"
  local env_file
  env_file="$(resolve_env_file)"

  # Stop any existing managed Shadowbook servers first
  if is_pid_running "$API_PID_FILE" || is_pid_running "$WEB_PID_FILE"; then
    echo "Stopping existing managed Shadowbook servers..."
    cmd_down >/dev/null
  fi

  # Refuse to kill unmanaged processes occupying the configured ports
  if port_in_use "$API_PORT"; then
    echo "ERROR: Port $API_PORT is already in use by an unmanaged process. Free it or set API_PORT." >&2
    exit 1
  fi
  if port_in_use "$WEB_PORT"; then
    echo "ERROR: Port $WEB_PORT is already in use by an unmanaged process. Free it or set WEB_PORT." >&2
    exit 1
  fi

  if [[ "$mode" == "prod" ]]; then
    echo "Building Next.js production bundle..."
    (cd "$ROOT_DIR/apps/web" && pnpm build)
  fi

  : > "$API_LOG"
  : > "$WEB_LOG"

  # Clean up newly launched processes if startup is interrupted before readiness
  trap 'cmd_down >/dev/null 2>&1 || true; exit 130' INT TERM

  echo "Starting API on http://127.0.0.1:$API_PORT ..."
  (
    cd "$ROOT_DIR/apps/api"
    nohup uv run uvicorn shadowbook.main:app --reload --env-file "$env_file" --host 127.0.0.1 --port "$API_PORT" >"$API_LOG" 2>&1 </dev/null &
    echo $! > "$API_PID_FILE"
  )

  echo "Starting Web ($mode) on http://localhost:$WEB_PORT ..."
  (
    cd "$ROOT_DIR/apps/web"
    export API_INTERNAL_URL="http://127.0.0.1:$API_PORT"
    export PORT="$WEB_PORT"
    if [[ "$mode" == "prod" ]]; then
      nohup ./node_modules/.bin/next start --hostname 127.0.0.1 --port "$WEB_PORT" >"$WEB_LOG" 2>&1 </dev/null &
    else
      nohup ./node_modules/.bin/next dev --hostname 127.0.0.1 --port "$WEB_PORT" >"$WEB_LOG" 2>&1 </dev/null &
    fi
    echo $! > "$WEB_PID_FILE"
  )

  printf "Waiting for servers to be ready"
  local ready=0
  local crashed=0
  for _ in $(seq 1 40); do
    if ! is_pid_running "$API_PID_FILE" || ! is_pid_running "$WEB_PID_FILE"; then
      crashed=1
      break
    fi
    if curl -sf --connect-timeout 1 --max-time 2 "http://127.0.0.1:$API_PORT/api/health" >/dev/null 2>&1 \
      && curl -sf --connect-timeout 1 --max-time 2 "http://127.0.0.1:$WEB_PORT/" >/dev/null 2>&1; then
      ready=1
      break
    fi
    printf "."
    sleep 0.5
  done
  echo ""

  if [[ "$ready" -ne 1 ]]; then
    trap - INT TERM
    if [[ "$crashed" -eq 1 ]]; then
      echo "ERROR: A server exited during startup. Stopping remaining processes..." >&2
    else
      echo "ERROR: Servers did not become ready in time. Stopping processes..." >&2
    fi
    cmd_down >/dev/null 2>&1 || true
    echo "Check logs: tail -n 50 $API_LOG $WEB_LOG" >&2
    exit 1
  fi

  trap - INT TERM

  echo "Shadowbook is ready:"
  echo "  Web:  http://localhost:$WEB_PORT"
  echo "  API:  http://127.0.0.1:$API_PORT/docs"
  echo "  Logs: ./scripts/dev.sh logs"
  echo "  Stop: ./scripts/dev.sh down"
}

CMD=""
MODE="dev"
for arg in "$@"; do
  case "$arg" in
    --prod)
      MODE="prod"
      ;;
    up|start|down|stop|restart|status|logs|-h|--help|help)
      if [[ -n "$CMD" ]]; then
        echo "Unexpected extra command: $arg" >&2
        usage
        exit 1
      fi
      CMD="$arg"
      ;;
    *)
      echo "Unknown option or command: $arg" >&2
      usage
      exit 1
      ;;
  esac
done

CMD="${CMD:-up}"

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
esac
