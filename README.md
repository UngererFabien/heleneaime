# heleneaime

A heartbeat, a date, and a scan made of our photos.

## Add the real files

Put these in `originals/` (git ignores this folder, so the raw files stay on this machine):

- `echo.jpg`: the scan (png and heic work too)
- `heartbeat.m4a`: the recording (mp3 and wav work too)
- `secrets.json`: `word` (the end of the link, after `#`), `date` (ddmmyy) and `salt`. Keep a copy of it.
- `photos/`: all the photos, and `centre/`: the ones to place around the middle.
- `selection.json`: which photos to use, and the one or two the reveal starts on.

Then:

```sh
python3 -m venv .venv && .venv/bin/pip install -r tools/requirements.txt   # first time only
.venv/bin/python tools/build.py                       # add --crop 0.1 0.1 0.9 0.85 to trim the scan
python3 -m http.server 8000 -d docs                   # then open http://localhost:8000
```

`tools/build.py --demo` builds with invented stand-ins. Text is in `docs/config.js`.
After changing the word or the date, build again.

## Publish

Commit and push `docs/`, then in GitHub: Settings > Pages > Deploy from a branch > `main` and `/docs`.
The photos and scan are encrypted (AES-GCM). Opening them takes both the word in the link and the date.
Never write either of them in this repository. The heartbeat recording is not encrypted.
