# Backend image – security notes

How the backend base image (`docker/backend-base/Dockerfile`) was chosen and
hardened, what Docker Scout still reports, and how to keep it clean.

## Result (Docker Scout, 2026-11-14)

> These numbers are for the Python 3.13 base (`v2.0.0`). The base has since moved to
> `backend-base-py3.15-alpine3.24-v3.0.0` (see the header of `docker/backend-base/Dockerfile`)
> and was not re-scanned for this page. The hardening below still applies.

| Image | Critical | High | Medium | Low |
|---|---|---|---|---|
| Old base `backend-base-py3.13.7-alpine3.21-v1.0.1` | 10 | 36 | 60 | 15 |
| **New backend image** (base `backend-base-py3.13-alpine3.24-v2.0.0`) | **0** | **14** | 15 | 10 |

Check it yourself:

```
docker scout quickview <image>
docker scout cves --only-severity critical,high --format only-packages <image>
```

## Candidates compared

All built as complete backend images (real `requirements.txt`, the runtime
packages below, compilers only in a build stage) and smoke-tested: Python
imports, ffmpeg H.264 encode, `pg_dump` 17, gpg, Tesseract `deu`,
supervisord, cron.

| Candidate | Size | C | H | Verdict |
|---|---|---|---|---|
| **Alpine 3.24** (`python:3.13-alpine3.24`) | 963 MB | 0 | 14 | **chosen** – current packages, ffmpeg 8.1, Postgres 17.12 |
| Alpine 3.23 | 962 MB | 0 | 18 | one release behind (ffmpeg 8.0, older sqlite) |
| Debian 13 slim (`python:3.13-slim`) | 1438 MB | 0 | 59 | Debian's Postgres 17 client alone: 38 high, krb5: 6 |
| Docker Hardened Image, Debian (`dhi.io/python:3.13-dev`) | 1501 MB | 0 | 54 | hardens Python, but ffmpeg/Postgres/… still come from Debian |
| Docker Hardened Image, Alpine 3.22 | 1102 MB | 0 | 19 | older Alpine (sqlite, ffmpeg 6.1), binutils in the dev variant |
| Wolfi (`cgr.dev/chainguard/wolfi-base` + `python-3.13`) | 1077 MB | 0 | 20 | ffmpeg & co. clean, but its `postgresql-17-client` is stuck at 17.10 (19 high, fixed in 17.11); gpg/crond packaged differently |

The bare base images look much better (DHI: 0/0, Chainguard: 0/0) – but the
backend needs ffmpeg, the Postgres client, gnupg and Tesseract, and those
decide the result. Chainguard's free `python` image is `latest` only
(Python 3.15 at the time) – not usable with our pinned requirements.

**Worth re-checking:** Wolfi as soon as its `postgresql-17-client` catches up
(or the database moves to Postgres 18 – `postgresql-18-client` is current
there): it would then be close to zero.

## Hardening

- **Only runtime packages** in the base: bash, ca-certificates, dcron,
  ffmpeg, gnupg, iputils-ping, postgresql17-client, tesseract (+ `deu`).
  Gone: gcc/g++/make/automake/build-base, git, curl, wget, perl, nano,
  rsync, lsb-release, geos/proj (unused), libpq-dev.
  curl alone had 6 critical + 12 high, perl 2 critical.
- **Multi-stage build** (`docker/backend/Dockerfile`): the compilers are
  installed in the `build` stage only; the image that runs gets the finished
  venv. opencv-python-headless has no wheel for musl on PyPI (~30 min to
  compile): it is pre-built once into a wheels image
  (`--target wheels`, tag `backend-wheels-…-opencv<version>`) that the build
  stage copies; a BuildKit cache keeps the other pip downloads between builds.
- **No pip in the running image** – neither the system pip nor the venv's.
  Their bundled urllib3/msgpack/pkg_resources were 6 high findings, and
  nothing installs packages at runtime.
- **supervisord from pip** (`requirements.txt`) instead of the Alpine
  package: Scout matched CVE-2023-27482 (CVSS 10) to Alpine's `supervisor` –
  that CVE is about the *Home Assistant* Supervisor, a false positive, but it
  disappears with the pip package anyway.
- **`apk upgrade`** at build time, `--pull` when building: every rebuild
  takes the fixes Alpine published in the meantime.
- **wait-for-it.sh in the repo** (pinned upstream commit) instead of
  downloading the master branch at every build.

## What is left (14 high) – and why that is acceptable

| Package | High | Fix available | Note |
|---|---|---|---|
| ffmpeg 8.1.3 | 6 | 4 upstream | not yet packaged by Alpine 3.24 |
| cjson, libsndfile, libvpx, libxml2 | 6 | libvpx upstream | libraries pulled in by Alpine's ffmpeg |
| musl 1.2.6 | 1 | upstream | Alpine's C library |
| sqlite 3.53.4 | 1 | – | Python's `sqlite3` module; the app uses Postgres |

- 12 of the 14 come with **ffmpeg**. It only ever *encodes* PNG frames the
  backend rendered itself into H.264 (`helper/heatmap_video.py`); it never
  decodes media from users. The codec/demuxer bugs these CVEs describe
  need a crafted input file – there is none.
- 6 are already fixed upstream and arrive with the next rebuild once Alpine
  ships them (no code change needed).
- Not hidden by tricks: a static or self-compiled ffmpeg would make Scout
  report fewer findings without fixing anything, so the distribution
  package stays.

## Keeping it clean

1. Rebuild the base **regularly** (e.g. monthly, and after critical
   advisories) – same tag scheme, bump the version:
   ```
   docker build --pull --platform linux/amd64 -f docker/backend-base/Dockerfile \
     -t progeomonitoring/detection-docker-setup:backend-base-py3.15-alpine3.24-vX.Y.Z docker/backend-base
   docker push progeomonitoring/detection-docker-setup:backend-base-py3.15-alpine3.24-vX.Y.Z
   ```
   then bump `BASE_IMAGE` in `docker/backend/Dockerfile`. When the Python /
   Alpine version or `opencv-python-headless` in `requirements.txt` changes,
   also build the wheels image (`--target wheels`, see the Dockerfile's
   header, `OPENCV_VERSION`) and bump `WHEELS_IMAGE` - otherwise the backend
   build still works, but compiles opencv again.
2. Scan before pushing: `docker scout cves --only-severity critical,high <image>`.
3. Move to the next Alpine release when `python:3.15-alpine` does
   (`docker scout recommendations <image>` tells).
