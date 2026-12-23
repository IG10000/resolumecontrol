# Imminence: your VJ app and client uploads

Since December 2026 this folder runs **one app** for you: the Resolume
controller (Launch, Mix, Inspect, Library, Uploads, More) and the client
uploads, at one address with one PIN. Start it on the Resolume computer and
open `http://<this-pc-ip>:8090/vj` on your phone. Clients use their own link,
`http://<this-pc-ip>:8090/`. Your old address, `/admin`, now opens the Uploads tab.

The app talks to Resolume through this program, so your phone only needs this
one address. Your PIN keeps clients (and anyone else on the Wi-Fi) away from
the show controls. A phone stays logged in for 30 days, and **More > Upload
settings > Log this phone out** ends it.

## Client uploads (Drop)

Clients send content from their phone. Drop converts it for Resolume, shows
them exactly how it looks on your real screens, and puts it in an **UPLOADS**
column on the layer that feeds the screen they picked. Nothing plays until you
fire it.

How it works, in one line: phone uploads to a small program on your Resolume
computer → FFmpeg converts it (DXV, or HAP Alpha when it has transparency,
PNG for pictures, WAV for sound) → Drop tells Resolume to load it into a free
UPLOADS cell, not playing.

- Clients join with your event code. You watch it all in your app's Uploads tab.
- Uploads of any size carry on after Wi-Fi drops or the page closes.
- The preview uses your Advanced Output setup, slice by slice.
- The picture is sized to the screen before it reaches Resolume (Fit, Fill or
  Stretch, the client's choice), and the clip is placed on that screen's area.
- A second upload for the same layer goes to a new column, UPLOADS 2, and so on.
  Drop only adds columns at the end and only fills empty cells, so nothing that
  is playing is touched.
- Uploaded clips are orange, named "Client · file name", and set to ignore
  column triggers.
- **Big files wait for your Start.** Converting a big file takes CPU from
  Arena, so a file of 500 MB or more waits until you press **Start**. An amber
  bar shows on every tab of your app ("Big file waiting", with the file, its
  size and the client), and the Uploads tab gets a count. Press **Start** when
  your PC stats look calm, or **Start all** for several (they convert one at a
  time). The client's phone says "Waiting for the VJ to start it". Change the
  size, or make every file wait, or none, in **Uploads > Upload settings**.
  The bar shows only while your app is open, so glance at it between songs.

**Never fire the UPLOADS column header.** Fire uploaded clips one at a time.
The empty cells in that column can stop what's playing on those layers. The
controller app asks before firing a column named UPLOADS.

## Set it up on the Resolume computer (once)

Do these in order. Each step says what you should see.

1. Open the Start menu, type **cmd**, and open **Command Prompt**.
   You see a black window.
2. Type `winget install OpenJS.NodeJS.LTS` and press Enter. Wait until it says it's done.
   You see "Successfully installed".
3. Type `winget install Gyan.FFmpeg` and press Enter.
   You see "Successfully installed". This is the full FFmpeg build, which can make DXV and HAP.
4. Close the Command Prompt window and open a new one (so it finds the new programs).
5. Type `ffmpeg -version` and press Enter.
   The first line says `ffmpeg version 8` (or 7.1 or newer). If it says "not recognized", restart the computer and try again.
6. On the Resolume computer, open https://github.com/IG10000/resolumecontrol in a browser
   (it's public, no sign-in needed). Press the green **Code** button, then **Download ZIP**.
   You get a file called `resolumecontrol-main.zip` in Downloads.
7. Unzip it somewhere simple, like `Documents\Imminence`.
   You see the folders `drop` and `imminence` inside. Keep them side by side.
8. In Resolume Arena, open **Preferences**, go to **Webserver**, and turn it on (port 8080).
9. Open the `drop` folder and double-click **start-imminence.cmd**.
   A window opens and says **IMMINENCE is running**, with your app's address, your PIN, the client link and the event code.
10. If Windows asks about the firewall, tick **Private networks** and press **Allow access**.
11. On your phone (same Wi-Fi), open the **Your app** address from that window, for example `http://192.168.1.20:8090/vj`. Type the PIN.
    You see Imp, then the clip grid from Resolume. Add it to your home screen for a full-screen app.
    Open the **Uploads** tab, then **Resolume, FFmpeg and disk**: Resolume shows its version, FFmpeg says it makes DXV.
12. In **Uploads**, open **Screens and layers**, pick your setup in the list and press **Load**.
    (Drop finds the files in Documents > Resolume Arena. You can also press **Upload a file**.)
    You see each screen with a small map of where it sits.
13. Next to each screen, pick the layer that feeds it, then press **Save screens**.
    Only screens with a layer show up for clients.
14. Under **Upload settings**, type the event name and press **Save settings**.

Before each event: start Imminence (step 9), check step 11, and give clients the
link and the code from the Uploads tab. Press **New code** after the event so old
guests can't send any more.

Your phone and the clients' phones must be on the same Wi-Fi or network as the
Resolume computer.

## Test it before a real event

0. **One app.** On your phone, open the app address and type the PIN. Launch shows your clips, a tap fires one in Resolume, and the BPM matches Arena. Then open Uploads: it shows the event code.
1. **DXV works.** In Uploads > Resolume, FFmpeg and disk, FFmpeg says videos become DXV.
   If it says No DXV, videos still work but become HAP. Install a newer FFmpeg (step 3).
2. **A phone can send.** On your phone, open the client link, type a name and the code, add a short video, pick a screen and press **Send to the VJ**.
   The phone says **With the VJ**. In Resolume, a new **UPLOADS** column appears at the end, and an orange clip with your name sits on the layer you mapped. It is not playing.
3. **It lands in the right place.** Fire that clip.
   It shows on the screen you picked, framed like the phone preview.
   If it is on the right screen but too high or too low, tick **Flip up and down** in Settings, save, and press **Load again** on the upload. Tell me if that was needed.
4. **Playing clips are safe.** Play something on the same layer, then send another file from the phone.
   A column **UPLOADS 2** appears. What was playing keeps playing with no blink.
5. **Your selection stays.** Select a clip in Resolume, then send a file.
   Your selected clip is still selected after it loads.
6. **Transparency.** Send a PNG or video with a see-through background.
   The Uploads tab shows HAP Alpha or PNG, and you can see layers below it through the empty parts.
7. **Big file and dropped Wi-Fi.** Send a large file (1 GB or more). Halfway, turn the phone's Wi-Fi off, wait 10 seconds, turn it back on.
   The upload carries on from where it stopped.
8. **The guard.** In Launch, tap the teal **UPLOADS** column header.
   It asks before firing. Press cancel.
9. **The PIN.** On a second phone, open the app address without typing the PIN.
   It shows the PIN screen and no clips. The client link still works on that phone.
10. **Big file waits.** In Uploads > Upload settings, set "Files that wait for your Start" to **Every file** and save. Send a short video from a phone.
    The amber bar appears at the bottom of your app with the file's name, and nothing new appears in Resolume. Press **Start**: it converts and lands in UPLOADS. Set it back to **Big files only** and save.

## Good to know

- Converted clips are saved in `Documents\Imminence Drop\media\<event>\<client>`.
  Change the folder in Settings if you want them on another drive.
- Converting uses spare CPU at low priority, one file at a time.
- Files Drop can't use (PDFs, documents, playlists) are refused with a plain message on the client's phone.
- If Resolume is closed when a clip is ready, Drop waits and loads it when Resolume is back.
- Options for start-imminence.cmd: `--port 8090`, `--resolume 127.0.0.1:8080`, `--pin 123456` (changing the PIN logs every phone out), `--data "D:\Drop"`.
- The old way still works for show control only: copy the `imminence` folder into Resolume's webserver folder and open `http://<pc-ip>:8080/imminence/`. That copy has no uploads; its Uploads tab points you to the full app.

## For development

```
cd dev
npm run test:drop      # needs ffmpeg and ffprobe on PATH
npm run mock           # mock Resolume on 8080
npm run drop -- --resolume 127.0.0.1:8080   # then open http://localhost:8090/vj
node build-demo.mjs   # every screen running on sample data, in dev/demo/out
```
