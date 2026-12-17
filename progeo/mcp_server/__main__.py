"""`python -m progeo.mcp_server` - supervisord's "mcp" program
(docker/backend/run-mcp.sh). Exits at once, with 0, unless MCP_ENABLED."""
import os
import sys


def main():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "progeo.settings")
    import django

    django.setup()
    from django.conf import settings

    if not settings.MCP_ENABLED:
        sys.stdout.write("MCP server off (MCP_ENABLED=1 and MCP_TOKEN_SECRET needed) - not started.\n")
        return 0

    import uvicorn

    from progeo.helper.basics import ilog
    from progeo.mcp_server.dispatch import read_only_connections
    from progeo.mcp_server.server import build_app

    read_only_connections()
    ilog(f"MCP server on port {settings.MCP_PORT}, read-only", tag="[MCP]")
    # Behind nginx only (snippets/mcp.conf): X-Forwarded-* of the docker network count.
    uvicorn.run(build_app(), host="0.0.0.0", port=settings.MCP_PORT, proxy_headers=True,
                forwarded_allow_ips="*", log_level="info", access_log=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
