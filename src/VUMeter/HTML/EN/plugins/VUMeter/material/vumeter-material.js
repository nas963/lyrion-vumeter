/**
 * VUMeter: VU meter on the Material Skin "Now Playing" page. Loaded by the custom.js that the VUMeter plugin sets up.
 *
 * Settings (look: needles or bars, reference level, delay) come from LMS (["vumeter", "config"]).
 * Levels come straight from the vumeterd service (http://<server>:<port>/events?player=<mac>, Server-Sent Events),
 * only for a player the service sees (squeezelite with -v on the server). For other players, over https, or when
 * VU is off for Material, the page stays as it was.
 *
 * Placement: wide window below title/artist/album; narrow window over the bottom part of the cover.
 * Drawn by vu-draw.js (same code as on the TV).
 */
(function () {
    'use strict';

    var BASE = "/plugins/VUMeter/material/";
    // vu-draw.js gets the same ?v= as this script (plugin version from the custom.js block): after an update
    // the browser does not take the old version from its cache
    var VER = (function () {
        var s = document.currentScript && document.currentScript.src || "";
        var m = /[?&]v=([^&]+)/.exec(s);
        return m ? m[1] : String(Math.floor(Date.now() / 3600000));
    })();
    var WAIT_MS = 200;
    var WAIT_LIMIT = 300;
    var TICK_MS = 500;
    var CONFIG_MS = 5000;      // a look change in settings arrives within a few seconds, without reloading the page
    var PLAYERS_MS = 15000;
    var WIDE_MARGIN = 28;      // .vu-wide top margin
    var MIN_WIDE_MARGIN = 8;   // on low screens the margin shrinks before the meter does
    var MIN_WIDE_H = 40;       // below this the meter is not worth showing under the text

    var cfg = null, cfgAt = 0, cfgBusy = false;
    var players = null, playersAt = 0, playersBusy = false;
    var es = null, esUrl = "";
    var box = null, canvas = null, meter = null, meterKey = "";

    function globalType(name) {
        try {
            return (0, eval)("typeof " + name);
        } catch (e) {
            return "undefined";
        }
    }

    function missingGlobals() {
        return ["app", "lmsCommand"].filter(function (name) { return "undefined" == globalType(name); });
    }

    function loadDraw(cb) {
        if (window.VUDraw) { cb(); return; }
        var s = document.createElement("script");
        s.src = BASE + "vu-draw.js?v=" + VER;
        s.onload = cb;
        document.body.appendChild(s);
    }

    function service() {
        // Material over https: the browser does not allow the http service (mixed content)
        if (!cfg || "https:" == location.protocol) { return null; }
        return "http://" + location.hostname + ":" + cfg.port;
    }

    function loadConfig() {
        if (cfgBusy || Date.now() - cfgAt < CONFIG_MS) { return; }
        cfgBusy = true;
        lmsCommand("", ["vumeter", "config"]).then(function (resp) {
            var r = (resp && resp.data && resp.data.result) || {};
            cfg = r.material ? r : null;
            if (cfg && meter) { meter.set({ style: cfg.material, ref: cfg.ref, delay: +cfg.materialDelay }); }
        }).catch(function () {
            cfg = null;
        }).then(function () {
            cfgAt = Date.now();
            cfgBusy = false;
        });
    }

    function loadPlayers() {
        var base = service();
        if (!base || playersBusy || Date.now() - playersAt < PLAYERS_MS) { return; }
        playersBusy = true;
        fetch(base + "/players", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (list) {
            players = (list || []).map(function (p) { return String(p.id).toLowerCase(); });
        }).catch(function () {
            players = [];
        }).then(function () {
            playersAt = Date.now();
            playersBusy = false;
        });
    }

    function visible(el) {
        if (!el) { return false; }
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    function accent() {
        var c = getComputedStyle(document.documentElement).getPropertyValue("--primary-color")
            || getComputedStyle(document.body).getPropertyValue("--primary-color");
        return (c || "").trim() || "#e0835a";
    }

    function addStyle() {
        var css = document.createElement("style");
        css.textContent =
            ".vu-box { pointer-events: none; }" +
            ".vu-box canvas { display: block; width: 100%; height: 100%; }" +
            ".vu-wide { margin: 28px auto 0 auto; }" +
            ".vu-over { position: absolute; z-index: 1; box-sizing: border-box; padding: 10px 12px;" +
            "  background: linear-gradient(to bottom, rgba(0,0,0,0), rgba(0,0,0,0.55) 30%); }";
        document.head.appendChild(css);
    }

    function teardown() {
        if (es) { es.close(); es = null; esUrl = ""; }
        if (meter) { meter.stop(); meter = null; meterKey = ""; }
        if (box && box.parentNode) { box.parentNode.removeChild(box); }
    }

    // Height of the meter under the track text: needles need half a dial, the other styles a strip
    function wideHeight(style, w) {
        if ("bars" == style) { return 54; }
        if ("spectrum" == style || "scope" == style) { return Math.min(110, Math.max(60, w * 0.18)); }
        return w / 2 / 1.9;
    }

    // Room under the track text: the height Material gives the text area minus the text itself
    // (the meter box is not counted, so the result does not depend on the current size of the meter)
    function freeRoom(wide) {
        var area = wide.parentNode.clientHeight;
        var top = wide.getBoundingClientRect().top, bottom = top;
        for (var i = 0; i < wide.children.length; i++) {
            var c = wide.children[i];
            if (c === box) { continue; }
            bottom = Math.max(bottom, c.getBoundingClientRect().bottom);
        }
        return Math.floor(area - (bottom - top));
    }

    function place() {
        var wide = document.querySelector(".np-landscape-track-info > div");
        var img = document.querySelector(".np-image");
        var cover = img && img.querySelector(".np-cover");
        var needles = "bars" != cfg.material;
        if (!box) {
            box = document.createElement("div");
            canvas = document.createElement("canvas");
            box.appendChild(canvas);
        }
        if (visible(wide)) {
            var w = Math.min(560, Math.max(260, wide.parentNode.clientWidth * 0.8));
            var h = Math.round(wideHeight(cfg.material, w));
            // Low windows (e.g. a 1280x400 display): Material gives the track text a fixed height. A meter
            // taller than the room left under the text makes that area scroll and the text jump, so the
            // meter shrinks to the free room, and with too little room it is not shown at all.
            var free = freeRoom(wide), m = WIDE_MARGIN;
            if (free - m < h) { m = Math.max(MIN_WIDE_MARGIN, Math.min(m, free - h)); }
            var room = free - m;
            if (room < MIN_WIDE_H) { return false; }
            if (h > room) {
                // needles keep the shape of the dial (narrower); strips only get lower
                if ("needles" == cfg.material) { w = Math.max(MIN_WIDE_H * 2 * 1.9, room * 2 * 1.9); }
                h = room;
            }
            if (box.parentNode !== wide) { wide.appendChild(box); }
            box.className = "vu-box vu-wide";
            box.style.cssText = "width:" + Math.round(w) + "px;height:" + h + "px;margin-top:" + m + "px";
            return true;
        }
        if (visible(cover)) {
            if (box.parentNode !== img) { img.appendChild(box); }
            box.className = "vu-box vu-over";
            var cw = cover.offsetWidth, ch = needles ? Math.min(cover.offsetHeight * 0.3, (cw - 24) / 2 / 1.9) + 20 : 64;
            box.style.cssText = "left:" + cover.offsetLeft + "px;width:" + cw + "px;height:" + Math.round(ch) + "px;top:" +
                Math.round(cover.offsetTop + cover.offsetHeight - ch) + "px";
            return true;
        }
        return false;
    }

    function connect(pid) {
        var mode = VUDraw.mode ? VUDraw.mode(cfg.material) : "";
        var url = service() + "/events?player=" + encodeURIComponent(pid) + (mode ? "&mode=" + mode : "");
        if (es && esUrl == url) { return; }
        if (es) { es.close(); }
        esUrl = url;
        es = new EventSource(url);
        es.onmessage = function (ev) {
            var f;
            try { f = JSON.parse(ev.data); } catch (e) { return; }
            if (meter && f && f.p) { meter.push(f); }
        };
    }

    function tick() {
        try {
            loadConfig();
            loadPlayers();
            var st = app.$store && app.$store.state;
            var pid = st && st.player && st.player.id ? String(st.player.id).toLowerCase() : "";
            var want = cfg && "off" != cfg.material && service() && players && pid && players.indexOf(pid) >= 0 &&
                visible(document.querySelector(".np-page"));
            if (!want || !place()) {
                teardown();
                return;
            }
            var key = [cfg.material, cfg.ref, cfg.materialDelay].join("|");
            if (!meter) {
                meter = VUDraw.create(canvas, { style: cfg.material, ref: cfg.ref, delay: +cfg.materialDelay, accent: accent() });
                meterKey = key;
            } else if (key != meterKey) {
                meter.set({ style: cfg.material, ref: cfg.ref, delay: +cfg.materialDelay });
                meterKey = key;
            }
            // Material's colour can follow the cover ("From current cover"), so it changes with the track
            var a = accent();
            if (meter.o.accent != a) {
                meter.set({ accent: a });
            }
            connect(pid);
        } catch (e) {
            console.warn("VUMeter:", e);
        }
    }

    function install() {
        if (window.vumeterMaterialInstalled) {
            return;
        }
        window.vumeterMaterialInstalled = true;
        addStyle();
        loadDraw(function () {
            setInterval(tick, TICK_MS);
            tick();
        });
    }

    function waitForMaterial(attempt) {
        if (missingGlobals().length || !app.$store) {
            if (attempt >= WAIT_LIMIT) {
                console.warn("VUMeter: Material Skin is not ready");
                return;
            }
            setTimeout(function () { waitForMaterial(attempt + 1); }, WAIT_MS);
            return;
        }
        install();
    }

    waitForMaterial(0);
})();
