@echo off
rem Repeatable Android bridge Kotlin JVM tests (fixture TLS + unit checks).
rem Usage: android\run-bridge-tests.cmd   (or: npm run test:android-bridge inside voice_bridge)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-bridge-tests.ps1" %*
exit /b %ERRORLEVEL%
