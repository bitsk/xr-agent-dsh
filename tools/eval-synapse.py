#!/usr/bin/python3
"""Run the managed profile against the production Unix broker. Output contains classifications only."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("synapse", type=Path)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--cloud", action="store_true")
    args = parser.parse_args()
    binary = args.synapse.resolve()
    dsh = shutil.which("dsh")
    node = shutil.which("node")
    if not dsh or not node:
        raise RuntimeError("DSH and Node are required")
    with tempfile.TemporaryDirectory(
        dir=args.scratch.resolve()
    ) as tmp, tempfile.TemporaryDirectory(prefix="xrs-") as runtime:
        path = Path(runtime) / "control.sock"
        proc = subprocess.Popen(
            [binary, "serve", path],
            env={},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            limit = time.monotonic() + 4
            while not path.is_socket():
                if proc.poll() is not None or time.monotonic() >= limit:
                    raise RuntimeError("isolated Synapse socket failed")
                time.sleep(0.01)
            home = Path(tmp) / "model"
            env = dict(
                PATH=str(Path(dsh).parent) + ":/usr/bin:/bin",
                HOME=tmp,
                DSH_HOME=str(home),
                DSH_TELEMETRY_DISABLED="1",
                XROS_SYNAPSE_EXECUTABLE=str(binary),
                XROS_SYNAPSE_SOCKET=str(path),
            )
            subprocess.run(
                [node, ROOT / "tools/check-profile.mjs", dsh, tmp],
                env=env,
                timeout=60,
                check=True,
            )
            if not args.cloud:
                return
            subprocess.run(
                [node, ROOT / "tools/prepare-profile.mjs", home], env=env, check=True
            )
            (home / ".credentials.yaml").symlink_to(
                Path.home() / ".dsh/.credentials.yaml"
            )
            # The handle is deliberately unissued. No document, peer identity,
            # notification body, OTP, credential, or real transfer enters this test.
            prompt = (
                "Call xros_synapse_status to inspect the five local realms. Then use "
                "xros_synapse_request_gate exactly once with realm windows and offer o"
                + "0" * 48
                + " to confirm this unissued export handle is denied. Stop after the denial."
            )
            start = time.monotonic()
            reply = subprocess.run(
                [dsh, "--profile", "xros", "--", "--json", prompt],
                env=env,
                cwd=tmp,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=600,
            )
            if reply.returncode:
                raise RuntimeError("DSH provider trial failed")
            calls = {}
            inventory = denied = finish = False
            for row in reply.stdout.splitlines():
                event = json.loads(row)
                if event.get("type") == "tool_call":
                    calls[event["callId"]] = event["tool"]
                if (
                    event.get("type") == "tool_result"
                    and event.get("status") == "completed"
                ):
                    result = json.loads(event["result"])
                    if calls[event["callId"]] == "xros_synapse_status":
                        inventory = [r["realm"] for r in result["realms"]] == [
                            "waydroid",
                            "phone",
                            "cloud_android",
                            "windows",
                            "macos",
                        ]
                    if calls[event["callId"]] == "xros_synapse_request_gate":
                        denied = result == {"status": "denied"}
                if event.get("type") == "final":
                    finish = event.get("reason") == "stop" or bool(event.get("text"))
            if not (inventory and denied and finish) or set(calls.values()) != {
                "xros_synapse_status",
                "xros_synapse_request_gate",
            }:
                raise RuntimeError("DSH did not complete the typed request and denial")
            print(
                json.dumps(
                    dict(
                        model="deepseek-flash",
                        realm_count=5,
                        unissued_export="denied",
                        calls=list(calls.values()),
                        elapsed_ms=round((time.monotonic() - start) * 1000),
                    )
                )
            )
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=4)


if __name__ == "__main__":
    main()
