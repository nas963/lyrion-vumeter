#!/usr/bin/env python3
"""Tests for system/vumeterd: python3 tests/test_vumeterd.py"""
import array
import importlib.machinery
import importlib.util
import json
import math
import os
import pathlib
import struct
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
_loader = importlib.machinery.SourceFileLoader('vumeterd', str(ROOT / 'system' / 'vumeterd'))
_spec = importlib.util.spec_from_loader('vumeterd', _loader)
vu = importlib.util.module_from_spec(_spec)
_loader.exec_module(vu)

HDR = 80     # x86_64: pthread_rwlock_t 56 + u32 + u32 + bool(+pad) + u32 + time_t


class FakeVis:
    """Writes a squeezelite vis_t segment like output_vis.c does."""

    def __init__(self, d, mac='02:00:00:00:00:01'):
        self.path = os.path.join(d, 'squeezelite-' + mac)
        self.f = open(self.path, 'w+b')
        self.f.write(b'\0' * (HDR + vu.VIS_BYTES))
        self.f.flush()
        self.idx = 0
        self.set(running=True, rate=44100)

    def set(self, running=True, rate=44100):
        self.f.seek(56)
        self.f.write(struct.pack('=II', vu.VIS_SAMPLES, self.idx))
        self.f.seek(64)
        self.f.write(bytes([1 if running else 0]))
        self.f.seek(68)
        self.f.write(struct.pack('=I', rate))
        self.f.flush()

    def write(self, samples, rate=44100):
        for v in samples:
            self.f.seek(HDR + self.idx * 2)
            self.f.write(struct.pack('<h', v))
            self.idx = (self.idx + 1) % vu.VIS_SAMPLES
        self.set(True, rate)

    def close(self):
        self.f.close()


def stereo(frames, left, right):
    out = []
    for i in range(frames):
        out += [left(i), right(i)]
    return out


class TapTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.vis = FakeVis(self.d)

    def tearDown(self):
        self.vis.close()

    def test_reads_new_samples_and_wraps(self):
        tap = vu.Tap(self.vis.path)
        self.assertEqual(tap.mac, '02:00:00:00:00:01')
        self.assertIsNone(tap.read()[2])                 # first call only remembers the position
        self.vis.write(stereo(100, lambda i: 1000, lambda i: -2000))
        running, rate, s = tap.read()
        self.assertTrue(running)
        self.assertEqual(rate, 44100)
        self.assertEqual(len(s), 200)
        self.assertIsNone(tap.read()[2])                 # nothing new
        # across the end of the ring
        self.vis.write([0] * (vu.VIS_SAMPLES - 300))
        tap.read()
        self.vis.write(stereo(300, lambda i: i, lambda i: -i), rate=96000)
        _, rate, s = tap.read()
        self.assertEqual(rate, 96000)
        self.assertEqual(list(s[0::2]), list(range(300)))
        tap.close()

    def test_levels(self):
        s = array.array('h', stereo(1000, lambda i: 16384 if i % 2 else -16384, lambda i: 0))
        pl, pr, msl, msr, n = vu.levels(s)
        self.assertEqual((pl, pr, n), (16384, 0, 1000))
        self.assertAlmostEqual(math.sqrt(msl) / vu.FULL, 0.5, places=3)
        self.assertEqual(msr, 0)

    def test_levels_without_math_sumprod(self):
        # Python 3.11 has no math.sumprod: the fallback must give the same result
        s = array.array('h', stereo(1000, lambda i: (i * 37) % 30000 - 15000, lambda i: (i * 11) % 2000))
        want = vu.levels(s)
        saved, vu._sumprod = vu._sumprod, vu._sumprod_py
        try:
            got = vu.levels(s)
        finally:
            vu._sumprod = saved
        self.assertEqual(got[0:2], want[0:2])
        self.assertAlmostEqual(got[2], want[2], delta=want[2] * 1e-9)
        self.assertAlmostEqual(got[3], want[3], delta=want[3] * 1e-9)

    def test_dop_detected(self):
        dop = array.array('h', [((0x05 if i % 4 < 2 else 0xFA) << 8 | 0x69) - (65536 if i % 4 >= 2 else 0)
                                for i in range(4000)])
        self.assertTrue(vu.is_dop(dop, 176400))
        self.assertFalse(vu.is_dop(dop, 44100))
        music = array.array('h', [int(8000 * math.sin(i / 7)) for i in range(4000)])
        self.assertFalse(vu.is_dop(music, 176400))


