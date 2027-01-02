# What Trace is made of

Trace itself is under the [GNU AGPL 3.0](LICENSE). It has to be, because the object finder it includes (YOLO11 by Ultralytics) is.
Anyone may use, change and share Trace. Whoever shares a changed version, or offers it to others over a network, has to publish the
source of that version under the same licence.

## Inside the program

| Part | What for | Licence |
| --- | --- | --- |
| YOLO11n by Ultralytics | finding objects in pictures | AGPL-3.0 |
| Tesseract language data (tessdata) | reading text | Apache-2.0 |
| ONNX Runtime | running YOLO | MIT |
| OpenCV, NumPy, SciPy, Pillow, PyWavelets, ImageHash | pictures and sound | Apache-2.0, BSD, MIT-CMU, MIT |
| pillow-heif (with libheif, libde265 and x265) | HEIC photos | BSD-3-Clause, LGPL-3.0, GPL-2.0-or-later |
| FastAPI, Starlette, Uvicorn, SQLAlchemy, SQLModel, Alembic, Pydantic | server and database | MIT, BSD |
| Playwright for Python | Trace's browser | Apache-2.0 |
| pywebview, pythonnet | the window | BSD-3-Clause, MIT |
| Inno Setup | the setup file | Inno Setup License |
| phonenumbers | phone numbers | Apache-2.0 |
| py3langid | which language a text is in | BSD-3-Clause |
| PyExifTool | talking to ExifTool | GPL-3.0-or-later or BSD |
| React, Radix, TanStack Query, Zustand, React Flow, three.js, React Three Fiber | screens | MIT |
| MapLibre GL, d3-geo, topojson, world-atlas | maps | BSD-3-Clause, ISC |
| Lucide | icons | ISC |
| Big Shoulders, IBM Plex, Changa | fonts | OFL-1.1 |

## Programs you install yourself

ExifTool, FFmpeg and Tesseract are not part of Trace. It uses them when they are on the PC. Each has its own licence.

## Downloaded when you set up the 3D maker

| Part | What for | Licence |
| --- | --- | --- |
| trellis.cpp and TRELLIS.2 (Microsoft) | shape and colours from a photo | MIT |
| DINOv3 (Meta) | how the maker looks at the photo | DINOv3 License: read it before commercial use |
| BiRefNet | cutting the object out of the photo | MIT |
| gltfpack (meshoptimizer) | fewer triangles | MIT |

## Data

| Source | What for | Terms |
| --- | --- | --- |
| OpenStreetMap, OpenFreeMap, Nominatim, Overpass | maps, place names, things near each other | ODbL, © OpenStreetMap contributors. The public servers are for light, personal use |
| Esri World Imagery | satellite pictures | Esri's terms; the source is shown on the map |
| Terrain Tiles on AWS | heights | several sources, listed by the Terrain Tiles project |
| NASA GIBS and NASA POWER | satellite picture of a day, weather | free to use, with credit |
| WhatsMyName by Micah Hoffman (WebBreacher) | where a username can be checked, fetched when you use it | CC BY-SA 4.0 |
| Free public services under **Look up** | answers about an email, website, IP address and so on | each has its own terms and limits; the program names and links the source next to every answer |
| Unicode CLDR, Wikidata, Wikipedia | facts about countries | Unicode License, CC0, CC BY-SA 4.0 |

The exercises of Sofia Santos (gralhix.com) are not part of Trace. The practice screen only opens her pages. Trace is not connected to her.
