# Imminence · Resolume Control

A full remote control surface for **Resolume Arena / Avenue 7** that runs in your phone's browser.
It's served straight from Resolume's own built-in webserver, so there is nothing to install on the laptop
and nothing to install on the phone. If the phone and the Resolume computer are on the same network, it works.

It talks to Resolume through the official REST + WebSocket API, so everything is **two-way and live**:
clips that start in Resolume light up on the phone, faders move by themselves, BPM follows.

---

## What you can control

| Tab | What's in it |
|---|---|
| **Launch** | Every deck, column and clip with live thumbnails. Tap a clip to fire it, tap a column header to fire the column. Live clips glow green with a moving playhead. Each layer has ✕ (stop), **B** (bypass), **S** (solo) and a level bar. Layer groups and their group column triggers are shown. **Play / Edit** modes, clip-size toggle, **STOP ALL** (two taps), **performance lock**. Long-press anything for its full menu. |
| **Mix** | Composition master, opacity, volume and speed. Crossfader with A/B buttons, curve and behaviour. Full tempo panel. A channel strip for every layer and group: master, opacity, volume, crossfader group A/B, bypass, solo, clear. |
| **Inspect** | Everything about the selected clip, layer, group or the composition. Clip transport (scrub position, direction, play mode, speed, BPM sync). Trigger style, target, beat snap. Video (opacity, size, blend, RGBA channels, generator settings). Audio. **Effect chains**: every parameter of every effect, bypass, move up/down, rename, remove. Dashboard dials. Transitions. Autopilot. Media info. It follows whatever you select in Resolume. |
| **Library** | Every effect and source/generator installed in your Resolume, with presets, search and ★ favourites. Tap to add an effect to a clip, layer, group or composition, or to load a source into a clip. **Files**: load any media file by path, with a recent-files list. |
| **Uploads** | Client uploads (needs the helper): the link and event code for clients, every upload with its progress, which screen and layer it went to, Retry / Load again / Send to, the screen map and upload settings. |
| **More** | **Tonight**: your rank, streak, time live, clips fired, uploads in, and End show for the recap. Badges and streak sheet. Live **output preview** (on Resolume versions that support snapshots). Undo / redo, save, save as, open, new composition. Add layers, columns, decks and groups. Deck manager. App settings. Connection info. |

### Cue bar: type or say what to do

Tap **Cue** in Launch (or press `/` on a keyboard) and type what you want, the way you'd say it:

| You type or say | What happens |
|---|---|
| `logo loop on layer 2, fade in` | fires the clip called Logo Loop on layer 2 with a 2 s fade |
| `bring up the tunnel slowly` | fires Neon Tunnel with a 4 s fade (`quick` = 1 s, `over 5 seconds` = 5 s) |
| `hit the strobe` / `cut to city night` | fires it with no fade |
| `fade out layer 3` / `fade out the tunnel` | fades that layer down, then clears it and puts its level back |
| `stop layer 1` / `stop smoke logo` | stops that layer |
| `column 4` / `go chorus` | fires a column by number or name |
| `next on layer 2` | fires the next clip on that layer |
| `layer 2 50%`, `layer 3 opacity 20%`, `master 80` | sets a level (add `over 3 seconds` to fade it) |
| `solo layer 4`, `bypass layer 3`, `bpm 128` | what they say |
| `stop all` | STOP ALL, after a second tap |
| `slow gold particles` | not a cue, so it **searches** your clips and lists them with Fire and Find |

The line under the box always says what will happen before you press **Go**. Fades work two ways: if
something is already playing on that layer, Resolume crossfades (the layer's transition time is set for that
one cue and put back after); on an empty layer the layer's master rises from 0.

All of this is plain rules running on the phone, so it works with **no internet**. Clip names are matched by
their words, small typos are fine, and a clip with no name is matched by its file name. When two clips have the
same name, it lists both so you pick.

**Speaking:** phones only let a web page use the microphone on secure (https) pages, and at the venue the app runs on
plain http, so use the **mic on your phone's keyboard** to dictate into the box. Where the page's own mic works,
clear cues fire straight away and anything unsure waits for Go.