class RecorderTest(unittest.TestCase):
    def test_full_track(self):
        r = vu.Recorder('qobuz://1.flac', 100)
        for k in range(1000):
            r.add(k * 0.1, 16384, 1000 * (8192 ** 2), 1000)
        peak, rms = r.result()
        self.assertEqual(len(peak), vu.POINTS)
        self.assertEqual(peak[0], 500)
        self.assertEqual(rms[10], 250)

    def test_gaps_filled_and_incomplete_refused(self):
        r = vu.Recorder('x', 100)
        for k in range(1000):
            if not 50 <= k < 52:                         # 0.2 s missing
                r.add(k * 0.1, 3277, 0, 10)
        self.assertIsNotNone(r.result())
        r = vu.Recorder('x', 100)
        for k in range(500):
            r.add(k * 0.1, 3277, 0, 10)
        self.assertIsNone(r.result())                    # half of the track
        r = vu.Recorder('x', 100)
        for k in range(1000):
            r.add(k * 0.1, 3277, 0, 10)
        r.dirty = True
        self.assertIsNone(r.result())

    def test_wants_wave(self):
        self.assertTrue(vu.wants_wave('qobuz://123.flac', 200))
        self.assertTrue(vu.wants_wave('tidal://456.flac', 200))
        self.assertFalse(vu.wants_wave('file:///m/a.flac', 200))
        self.assertFalse(vu.wants_wave('audiocd://1', 200))
        self.assertFalse(vu.wants_wave('http://radio/stream', 0))
        self.assertFalse(vu.wants_wave('qobuz://1.flac', 0))


class FakeLMS:
    def __init__(self):
        self.status = {}
        self.calls = []
        self.waves = {}
        lms = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                player, cmd = body['params']
                lms.calls.append(cmd)
                if cmd[0] == 'status':
                    res = lms.status
                elif cmd[:2] == ['waveform', 'get']:
                    url = cmd[2][4:]
                    res = {'ok': 1} if url in lms.waves else {'error': 'unsupported'}
                elif cmd[:2] == ['waveform', 'put']:
                    p = dict(x.split(':', 1) for x in cmd[3:5])
                    lms.waves[cmd[2][4:]] = [int(v) for v in p['peak'].split(',')]
                    res = {'ok': 1}
                else:
                    res = {}
                out = json.dumps({'result': res}).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(out)))
                self.end_headers()
                self.wfile.write(out)

        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), H)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.url = f'http://127.0.0.1:{self.httpd.server_port}'

    def close(self):
        self.httpd.shutdown()


