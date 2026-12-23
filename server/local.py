"""Single managed audio engine for the desktop launcher."""
from __future__ import annotations

import asyncio
import logging
import os
import sys

import uvicorn

from . import config
from .app import app
from .runtime import runtime_identity


async def serve(port: int) -> int:
    settings = uvicorn.Config(app, host='127.0.0.1', port=port)
    # Win the port before recovery can touch any job, even on a double-click.
    sock = settings.bind_socket()
    if '--notify-parent' in sys.argv:
        os.write(3, b'bound')
        os.close(3)
    server = uvicorn.Server(settings)
    refreshing = False

    async def watch():
        nonlocal refreshing
        previous = None
        while not server.should_exit:
            await asyncio.sleep(4)
            if not server.started or server.should_exit:
                continue
            try:
                current = await asyncio.to_thread(runtime_identity, config.ROOT)
            except OSError:  # Files may be temporarily absent during a checkout.
                previous = None
                continue
            # Require two identical observations, and drain every queue first.
            if current == previous and current != app.state.runtime and not server.should_exit:
                if app.state.begin_refresh():
                    logging.getLogger('uvicorn.error').info('Coro source updated. Reloading idle engine.')
                    refreshing = server.should_exit = True
            previous = current

    watcher = asyncio.create_task(watch())
    try:
        await server.serve(sockets=[sock])
    finally:
        watcher.cancel()
        await asyncio.gather(watcher, return_exceptions=True)
        sock.close()
    return 75 if refreshing else (0 if server.started else 1)


if __name__ == '__main__':
    raise SystemExit(asyncio.run(serve(int(sys.argv[1]))))
