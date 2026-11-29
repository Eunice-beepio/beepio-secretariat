#!/usr/bin/env python3
"""Pre-deploy check: can we publish + read back a NIP-78 style event on the public relays?

Verifies the exact event shape the web app uses (kind 30078, unique d tag, t tag = room)
so the browser experience is de-risked before GitHub Pages is live.
"""
import hashlib, json, os, sys, time, uuid
import websocket
from coincurve import PrivateKey, PublicKeyXOnly

RELAYS = [
    "wss://relay.damus.io",
    "wss://nos.lol",
    "wss://relay.primal.net",
    "wss://relay.nostr.band",
    "wss://offchain.pub",
]
ROOM = "beepio-secretariat-20261129"


def b32(b: bytes) -> str:
    return b.hex()


def make_event(sk: PrivateKey, kind: int, tags, content: str) -> dict:
    pub = sk.public_key.format(compressed=True)[1:].hex()  # x-only pubkey
    created_at = int(time.time())
    ser = json.dumps([0, pub, created_at, kind, tags, content], separators=(",", ":"), ensure_ascii=False)
    eid = hashlib.sha256(ser.encode()).hexdigest()
    sig = sk.sign_schnorr(bytes.fromhex(eid))
    return {
        "id": eid,
        "pubkey": pub,
        "created_at": created_at,
        "kind": kind,
        "tags": tags,
        "content": content,
        "sig": sig.hex(),
    }


def connect(url, timeout=15):
    return websocket.create_connection(url, timeout=timeout, header=["User-Agent: beepio-secretariat-check"])


def publish(url, ev):
    ws = connect(url)
    ws.send(json.dumps(["EVENT", ev]))
    deadline = time.time() + 12
    out = None
    while time.time() < deadline:
        try:
            raw = ws.recv()
        except Exception as e:
            out = f"recv-error: {e}"
            break
        msg = json.loads(raw)
        if msg[0] == "OK" and msg[1] == ev["id"]:
            out = f"OK {msg[2]} {msg[3] if len(msg) > 3 else ''}"
            break
        if msg[0] == "NOTICE":
            out = f"NOTICE {msg[1]}"
    try:
        ws.close()
    except Exception:
        pass
    return out


def read_back(url, ev, timeout=20):
    ws = connect(url)
    sub = "sub" + uuid.uuid4().hex[:8]
    ws.send(json.dumps(["REQ", sub, {"ids": [ev["id"]]}]))
    deadline = time.time() + timeout
    found = False
    while time.time() < deadline:
        try:
            raw = ws.recv()
        except Exception:
            break
        msg = json.loads(raw)
        if msg[0] == "EVENT" and msg[2]["id"] == ev["id"]:
            found = True
        elif msg[0] == "EOSE":
            break
    try:
        ws.send(json.dumps(["CLOSE", sub]))
        ws.close()
    except Exception:
        pass
    return found


def main():
    sk = PrivateKey()
    payload = {"v": 1, "room": ROOM, "type": "msg", "id": uuid.uuid4().hex,
               "author": {"name": "연결 점검", "kind": "system"}, "text": "pre-deploy relay check", "ts": int(time.time() * 1000)}
    tags = [["d", f"{ROOM}:{payload['id']}"], ["t", ROOM], ["client", "beepio-secretariat"]]
    ev = make_event(sk, 30078, tags, json.dumps(payload, ensure_ascii=False))
    print("pubkey:", ev["pubkey"])
    print("event id:", ev["id"])
    for r in RELAYS:
        try:
            p = publish(r, ev)
        except Exception as e:
            p = f"connect-error: {type(e).__name__} {e}"
        print(f"publish {r}: {p}")
    print("--- read back ---")
    for r in RELAYS:
        try:
            ok = read_back(r, ev)
        except Exception as e:
            ok = f"error {type(e).__name__} {e}"
        print(f"read {r}: {ok}")


if __name__ == "__main__":
    main()
