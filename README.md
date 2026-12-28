# VU Meter for Lyrion Music Server

VU meters for the players that run on the server itself (squeezelite), for every source: CD, local library, Qobuz, TIDAL, radio. Shown in Material Skin and on the TV ([Cast Now Playing](https://github.com/nas963/lyrion-cast-nowplaying) 0.6+), as analog needles, LED bars, an oscilloscope or a spectrum analyzer. The look is chosen separately for Material and for the TV.

**Discussion and support:** [Lyrion forum thread](https://forums.lyrion.org/forum/user-forums/3rd-party-software/1844522-announce-vu-meter-vu-needles-led-bars-scope-and-spectrum-in-material-skin) · Bug reports: [GitHub issues](https://github.com/nas963/lyrion-vumeter/issues)

![Material Skin Now Playing with analog VU needles](docs/material-needles.jpg)

| LED bars | Oscilloscope | Spectrum analyzer |
|---|---|---|
| ![LED bars](docs/material-bars.jpg) | ![Oscilloscope](docs/material-scope.jpg) | ![Spectrum analyzer](docs/material-spectrum.jpg) |

*Material Skin on a wide window. The waveform and the DR value come from the [Waveform](https://github.com/nas963/lyrion-waveform) plugin. Album: Nine Inch Nails – Ghosts I–IV ([CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/us/)).*

While a streamed track plays from start to end, its waveform is recorded and stored in the [Waveform](https://github.com/nas963/lyrion-waveform) plugin (0.5+), so the next time it is there at once, like for local files.

## How it works

- **squeezelite -v.** Started with `-v`, squeezelite copies every sample it sends to the DAC into shared memory (`/dev/shm/squeezelite-<mac>`). The sound path is not changed: playback stays bit-perfect.
- **vumeterd** (`system/vumeterd`, Python 3.11+, standard library only) reads that memory 30 times per second **without taking its lock**, so it can never delay the player's output thread. It serves the levels over HTTP on port 9095:
  - `GET /players`: the players it sees,
  - `GET /events?player=<mac>`: Server-Sent Events, one frame per tick (Material Skin),
  - `GET /levels?player=<mac>&since=<seq>`: frames since a sequence number (Cast plugin, polling).
  It runs at the lowest CPU and I/O priority and uses about 2% of one core while a 44.1/48 kHz track plays.
  With `&mode=scope` or `&mode=spectrum` the frames also carry the scope picture or the spectrum (FFT with numpy); these are computed only while some screen asks for them.
- **The plugin** has the settings and the script for Material Skin. Material 6.5.1 and newer loads the script from the plugin. For an older version the plugin adds a small marked block to `<prefs>/material-skin/custom.js`; the rest of that file is left untouched.
- **Stream waveforms.** vumeterd follows each player's track in LMS. A streamed track (not a local file, not a CD) that plays from start to end without seeking is cut into 400 points (peak and RMS, like Waveform) and stored with `["waveform", "put", ...]`.

On [Audio$OS](https://github.com/nas963/audioos) all of this is built in (`VU_METER=on`).

## Settings

Settings > Plugins > VU Meter:

| Setting | |
|---|---|
| Material Skin, TV | analog needles, bars (LED), oscilloscope (L and R over 20 ms, triggered, automatic gain), spectrum analyzer (48 bands 20 Hz..20 kHz, dBFS; needs python3-numpy), or off |
| Reference level | RMS level shown as 0 VU on the needles. Automatic (default) follows the loudness of the recording, so loud passages sit around 0 VU on any master; a fixed level (-6..-24 dBFS) shows the real differences between recordings. The bars show dBFS. The red lamp lights at -0.1 dBFS. |
| Display delay | levels are taken when the player sends the sound to the DAC, a little before it is heard. Material default 60 ms; the TV already lags by its network delay. |
| Stream waveforms | record waveforms of streamed tracks for the Waveform plugin |
| VU service | port, and which players the service sees |

<img src="docs/vumeter-settings.png" alt="VU Meter settings page" width="550">

In Material, a wide window shows the meters under the track details, a narrow one over the bottom of the cover. Material over https cannot reach the http service, so it shows no meter.

JSON-RPC: `["vumeter", "config"]` returns `material`, `tv`, `ref`, `materialDelay`, `tvDelay`, `port`, `record`.

## Install

On Audio$OS nothing is needed. Elsewhere you need Linux with squeezelite on the same machine as LMS, and Python 3.11 or newer (`python3 --version`). python3-numpy is only needed for the spectrum analyzer.

1. **squeezelite with `-v`.** Add `-v` to the squeezelite options. While something plays, `ls /dev/shm/` should show a file named `squeezelite-` followed by the player's MAC address.
2. **The plugin.** In LMS, Settings > Plugins, add the repository `https://nas963.github.io/lyrion-vumeter/repo.xml`, enable **VU Meter** and restart LMS.
3. **The vumeterd service.** It is a single Python file, `system/vumeterd` in this repository. It is not part of the plugin that LMS installs, so it is downloaded separately:
   ```
   sudo mkdir -p /usr/local/lib/vumeter
   sudo curl -fsSL -o /usr/local/lib/vumeter/vumeterd https://raw.githubusercontent.com/nas963/lyrion-vumeter/main/system/vumeterd
   sudo chmod 755 /usr/local/lib/vumeter/vumeterd
   ```
   First try it in a terminal while something plays: `python3 /usr/local/lib/vumeter/vumeterd -v` prints the port and the players it finds, and `curl http://localhost:9095/players` in a second terminal should list your player. Stop it with Ctrl+C.

   Then start it at boot:
   - **With systemd** (Debian, Ubuntu and most other distributions):
     ```
     sudo curl -fsSL -o /etc/systemd/system/vumeterd.service https://raw.githubusercontent.com/nas963/lyrion-vumeter/main/system/vumeterd.service
     sudo systemctl enable --now vumeterd
     ```
     The unit runs it as `nobody` at the lowest CPU and I/O priority.
   - **Without systemd:** add this line to the system's startup script (whatever your system uses to start programs at boot, after squeezelite):
     ```
     nice -n 19 python3 /usr/local/lib/vumeter/vumeterd &
     ```
     It needs no root rights: it only reads `/dev/shm` and talks to LMS over HTTP, so if the system allows it, run it as an ordinary user.

Options: `--port` (default 9095), `--lms` (default `http://127.0.0.1:9000`), `--fps` (default 30), `--no-record` (do not record stream waveforms), `-v` (print what it does). The same settings can be given as the environment variables `VUMETER_PORT`, `VUMETER_LMS` and `VUMETER_FPS`; with systemd, put them in `/etc/default/vumeterd`.

## Development

- `tools/run-tests.sh` runs the Perl tests and the vumeterd tests (`tests/test_vumeterd.py`, with a fake squeezelite segment and a fake LMS).
- `tools/vu-demo.html` shows both looks with a synthetic signal (`?url=http://host:9095&player=<mac>` for live levels).
- `tools/build-release.py <version>` builds the LMS zip and `repo.xml`.
- `src/VUMeter/HTML/EN/plugins/VUMeter/material/vu-draw.js` is also used by the Cast receiver (`receiver/vu-draw.js` there is a copy).

License: GPL-2.0.
