#!/usr/bin/env python3
"""End-to-end BLE check for the FS Mini Nav / BikeNav-HUD ESP32 display.

Scans for the BikeNav-HUD GATT service, connects, verifies the four
characteristics, then streams a synthetic ride (pose, navigation, route
polyline, nearby roads, arrival clear) using the exact BikeNav byte layout.

Usage:
    python ble_hud_test.py               # full synthetic ride
    python ble_hud_test.py --scan-only   # just find the device
    python ble_hud_test.py --quick       # pose + nav + route only, then hold
"""
import argparse
import asyncio
import math
import struct
import sys

from bleak import BleakClient, BleakScanner

SVC = "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
POSE = "beb5483e-36e1-4688-b7f5-ea07361b26a8"
ROUTE = "1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e"
ROADS = "9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d"
NAV = "e3223119-9445-4e96-a4a1-85358c4046a2"
NAME = "BikeNav-HUD"
BREAK_POINT = -32768
NO_ROUTE = 255

LAT0, LON0 = 12.9716, 77.5946
M_PER_DEG_LAT = 111194.93
M_PER_DEG_LON = 111194.93 * math.cos(math.radians(LAT0))


def latlon(east_m, north_m):
    return LAT0 + north_m / M_PER_DEG_LAT, LON0 + east_m / M_PER_DEG_LON


def encode_pose(lat, lon, heading, speed_kmh, acc=3.5):
    return struct.pack(
        "<iiHHH",
        round(lat * 1e6),
        round(lon * 1e6),
        min(3599, round(((heading % 360) % 360) * 10)),
        min(65535, round(speed_kmh * 10)),
        round(acc * 10) if acc else 0,
    )


def encode_nav(icon, next_d, remaining, eta, dest, street, payload,
               next_stop="", next_stop_dist=0, progress=0, avg_kmh=0, limit=0):
    s = street.encode("ascii", "replace")
    nxt = next_stop.encode("ascii", "replace")
    has_ext = payload >= 26
    budget = max(0, payload - 26)
    max_name = max(0, min(24, math.ceil(budget / 2) if has_ext else payload - 18))
    name_len = min(max_name, len(s))
    stop_len = min(24, len(nxt), max(0, budget - name_len)) if has_ext else 0
    buf = bytearray(18 + name_len + (8 + stop_len if has_ext else 0))
    buf[0] = icon
    struct.pack_into("<HIHii", buf, 1, min(65535, round(next_d)), max(0, round(remaining)),
                     min(65535, round(eta)), round(dest[0] * 1e6), round(dest[1] * 1e6))
    buf[17] = name_len
    buf[18:18 + name_len] = s[:name_len]
    if has_ext:
        ext = 18 + name_len
        buf[ext] = 0xA1
        buf[ext + 1] = stop_len
        buf[ext + 2:ext + 2 + stop_len] = nxt[:stop_len]
        m = ext + 2 + stop_len
        struct.pack_into("<H", buf, m, min(65535, max(0, round(next_stop_dist))))
        buf[m + 2] = min(100, max(0, round(progress)))
        struct.pack_into("<H", buf, m + 3, min(65535, max(0, round(avg_kmh * 10))))
        buf[m + 5] = min(255, max(0, round(limit)))
    return bytes(buf)