def args(**kw):
    class A:
        pass
    a = A()
    a.port, a.bind, a.lms, a.shm, a.fps, a.record, a.verbose = 0, '127.0.0.1', '', '', 30, True, False
    for k, v in kw.items():
        setattr(a, k, v)
    return a


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.vis = FakeVis(self.d)
        self.lms = FakeLMS()
        self.svc = vu.Service(args(lms=self.lms.url, shm=self.d))
        self.svc.scan()
        self.p = self.svc.player('')

    def tearDown(self):
        self.vis.close()
        self.lms.close()

    def test_scan_and_tick(self):
        self.assertIsNotNone(self.p)
        self.assertIs(self.svc.player('02:00:00:00:00:01'), self.p)
        self.p.tick(time.monotonic())
        self.vis.write(stereo(500, lambda i: 32767, lambda i: 3277))
        self.p.tick(time.monotonic())
        f = self.p.frames[-1]
        self.assertEqual(f['on'], 1)
        self.assertEqual(f['p'], [1.0, 0.1])
        self.assertLess(abs(f['t'] - time.time() * 1000), 2000)    # frame time (ms, server clock)
        self.assertEqual(self.p.since(f['s'] - 1), [f])

    def test_records_stream_once_played_through(self):
        p, lms = self.p, self.lms
        p.tick(time.monotonic())
        lms.status = {'mode': 'play', 'time': 0.2, 'duration': 30,
                      'playlist_loop': [{'url': 'qobuz://9.flac', 'duration': 30}]}
        t0 = time.monotonic()
        self.svc.follow(p)
        self.assertIsNotNone(p.rec)
        # 30 s of audio in 0.1 s steps, the position follows the anchor
        for k in range(600):
            now = t0 + k * 0.05
            p.anchor = (0.2 + k * 0.05, now)
            p._record(now, 16384, 100 * (4096 ** 2), 200)
        lms.status = {'mode': 'play', 'time': 0.5, 'duration': 200,
                      'playlist_loop': [{'url': 'qobuz://10.flac', 'duration': 200}]}
        self.svc.follow(p)
        self.assertIn('qobuz://9.flac', lms.waves)
        self.assertEqual(lms.waves['qobuz://9.flac'][0], 500)
        self.assertEqual(p.rec.url, 'qobuz://10.flac')

    def test_seek_discards(self):
        p, lms = self.p, self.lms
        lms.status = {'mode': 'play', 'time': 0.1, 'duration': 60,
                      'playlist_loop': [{'url': 'tidal://1.flac'}]}
        self.svc.follow(p)
        p.anchor = (10, time.monotonic())
        lms.status = dict(lms.status, time=40)
        self.svc.follow(p)
        self.assertTrue(p.rec.dirty)

    def test_skips_stored_and_files(self):
        p, lms = self.p, self.lms
        lms.waves['qobuz://5.flac'] = [1]
        lms.status = {'mode': 'play', 'time': 0.1, 'duration': 60, 'playlist_loop': [{'url': 'qobuz://5.flac'}]}
        self.svc.follow(p)
        self.assertIsNone(p.rec)
        lms.status = {'mode': 'play', 'time': 0.1, 'duration': 60, 'playlist_loop': [{'url': 'file:///a.flac'}]}
        self.svc.follow(p)
        self.assertIsNone(p.rec)


class HttpTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.vis = FakeVis(self.d)
        self.svc = vu.Service(args(lms='http://127.0.0.1:9', shm=self.d))
        self.svc.scan()
        self.httpd = vu.Server(('127.0.0.1', 0), vu.make_handler(self.svc))
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.httpd.server_port}'

    def tearDown(self):
        self.svc.stop.set()
        self.httpd.shutdown()
        self.vis.close()

    def get(self, path):
        with urllib.request.urlopen(self.base + path, timeout=5) as r:
            return r.headers, json.loads(r.read())

    def test_players_and_levels(self):
        h, ps = self.get('/players')
        self.assertEqual(h['Access-Control-Allow-Origin'], '*')
        self.assertEqual(ps[0]['id'], '02:00:00:00:00:01')
        p = self.svc.player('')
        p.tick(time.monotonic())
        self.vis.write(stereo(200, lambda i: 16384, lambda i: 16384))
        p.tick(time.monotonic())
        _, lv = self.get('/levels?player=02:00:00:00:00:01&since=0')
        self.assertEqual(lv['fps'], 30)
        self.assertEqual(lv['frames'][-1]['p'], [0.5, 0.5])
        _, lv = self.get(f'/levels?since={lv["seq"]}')
        self.assertEqual(lv['frames'], [])

    def test_events_stream(self):
        loop = threading.Thread(target=self.svc.meter_loop, daemon=True)
        loop.start()
        r = urllib.request.urlopen(self.base + '/events?player=02:00:00:00:00:01', timeout=5)
        self.assertEqual(r.headers['Content-Type'], 'text/event-stream')
        first = r.readline().decode()
        self.assertTrue(first.startswith('retry:'))
        hello = json.loads(r.readline().decode()[6:])
        self.assertEqual(hello['fps'], 30)
        stop = time.monotonic() + 3
        got = None
        while time.monotonic() < stop and not got:
            self.vis.write(stereo(300, lambda i: 8192, lambda i: 8192))
            line = r.readline().decode()
            if line.startswith('data: '):
                f = json.loads(line[6:])
                if f.get('on'):
                    got = f
        r.close()
        self.assertIsNotNone(got)
        self.assertEqual(got['p'], [0.25, 0.25])

    def test_unknown_player(self):
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.get('/levels?player=aa:bb:cc:dd:ee:ff')
        self.assertEqual(e.exception.code, 404)


