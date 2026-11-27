/**
 * VUMeter: VU metar na Material Skin "Now Playing" strani. Ucitava je custom.js koji postavlja plugin VUMeter.
 *
 * Podesavanja (izgled: kazaljke ili trake, referentni nivo, kasnjenje) daje LMS (["vumeter", "config"]).
 * Nivoi stizu direktno od servisa vumeterd (http://<server>:<port>/events?player=<mac>, Server-Sent Events),
 * samo za plejer koji servis vidi (squeezelite sa -v na serveru). Za druge plejere, preko https-a, ili kad
 * je VU iskljucen za Material, strana ostaje ista kao pre.
 *
 * Mesto: siroki prozor ispod naslova/izvodjaca/albuma; uski prozor preko donjeg dela omota.
 * Crta vu-draw.js (isti kod kao na TV-u).
 */
(function () {
    'use strict';

    var BASE = "/plugins/VUMeter/material/";
    // vu-draw.js dobija isti ?v= kao ova skripta (verzija plugina iz custom.js bloka): posle azuriranja
    // browser ne uzima staru verziju iz kesa
    var VER = (function () {
        var s = document.currentScript && document.currentScript.src || "";
        var m = /[?&]v=([^&]+)/.exec(s);
        return m ? m[1] : String(Math.floor(Date.now() / 3600000));
    })();
    var WAIT_MS = 200;
    var WAIT_LIMIT = 300;
    var TICK_MS = 500;
    var CONFIG_MS = 5000;      // promena izgleda u podesavanjima stize za par sekundi, bez osvezavanja strane
    var PLAYERS_MS = 15000;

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
        // Material preko https-a: browser ne dozvoljava http servis (mixed content)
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
            if (box.parentNode !== wide) { wide.appendChild(box); }
            box.className = "vu-box vu-wide";
            var w = Math.min(560, Math.max(260, wide.parentNode.clientWidth * 0.8));
            box.style.cssText = "width:" + w + "px;height:" + Math.round(needles ? w / 2 / 1.9 : 54) + "px";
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
                console.warn("VUMeter: Material Skin nije spreman");
                return;
            }
            setTimeout(function () { waitForMaterial(attempt + 1); }, WAIT_MS);
            return;
        }
        install();
    }

    waitForMaterial(0);
})();
