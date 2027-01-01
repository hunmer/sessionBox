"""在标准输入输出上运行 ASGI 应用，不创建网络监听。"""
import asyncio
import base64
import importlib
import json
import os
import sys
from urllib.parse import unquote, urlsplit

output = sys.stdout.buffer
sys.stdout = sys.stderr
sys.path.insert(0, os.getcwd())


def write(event):
    output.write(json.dumps(event).encode() + b"\n")
    output.flush()


async def request(app, msg):
    key = msg["id"]
    url = urlsplit(msg["url"])
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
        "method": msg["method"], "http_version": "1.1", "scheme": "http",
        "path": unquote(url.path), "raw_path": url.path.encode(),
        "query_string": url.query.encode(), "root_path": msg["prefix"],
        "headers": [(k.encode(), v.encode("latin1")) for k, v in msg["headers"]],
        "client": ("127.0.0.1", 0), "server": ("127.0.0.1", msg["port"]),
    }
    body = base64.b64decode(msg["body"])

    async def receive():
        nonlocal body
        if body is None:
            await asyncio.Future()  # 连接断开时由主循环取消任务
        data, body = body, None
        return {"type": "http.request", "body": data, "more_body": False}

    async def send(event):
        if event["type"] == "http.response.start":
            headers = [(k.decode(), v.decode("latin1")) for k, v in event.get("headers", [])]
            write(dict(id=key, status=event["status"], headers=headers))
        elif event["type"] == "http.response.body":
            write(dict(id=key, data=base64.b64encode(event.get("body", b"")).decode(),
                       end=not event.get("more_body")))

    try:
        await app(scope, receive, send)
    except Exception as error:
        print("ASGI request failed", type(error).__name__)
        write(dict(id=key, error=True))


def route_info(app):
    """从 FastAPI 的 OpenAPI 声明提取调试字段，保留未写入文档的路由。"""
    spec = app.openapi()
    schemas = spec.get("components", {}).get("schemas", {})

    def resolve(schema):
        if "anyOf" in schema:
            schema = next((s for s in schema["anyOf"] if s.get("type") != "null"), {})
        return schemas.get(schema.get("$ref", "").split("/")[-1], schema)

    def field(schema):
        schema = resolve(schema)
        result = {k: schema[k] for k in ("description", "default", "example", "enum") if k in schema}
        result["type"] = "file" if schema.get("format") == "binary" else schema.get("type", "string")
        return result

    routes = {}
    for route in app.routes:
        if not hasattr(route, "response_model"):
            continue
        for method in route.methods:
            operation = spec["paths"].get(route.path, {}).get(method.lower(), {})
            params = [{"name": p["name"], "in": p["in"], "required": p.get("required", False),
                       **field(p["schema"])} for p in operation.get("parameters", [])]
            content = operation.get("requestBody", {}).get("content", {})
            body = resolve(next(iter(content.values()), {}).get("schema", {}))
            for name, schema in body.get("properties", {}).items():
                param = field(schema)
                if param["type"] in ("array", "object") and name != "messages":
                    continue
                params.append(dict(param, name=name, required=name in body.get("required", [])))
            routes[method + " " + route.path] = {"description": operation.get("summary"), "params": params}
    return routes


async def main():
    module, name = sys.argv[1].split(":")
    app = getattr(importlib.import_module(module), name)
    if name == "create_app":
        app = app(api_key=os.getenv("DOUBAO_API_KEY") or None,
                  rpm_limit=float(os.getenv("DOUBAO_RPM_LIMIT", "20")))
    tasks = {}
    async with app.router.lifespan_context(app):
        write({"routes": route_info(app)})
        while line := await asyncio.to_thread(sys.stdin.buffer.readline):
            msg = json.loads(line)
            key = msg["id"]
            if msg.get("cancel"):
                if key in tasks:
                    tasks[key].cancel()
                continue
            task = tasks[key] = asyncio.create_task(request(app, msg))
            task.add_done_callback(lambda _, k=key: tasks.pop(k, None))
        for task in tasks.values():
            task.cancel()


asyncio.run(main())