def sine_stereo(freq, rate, frames, amp=32767, phase=0.0):
    out = array.array('h')
    for i in range(frames):
        v = int(amp * math.sin(2 * math.pi * freq * i / rate + phase))
        out.extend((v, v // 2))
    return out


class AnalysisTest(unittest.TestCase):
    @unittest.skipIf(vu.np is None, 'numpy missing')
    def test_spectrum_full_scale_sine(self):
        sp = vu.spectrum(sine_stereo(1000, 44100, vu.FFT_N, amp=32767), 44100)
        self.assertEqual(len(sp), vu.BANDS)
        edges = vu.band_edges(44100)
        b = next(i for i, (lo, hi) in enumerate(edges) if lo * 44100 / vu.FFT_N <= 1000 < hi * 44100 / vu.FFT_N)
        # mono = (L + L/2)/2 = 0.75 of full scale -> -2.5 dB
        self.assertAlmostEqual(sp[b], -2.5, delta=1.0)
        self.assertLess(sp[0], -60)                     # 20 Hz: nothing
        self.assertLess(sp[-1], -60)                    # 20 kHz: nothing

    @unittest.skipIf(vu.np is None, 'numpy missing')
    def test_spectrum_short_or_silent(self):
        self.assertIsNone(vu.spectrum(array.array('h', [0] * 100), 44100))
        self.assertEqual(set(vu.spectrum(array.array('h', [0] * (2 * vu.FFT_N)), 44100)), {-100})

    def check_scope(self):
        st = sine_stereo(441, 44100, 3000, amp=16384, phase=1.3)
        sc = vu.scope(st, 44100)
        self.assertEqual([len(sc[0]), len(sc[1])], [vu.SCOPE_POINTS, vu.SCOPE_POINTS])
        self.assertLess(abs(sc[0][0]), 30)              # starts at a zero crossing
        self.assertGreater(sc[0][3], sc[0][0])          # ... going up
        self.assertEqual(max(sc[0]), 500)               # 0.5 of full scale
        self.assertIsNone(vu.scope(array.array('h', [0] * 100), 44100))

    def test_scope(self):
        self.check_scope()

    def test_scope_without_numpy(self):
        saved, vu.np = vu.np, None
        try:
            self.check_scope()
        finally:
            vu.np = saved

    def test_extras_only_when_asked(self):
        d = tempfile.mkdtemp()
        vis = FakeVis(d)
        try:
            svc = vu.Service(args(lms='http://127.0.0.1:9', shm=d))
            svc.scan()
            p = svc.player('')
            now = time.monotonic()
            p.tick(now)
            p.want['scope'] = now
            for _ in range(4):
                vis.write(list(sine_stereo(441, 44100, 1500, amp=16384)))
                p.tick(time.monotonic())
            f = p.frames[-1]
            self.assertIn('sc', f)
            self.assertNotIn('sp', f)
            self.assertNotIn('sc', vu.strip(f, ''))
            self.assertIn('sc', vu.strip(f, 'scope'))
        finally:
            vis.close()


if __name__ == '__main__':
    unittest.main()
