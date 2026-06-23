#!/bin/bash
# Simple development server for testing the GP Inference web application
# Automatically finds an available port starting from 8000

echo "Starting development server..."

# Find an available port
PORT=8000
MAX_PORT=8010

while [ $PORT -le $MAX_PORT ]; do
  # Check if port is in use
  if ! lsof -i :$PORT >/dev/null 2>&1 && ! netstat -tuln 2>/dev/null | grep -q ":$PORT "; then
    break
  fi
  PORT=$((PORT + 1))
done

if [ $PORT -gt $MAX_PORT ]; then
  echo "Error: No available ports found between 8000-$MAX_PORT"
  exit 1
fi

echo "Open http://localhost:$PORT in your browser"
echo "Press Ctrl+C to stop the server"
echo ""

python3 -m http.server $PORT