def chunk_polyline(anchor, pts, payload):
    chunks, idx, seq = [], 0, 0
    while idx < len(pts) or seq == 0:
        hdr = 11 if seq == 0 else 1
        per = max(1, (payload - hdr) // 4)
        n = min(per, len(pts) - idx)
        b = bytearray(hdr + n * 4)
        b[0] = seq & 0xFF
        if seq == 0:
            struct.pack_into("<iiH", b, 1, round(anchor[0] * 1e6), round(anchor[1] * 1e6), len(pts))
        for i in range(n):
            x, y = pts[idx + i]
            struct.pack_into("<hh", b, hdr + i * 4,
                             max(-32767, min(32767, round(x))), max(-32767, min(32767, round(y))))
        chunks.append(bytes(b))
        idx += n
        seq += 1
    return chunks


def build_route():
    """Straight north for 600 m, then right (east) for 400 m."""
    pts = [(0.0, 0.0)]
    for n in range(40, 601, 40):
        pts.append((1.5 * math.sin(n / 110.0), float(n)))  # gentle wiggle
    for e in range(40, 401, 40):
        pts.append((float(e), 600.0 + 0.8 * math.sin(e / 90.0)))
    return pts


def build_roads():
    """A loose street grid around the route; 2 runs separated by BREAK_POINT."""
    runs = [
        [(-40, -160), (-38, 0), (-36, 200), (-40, 400), (-38, 600), (-40, 800)],
        [(0, 300), (120, 302), (260, 298), (400, 300), (560, 304)],
        [(0, 600), (140, 602), (300, 598), (460, 600), (620, 596)],
        [(120, -80), (118, 180), (122, 420), (120, 640), (118, 900)],
        [(280, 60), (282, 280), (278, 520), (280, 760)],
        [(-140, 20), (-60, 0), (0, 0)],
        [(-380, 300), (-380, 420), (-380, 540), (-380, 660)],  # separate run below
    ]
    pts = []
    for run in runs:
        for p in run:
            pts.append(p)
        pts.append((BREAK_POINT, BREAK_POINT))
    return pts


def wait_for_device(timeout=15.0):
    def match(dev, adv):
        name = dev.name or getattr(adv, "local_name", "") or ""
        return name == NAME or SVC in (adv.service_uuids or [])

    return BleakScanner.find_device_by_filter(match, timeout=timeout)


async def write(client, char, data, response):
    await client.write_gatt_char(char, data, response=response)


async def stream_ride(client, payload, quick=False):
    dest = latlon(400, 600)
    route = build_route()
    roads = build_roads()
    total = 1000.0
    avg_kmh = 28.0

    print(f"[test] payload size = {payload} bytes (MTU {client.mtu_size})")

    async def send_route(anchor, pts):
        chunks = chunk_polyline(anchor, pts, payload)
        for c in chunks:
            await write(client, ROUTE, c, True)
        print(f"[test] route: {len(chunks)} chunk(s) for {len(pts)} points")

    async def send_roads(anchor, pts):
        chunks = chunk_polyline(anchor, pts, payload)
        for c in chunks:
            await write(client, ROADS, c, True)
        print(f"[test] roads: {len(chunks)} chunk(s) for {len(pts)} points")

    async def send_nav(icon, next_d, remaining, progress, street):
        eta = max(1, round(remaining / 1000.0 * 3.0))
        data = encode_nav(icon, next_d, remaining, eta, dest, street, payload,
                          next_stop="Office", next_stop_dist=remaining, progress=progress,
                          avg_kmh=avg_kmh, limit=50)
        await write(client, NAV, data, True)
        print(f"[test] nav: icon={icon} next={next_d:.0f}m remaining={remaining:.0f}m street={street!r} ({len(data)}B)")

    start = latlon(0, 0)
    await send_nav(2, 600, 1000, 0, "MG Road 100%")
    await send_route(start, route)
    if not quick:
        await send_roads(start, roads)
    await asyncio.sleep(0.2)
    await write(client, POSE, encode_pose(start[0], start[1], 0.0, 28.0), False)
    print("[test] pose: start, heading 0, 28 km/h")
    await asyncio.sleep(1.5)

    # Ride north toward the right turn.
    for n in (120, 260, 420, 540):
        lat, lon = latlon(0, n)
        progress = n / total * 100
        await write(client, POSE, encode_pose(lat, lon, 2.0, 28.0), False)
        await send_nav(2, 600 - n, 1000 - n, progress, "MG Road")
        if n == 260 and not quick:
            # Re-anchor route mid-ride like the app does every ~400 m.
            ahead = [(e, nn - n) for (e, nn) in route if nn > n + 1][:80]
            await send_route((lat, lon), ahead)
        await asyncio.sleep(0.7)

    # Turn right onto the east road.
    lat, lon = latlon(30, 598)
    await write(client, POSE, encode_pose(lat, lon, 55.0, 22.0), False)
    await asyncio.sleep(0.35)
    await write(client, POSE, encode_pose(*latlon(70, 600), 88.0, 22.0), False)
    await send_nav(8, 340, 330, 67, "East Avenue")
    await asyncio.sleep(1.0)
    await write(client, POSE, encode_pose(*latlon(180, 601), 90.0, 26.0), False)
    await asyncio.sleep(0.4)
    await write(client, POSE, encode_pose(*latlon(310, 600), 91.0, 26.0), False)
    await send_nav(8, 90, 90, 91, "East Avenue")
    await asyncio.sleep(1.0)

    if not quick:
        # No route any more (arrived / cancelled): NO_ROUTE + empty polyline.
        clear_nav = encode_nav(NO_ROUTE, 0, 0, 0, (0, 0), "", payload)
        await write(client, NAV, clear_nav, True)
        empty = chunk_polyline((0, 0), [], payload)
        for c in empty:
            await write(client, ROUTE, c, True)
        print("[test] cleared: NO_ROUTE + empty route")
        await write(client, POSE, encode_pose(*latlon(320, 600), 92.0, 2.0), False)
        await asyncio.sleep(1.5)

        # Start a second, differently coloured ride to prove restart works.
        await send_nav(1, 150, 520, 0, "Lake View Road")
        route2 = [(0, 0), (0, 150), (-150, 160), (-300, 300), (-320, 520)]
        await send_route((*latlon(0, 0),), route2)
        await send_roads((*latlon(0, 0),), roads)
        await write(client, POSE, encode_pose(*latlon(0, 0), 0.0, 18.0), False)
        await asyncio.sleep(0.5)
        await write(client, POSE, encode_pose(*latlon(10, 60), 340.0, 18.0), False)
        await send_nav(1, 90, 460, 12, "Lake View Road")
        print("[test] second ride sent")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scan-only", action="store_true")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--address", default=None, help="skip scanning and use this BLE address")
    args = ap.parse_args()

    if args.address:
        target = args.address
    else:
        print(f"[test] scanning for {NAME} ...")
        dev = await wait_for_device(15.0)
        if dev is None:
            print("[test] FAIL: device not found")
            return 1
        target = dev
        print(f"[test] found {dev.name} @ {dev.address}")
    if args.scan_only:
        return 0

    disconnected = asyncio.Event()

    def on_disc(_client):
        print("[test] disconnected callback")
        disconnected.set()

    async with BleakClient(target, timeout=20.0, disconnected_callback=on_disc) as client:
        print(f"[test] connected = {client.is_connected}, mtu = {client.mtu_size}")
        missing = []
        for svc in client.services:
            print(f"[test] service {svc.uuid}: {', '.join(c.uuid for c in svc.characteristics)}")
        found = {c.uuid.lower() for s in client.services for c in s.characteristics}
        for need in (POSE, ROUTE, ROADS, NAV):
            if need not in found:
                missing.append(need)
        if missing:
            print(f"[test] FAIL: missing characteristics {missing}")
            return 1
        mtu = client.mtu_size if client.mtu_size and client.mtu_size > 0 else 23
        payload = max(20, min(244, mtu - 3))
        await stream_ride(client, payload, quick=args.quick)
        await asyncio.sleep(0.5)
        print(f"[test] done; still connected = {client.is_connected}; disconnected event = {disconnected.is_set()}")
    print("[test] disconnect requested (firmware should resume advertising)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except KeyboardInterrupt:
        sys.exit(130)
