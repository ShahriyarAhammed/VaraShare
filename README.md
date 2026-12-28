# VaraShare — Ride Sharing Web App

FastAPI + PostgreSQL backend, Leaflet (OpenStreetMap) frontend.

## Run

```bash
docker compose up -d  ;               # PostgreSQL
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env                 # edit SECRET_KEY
uvicorn app.main:app --reload
```

Open http://localhost:8000 (API docs: http://localhost:8000/docs).

> Voice calls use WebRTC and require `localhost` or HTTPS for microphone access.

## Install on mobile

**Option A — PWA (no build):** run the server with `--host 0.0.0.0`, open `http://<PC-IP>:8000` in Chrome on the phone → menu → *Add to Home screen*.

**Option B — APK (needs JDK 21 + Android SDK):**

```bash
sudo pacman -S jdk21-openjdk android-tools   # plus Android SDK (e.g. android-studio from AUR)
export ANDROID_HOME=~/Android/Sdk
cd mobile
npm install
npx cap add android          # first time only
# add <uses-permission android:name="android.permission.RECORD_AUDIO"/> and
# MODIFY_AUDIO_SETTINGS to android/app/src/main/AndroidManifest.xml
npm run apk                  # -> mobile/VaraShare.apk
```

In the app, enter the server URL (e.g. `http://192.168.0.10:8000`) on the login screen.
