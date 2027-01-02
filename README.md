# Trace

**Find out where, when and how a photo, video or sound was made.** A free Windows program for OSINT practice and open source
research. Your files stay on your PC. English and Arabic.

**[Website](https://traceosint.app)** · **[Download for Windows](https://github.com/J9ZB/trace/releases/latest)** · **[Instagram](https://www.instagram.com/traceosint.app/)**

[![For Windows](docs/pictures/badge-windows.svg)](https://github.com/J9ZB/trace/releases/latest)
[![Tests](https://github.com/J9ZB/trace/actions/workflows/tests.yml/badge.svg)](https://github.com/J9ZB/trace/actions/workflows/tests.yml)
[![Licence](docs/pictures/badge-licence.svg)](LICENSE)

![Trace names a country from the words on a road sign, follows the sun over the Eiffel Tower and turns the mountains around Zermatt](docs/pictures/demo.gif)

## What you can do with it

| | |
| --- | --- |
| **Which country is it?** Tick languages, money, road signs, plugs and more. Every country gets a percentage, and Trace says what to look for next. | ![Country finder](docs/pictures/where.png) |
| **Look closer.** Zoom, sharpen, flatten a reflection, check for editing, read any frame of a video. | ![Viewer](docs/pictures/viewer.png) |
| **Compare the hills.** Trace draws the skyline from any place on earth and compares it with your photo. | ![Terrain](docs/pictures/terrain.png) |
| **Read a shadow.** Get the time, the date or the possible places from the sun. | ![Sun and shadow](docs/pictures/sun.png) |
| **Listen with your eyes.** Spectrogram, noise filters, cuts, and the 50 or 60 Hz hum of the mains. | ![Audio](docs/pictures/audio.png) |
| **Make it 3D.** Turn one photo into a 3D model on your own graphics card. The sides you cannot see are guessed. | ![3D model](docs/pictures/model.png) |
| **Look it up.** Type an email, a username, a website, a phone number, a plane or a ship. Trace asks the free public sources for you and puts the answers on one page. | ![Look up](docs/pictures/lookup.png) |
| **Put it together.** Connect photos, posts, places and notes on a board, then make a report. | ![Board](docs/pictures/board.png) |

Also in it:

- Metadata and locations of many files at once, copies and near copies, export to CSV and Google Earth
- Text search in pictures and videos, with phone numbers, web addresses and names picked out
- Cars, people and 78 other kinds of things found in pictures
- Reverse image search with Google Lens, Yandex, Bing and TinEye, for a whole picture or a part
- Satellite map with pins, distances, areas and photos
- Search for things that stand near each other, weather and satellite picture of a past day
- A 3D model from one photo, made on your own graphics card
- Coordinates, checksums, QR codes, mail headers and more, worked out without internet
- A browser that saves pages with date, address and checksum
- A timeline, a report as PDF, and a log of everything that was done
- A practice screen for [Sofia Santos's OSINT exercises](https://gralhix.com/list-of-osint-exercises/) that keeps your clues and checks how far off you were

Results such as "edited", "same place" or "this country" are estimates. Trace shows how it got them and never calls them proof.

## Get it

1. Download `Trace-setup.exe` from the [latest release](../../releases/latest) and open it. Windows may warn you, because
   the program is not signed: *More info*, then *Run anyway*. It installs for you only and needs no administrator.
2. Open Trace from the Start menu. If you would rather not install anything, take `Trace-windows.zip`, unpack it and start `Trace.exe`.
3. Trace offers a two minute tour, and says which free helper programs are missing (ExifTool, FFmpeg, Tesseract).

You need Windows 10 or 11. For 3D models you also need a graphics card with about 3 GB of free memory (5 GB for
the detailed setting; NVIDIA is the one it was tested on) and a download of about 7 GB, which Trace offers the first time you press **Make 3D**. Nothing else needs a graphics card.

To check the download, run `Get-FileHash Trace-setup.exe` and compare it with the SHA-256 next to the file on the release page.

## Your data

There is no account and no tracking. Files you add are copied into `Documents\Trace Cases` and the copies are never changed.
Trace only goes online for things that need it, such as maps, web pages and reverse search. The full list is in the program under
**Help → Privacy**.

Use it for things you are allowed to look at. Trace does not collect accounts or posts automatically and has no face recognition.

## Build it yourself

You need Python 3.12, Node 20 or newer and Git. `.\scripts\check-prereqs.ps1` says what is missing.

```powershell
.\scripts\dev.ps1           # run it from the source, on http://localhost:5173
.\scripts\test.ps1 -E2E     # all tests
.\scripts\build.ps1         # makes dist\Trace\Trace.exe, about 5 minutes
.\scripts\test-build.ps1    # tries that program with an empty user folder
.\scripts\build-setup.ps1   # makes Trace-setup.exe and Trace-windows.zip from it
```

Python 3.12, FastAPI and SQLite behind; React, TypeScript, MapLibre and three.js in front; one window through pywebview.

I planned and directed Trace and built it with the help of AI tools. The test files are made by a script, so there are no real people's
photos in this repository. How the country finder was measured is in
[docs/COUNTRY-STUDY.md](docs/COUNTRY-STUDY.md).

## Help and ideas

Something broken, or something missing? [Open an issue](https://github.com/J9ZB/trace/issues/new/choose). If you want to change the code,
read [CONTRIBUTING.md](CONTRIBUTING.md). What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

## Licence

[GNU AGPL 3.0](LICENSE). What Trace is made of, and the licences of those parts: [THIRD_PARTY.md](THIRD_PARTY.md).
