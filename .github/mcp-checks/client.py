"""Exercise the local Streamable HTTP fixture with a second SDK and a Draft 7 validator."""
import asyncio
import json
import sys

from httpx import AsyncClient
from jsonschema import Draft7Validator
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

DOMAINS = {
    "comments": {"comments"},
    "source": {None, "source"},
    "combined": {None, "source", "comments", "all"},
}


async def search(client, schema, args, expected, *, denied=False):
    accepted = Draft7Validator(schema).is_valid(args)
    result = await client.call_tool("search", args)
    assert accepted == expected == (not result.isError), (args, result.content)
    if accepted:
        assert result.structuredContent == json.loads(result.content[0].text)
        return result.structuredContent["matches"][0]
    if denied:
        assert result.structuredContent["error"] == "access-denied"


async def check(client, profile):
    info = await client.initialize()
    await client.send_ping()
    listing = await client.list_tools()
    schemas = {tool.name: tool.inputSchema for tool in listing.tools}
    assert len(schemas) == len(listing.tools)
    for schema in schemas.values():
        Draft7Validator.check_schema(schema)
    assert ("get_overview" in schemas) == ("get_overview" in info.instructions)
    if profile == "mcp":
        assert len(schemas) >= 38
        continued = {"projectId": "sample", "after": "Résumé", "includeFolders": True}
        workspace = Draft7Validator(schemas["list_workspace_files"])
        assert workspace.is_valid({**continued, "expectedRevision": 7})
        assert not workspace.is_valid(continued)
        for name in ("read", "read_working_draft", "read_workspace_file"):
            args = {"projectId": "sample", "path": "main.tex", "offset": 0, "expectedRevision": 7}
            validator = Draft7Validator(schemas[name])
            assert validator.is_valid(args)
            assert not validator.is_valid({**args, "fromLine": 1})
        return
    if profile == "unicode":
        for symbol in ("𝛼", "🌳"):
            for count in (128, 129, 255, 256, 257):
                query = symbol * count
                hit = await search(client, schemas["search"], {"query": query}, count <= 256)
                if hit:
                    assert hit["from"] == 7
                    assert hit["to"] == 7 + len(query.encode("utf-16-le")) // 2
                    assert query in hit["excerpt"]
        return
    assert ("search" in schemas) == (profile in DOMAINS)
    if profile in DOMAINS:
        for domain in (None, "source", "comments", "all"):
            args = {"query": "orchard 🌳"}
            if domain:
                args["in"] = domain
            allowed = domain in DOMAINS[profile]
            hit = await search(client, schemas["search"], args, allowed, denied=not allowed)
            if hit:
                assert hit["to"] == len(args["query"].encode("utf-16-le")) // 2


async def main(port):
    for profile in ("mcp", "assigned-task", "selected-files", "review", *DOMAINS, "unicode"):
        path = profile if profile in {"mcp", "unicode"} else "profiles/" + profile
        url = f"http://127.0.0.1:{port}/{path}"
        async with AsyncClient(trust_env=False, follow_redirects=False, timeout=8) as local:
            async with streamable_http_client(url, http_client=local) as (rx, tx, _):
                async with ClientSession(rx, tx) as client:
                    await check(client, profile)
    print("Python MCP verified six read profiles, twelve search permissions and ten Unicode queries.")


asyncio.run(main(int(sys.argv[1])))