**Search by meaning** (optional): through the Imminence helper, clips are also searched by meaning using your own
Cloudflare meaning engine, so a description that shares no word with a clip's name can still find it. The helper
makes its own key; you pair it once by sending Claude the pairing code from Upload settings. Without it,
or when it's offline or out of free allowance for the day, search uses a local index on the Resolume computer
(words and close spellings). See [drop/README.md](drop/README.md#labels-and-meaning-search).

Every parameter also has hidden extras:

- **Long-press its label** for: exact value, reset, reset including animation, and (on Resolume versions that support it) **animation source**: BPM sync, timeline, audio FFT, dashboard dial…
- **Double-tap a fader** to reset it.
- Faders are **relative**, so they never jump when you touch them. Drag your finger away vertically while moving for **fine control**.

The header always shows the BPM with a beat light and a big **TAP** button.

---

## One app for the show and client uploads

Run `drop/start-imminence.cmd` on the Resolume computer and open
`http://<pc-ip>:8090/vj` on your phone: the same controller plus an **Uploads**
tab, behind one PIN. Clients send content from their phones at
`http://<pc-ip>:8090/`; it's converted (DXV, HAP Alpha, PNG, WAV), previewed on
your real screen and slice layout, and loaded, not playing, into an **UPLOADS**
column on the layer for the screen they picked. Setup and test steps are in
[drop/README.md](drop/README.md).

The setup below (copying the folder into Resolume's own webserver) still works
for show control on its own.

## Design: Afterglow (v2)

The look follows one set of rules, written at the top of `imminence/css/app.css`:
firing stays instant, and each saturated colour on a blue-black base means one
thing: **lime** = live and the main action, **cyan** = selected, **gold** =
rewards and Imp, **violet** = client uploads, **amber** = waiting for your Start,
**red** = danger only, **mint** = connected. Bigger, chunkier buttons, springy
panels, a ring pulse when a clip goes live, and **Booth dim** for very dark rooms.

The **game layer** (`imminence/js/05-game.js`) adds:

- a **show ring** in the header: your level, filling toward the next rank
  (Opener, Warm-up, Resident, Headliner, Main stage, Festival, Legend)
- **XP** for what you already do: firing (at most once every 2 seconds, so speed
  never pays), firing on the beat, cues, client files landing, starting waiting
  files, time live, saving
- **badges** (12), a **weekly show streak** (one quiet week is covered after four
  shows), a **beat combo** chip, and an **end-of-show recap** (More > Tonight >
  End show and see recap)
- on Launch, Mix and Inspect, rewards are a small chip; the full celebration waits
  until you open More, Uploads or the ring
- **Disconnect all** and **New** now need a press and hold, then confirm
- the PIN screen has a big keypad; client files show four steps and a small
  celebration when they reach you
- settings: **Game layer** on/off, **Sounds** (off by default), **Vibrate on press**

The research behind it is in the doc "Imminence app glow-up research".

To see every screen without Resolume, current look beside new look:
`node dev/build-demo.mjs dev/demo/out --current=<git ref>`, then open
`dev/demo/out/index.html`.

## Setup (Resolume 7.23)

### 1. Turn on Resolume's webserver
1. In Arena/Avenue open **Preferences → Webserver**.
2. Switch on **Enable Webserver & REST API**. Keep the port at **8080** unless something else uses it.
3. Note two things on that page:
   - the **IP address** (for example `192.168.1.20`)
   - the **Root Directory** (the folder the webserver serves files from). If it's empty, set one, for example `Documents/Resolume Arena/Webserver`.

### 2. Copy the app into that folder
Copy the whole **`imminence`** folder from this repository into the Root Directory, so you end up with
`<Root Directory>/imminence/index.html`.

> Don't rename it to `api`: Resolume reserves that name.

### 3. Open it on your phone
Join the phone to the **same Wi-Fi / network** as the Resolume computer and open:

```
http://<IP address>:8080/imminence/
```

for example `http://192.168.1.20:8080/imminence/`.

Then **Add to Home Screen** (Safari: Share → Add to Home Screen; Chrome: ⋮ → Add to Home screen).
It opens full-screen like a real app, with the Imminence icon.

You can open it on several phones and tablets at the same time.

---

## Show-day checklist

- **Use your own router** if you can. Venue and hotel Wi-Fi often blocks devices from talking to each other ("client isolation"). Then the page won't load even though both devices are "on Wi-Fi". A cheap travel router plugged into the laptop fixes it.
- **Give the laptop a fixed IP** (a DHCP reservation in the router) so the bookmark never changes.
- **Windows firewall**: when Windows asks, allow Arena on private networks. If you missed the prompt: Windows Security → Firewall → Allow an app → tick Resolume Arena (Private).
- **Turn on Performance lock** (hold the 🔒 in Launch). It hides every delete/clear/load action, so a stray thumb can't wreck the show. Triggering, faders and tempo still work.
- **Turn off auto-lock** on the phone for the show. If the phone does sleep, the app reconnects by itself within a second or two of waking.
- The red bar at the top means the app has lost Resolume and is retrying. Tap the status dot to retry immediately.

---

## Settings worth knowing (More → App settings)

- **Clip trigger: On release / On touch.**
  - *On release* (default) fires when you lift your finger without moving, so you can scroll the grid safely.
  - *On touch* fires the instant you touch, and supports Resolume's **Piano** trigger style (plays while held). Don't scroll by dragging over clips in this mode.
- **Fader feel: Relative / Jump.** Relative is safer live.
- **Inspector follows selection.** The Inspect tab jumps to whatever is selected in Resolume.

---

## Branding & design

The Imminence gold wordmark (embedded as vector artwork) stays, and its gold is now the reward colour.
Tokens are at the top of `imminence/css/app.css` (the old `--gold-*` names now hold the lime live colour,
so every rule follows):

```css
--gold-2: #C6FF3D;  /* live + main action (lime) */   --sel: #4DD8FF;  /* selected (cyan) */
--xp: #FFC93C;      /* rewards, Imp (gold) */         --up: #A68BFF;   /* client uploads (violet) */
--hold: #FFA53D;    /* waiting for your Start */      --danger: #FF4F64;
--bg: #0A0A12;      --surface-1: #12121D;             /* blue-black ink */
```

Design rules the interface sticks to:

- **One colour, one meaning.** Lime means *live* or *the main action* (TAP, Trigger), gold means *reward*, red means *stop / remove / bypassed*. A live clip is always the brightest thing on screen.
- **Big, reachable targets.** Controls are 44 px or larger (36 px in the dense clip grid), and the things you hit most (tabs, TAP, clips) sit where a thumb lands.
- **Less on screen at once.** Rarely used actions live behind a long-press; the clip tools stay hidden until Resolume is connected.
- **Familiar patterns.** A standard phone tab bar, bottom sheets, segmented controls and switches that behave like the ones on your phone.
- **Instant feedback.** Every touch reacts straight away (press states, haptics on supported phones), and faders show their value as you drag.

The wordmark lives once in `imminence/index.html` (the `imm-wordmark` symbol). App icons are in `imminence/img/`.

---

## How it works

- Plain HTML/CSS/JavaScript with no build step and no internet needed at the venue. Everything is local.
- Live state comes over Resolume's WebSocket (`ws://<ip>:8080/api/v1`). The app subscribes only to the parameters on screen.
- Structural actions (add/remove layers, effects, decks, open/save) use the REST API, so errors are reported back to you.
- Feature detection: newer API features (output snapshots, animation sources, effect renaming) appear when your Resolume supports them. Otherwise they're hidden or explain why.
- Resolume's API doesn't document whether effect positions count from 0 or 1. The first time you remove an effect, the app checks which effect actually disappeared, undoes and retries if it was the wrong one, and remembers the answer. (More → *Reset effect calibration* clears it.)

---

## Development

A mock Resolume server is included so the app can be developed and tested without Arena:

```bash
cd dev
npm install
npm run mock          # → http://localhost:8080/imminence/
npm test              # end-to-end tests in a phone-sized browser (needs Playwright)
node ../tests/cues.cjs            # cue parser and clip search (no browser needed)
node ../tests/cues-dom.cjs        # the cue bar against the mock, in jsdom (npm i jsdom)
node ../tests/game-dom.cjs        # XP, ranks, badges, streak, recap and the safety rules, in jsdom
node ../tests/labels-meaning.cjs  # upload labels (needs FFmpeg) and the meaning search client
```

The tests drive the real UI and check Resolume's state through the REST API. They cover:

- clip, column and layer triggering, and STOP ALL
- switching decks
- faders, bypass and tap tempo
- edit-mode selection and the inspector
- adding, moving and removing effects (with the mock counting effect positions both ways)
- effect parameters and loading sources
- dropped-connection recovery
- performance lock

The mock follows the official API reference and Resolume's own open-source example app. Behaviour on a real Arena
can still differ in details. If anything misbehaves, the browser console (`[IMM]` lines) says which request failed.
