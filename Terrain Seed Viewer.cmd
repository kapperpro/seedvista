@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
start "Terrain Seed Viewer" /min cmd /c "node start.mjs || pause"
