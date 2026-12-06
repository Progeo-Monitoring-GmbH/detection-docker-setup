# progeo-cad_factory: reads the measure points of a DWG/DXF plan and renders
# plan PDFs as Lageplan PNG (docker/cad_factory/cad_reader.py). DWG with
# ezdwg - no conversion to DXF -, PDF with PyMuPDF.
#
# The package versions come from requirements-cad-test.txt (also used by the
# CAD reader tests in CI, kept current by Dependabot) - none are pinned here.
#
# ezdwg is built from its sdist with ezdwg-r2004-long-offsets.patch: its
# decompressor misreads back-references beyond 32 KiB, so it can't open DWGs
# with ~2200+ pages (e.g. the 31 MB Data Center plans) - drop the patch (and
# install the ezdwg wheel from PyPI) once ezdwg fixes that (still needed in 0.22.0).
#
# Python version: keep it in step with CAD_PYTHON_VERSION in
# .github/workflows/ci.yml (.github/dependabot.yml only proposes patch releases here).
FROM python:3.15.2-slim-trixie AS ezdwg-wheel
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH="/usr/local/cargo/bin:${PATH}"
COPY --from=rust:1.100.1-slim-trixie /usr/local/rustup /usr/local/rustup
COPY --from=rust:1.100.1-slim-trixie /usr/local/cargo /usr/local/cargo
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev patch \
    && rm -rf /var/lib/apt/lists/*
COPY ./requirements-cad-test.txt /tmp/requirements-cad.txt
COPY ./docker/cad_factory/ezdwg-r2004-long-offsets.patch /tmp/ezdwg.patch
# The sdist is fetched directly (hash-checked): `pip download` would build its metadata first.
RUN python -c "import hashlib, json, re, urllib.request; \
version = re.search(r'^ezdwg==(\S+)', open('/tmp/requirements-cad.txt').read(), re.M).group(1); \
release = json.load(urllib.request.urlopen(f'https://pypi.org/pypi/ezdwg/{version}/json')); \
sdist = next(f for f in release['urls'] if f['packagetype'] == 'sdist'); \
data = urllib.request.urlopen(sdist['url']).read(); \
assert hashlib.sha256(data).hexdigest() == sdist['digests']['sha256'], 'sdist hash mismatch'; \
open('/tmp/ezdwg.tar.gz', 'wb').write(data)" \
    && mkdir /tmp/ezdwg \
    && tar -xzf /tmp/ezdwg.tar.gz -C /tmp/ezdwg --strip-components=1 \
    && sed -i 's/\r$//' /tmp/ezdwg.patch \
    && patch -d /tmp/ezdwg -p1 < /tmp/ezdwg.patch \
    && pip wheel --no-deps -w /wheels /tmp/ezdwg

FROM python:3.15.2-slim-trixie

# The container runs as DOCKER_UID:DOCKER_GID without a home directory, so
# ezdxf couldn't write its font cache to ~/.cache/ezdxf ("Cannot create cache
# home directory: '/.cache/ezdxf'") and rebuilt it on every run. It is built
# once here instead. Unbuffered output: the backend streams the log live.
ENV HOME=/tmp \
    XDG_CACHE_HOME=/opt/cache \
    PYTHONUNBUFFERED=1

# pymupdf with --no-deps (see requirements-cad-test.txt): since 2.0 it pulls
# in pymupdf4llm/pymupdf-layout and with them onnxruntime, which has no
# Python 3.15 wheel - only for its ML layout analyzer, which klemmliste.py
# turns off. The check runs find_tables as klemmliste.py does: on a missing
# module it only prints the error and returns None - the Klemmliste import
# would find no table at all.
COPY --from=ezdwg-wheel /wheels /tmp/wheels
COPY ./requirements-cad-test.txt /tmp/requirements-cad.txt
RUN pip install --no-cache-dir /tmp/wheels/*.whl \
        $(grep -E '^[a-z]' /tmp/requirements-cad.txt | grep -v -E '^(ezdwg|pymupdf)=' | tr -d '\r') \
    && pip install --no-cache-dir --no-deps $(grep '^pymupdf=' /tmp/requirements-cad.txt | tr -d '\r') \
    && rm -rf /tmp/wheels /tmp/requirements-cad.txt \
    && python -c "import ezdwg, ezdxf, pymupdf; \
assert pymupdf.open().new_page().find_tables(use_layout=False) is not None, 'pymupdf find_tables fails'; \
print('ezdxf', ezdxf.__version__, '- pymupdf', pymupdf.VersionBind)" \
    && python -c "from ezdxf.fonts import fonts; fonts.build_system_font_cache()" \
    && chmod -R a+rwX /opt/cache

WORKDIR /workspace
COPY ./docker/cad_factory/cad_reader.py /usr/local/bin/cad_reader.py
# The Klemmliste reader (cad_reader.py --klemmliste) - next to it, so the import finds it.
COPY ./docker/cad_factory/klemmliste.py /usr/local/bin/klemmliste.py

ENTRYPOINT ["python", "/usr/local/bin/cad_reader.py"]
