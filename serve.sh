#!/bin/bash
# Simple development server for testing the GP Inference web application
# Serves the current directory on http://localhost:8000

echo "Starting development server..."
echo "Open http://localhost:8000 in your browser"
echo "Press Ctrl+C to stop the server"
echo ""

python3 -m http.server 8000
