# Laser Engrave Studio (web version)

Put an engraving pattern onto a photo of an object and download LightBurn-ready files at the **exact real size**.
Everything runs inside the web browser: no install, no Python, no account. Photos never leave the computer.

Works in **Chrome or Edge** on Windows and Mac, and in Safari/Chrome on phones. After the first visit it also works **offline**.

---

## For your friend: how to use it (copy and send this part)

**First time**
1. Open the link in **Chrome** or **Edge**.
2. Wait for the blue bar at the top ("Getting the auto-outline tool ready…") to finish. This happens once only (about 60 MB).
3. Optional, but nice: in Edge or Chrome, click the **Install** icon at the right end of the address bar (a small monitor with an arrow), or use the **⬇ Install as an app** button. This puts a **Laser Engrave Studio** icon on the desktop and in the Start menu, and it opens like a normal program.

**Every job**
1. Type a project name and click **➕ New project**.
2. **Step 1 · Object photo.** Click **📷 Choose the object photo**. The app outlines the object by itself. Then drag a line along the ruler in the photo (for example from 0 to 10 cm), type how long it is, and click **✔ Set the size**.
3. **Step 2 · Outline.** Blue is where the design goes. With **✂ Remove a part** selected, click on holes, pins, stamped text and logos to leave them bare. Zoom with the mouse wheel for small parts. **🧽 Paint out** and **🖌 Paint in** fix edges by hand. **↶ Undo** works too (or Ctrl+Z).
4. **Step 3 · Design.** Click **🖼 Choose the design image**. Move the slider until black shows what should be engraved. Tick **Repeat** to fill a big area with a pattern.
5. **Step 4 · Place.** Drag the design to move it. Use the sliders, or type the **Pattern width** in mm, and set **Rotate**.
6. **Step 5 · Export.** Click **⚙ Create the files**, then **⬇ Download all (zip)**. The files go to the **Downloads** folder.
7. To keep the project or send it to someone, click **💾 Save project file** (top right). To reopen it later, click **📂 Open a saved project file** on the start screen.

**In LightBurn**
- **File → Import** the `.svg`. It arrives at the right size. **Black** is the design; **red** is the outline for framing (turn its *Output* off so it doesn't burn).
- Or import the `.png` for image engraving. Its DPI is saved inside, so it arrives at the right size as well.
- Always compare LightBurn's size with the `_size.txt` file, and run a frame before burning.

**Photo tips**
- Shoot **straight on**, phone parallel to the surface. A tilt makes the size wrong.
- Lay the ruler **right next to the object, at the same height** as the surface being engraved.
- Use a plain background that contrasts with the object (black part on white paper, shiny part on dark cloth), and soft even light without glare.
- Stand back a little and zoom 2× rather than getting very close.

---

## What may behave differently on Windows

- **Use Chrome or Edge.** Firefox works, but it can't "install" the app as a desktop icon.
- **iPhone photos (.HEIC)**: Windows browsers can't open these. Either set the iPhone camera to *Settings → Camera → Formats → Most Compatible*, or send the photos as JPG. The app shows a clear message if this happens.
- **Speed**: the first outline of each photo takes about 2–8 seconds depending on the computer. Later taps are quick.
- **Storage**: projects are saved inside the browser on that computer. Clearing the browser's history/"site data" deletes them, so use **💾 Save project file** for anything important.
- **Downloads**: Edge/Chrome may ask where to save, or show the files in the downloads bubble at the top right.
- **Offline**: after one full visit (blue bar finished), it opens and works with no internet, as long as he uses the same browser.

---

## Updating the app

Ask Claude for the change. Claude edits the files, tests them, bumps `VERSION` in `sw.js`, and pushes to GitHub. GitHub Pages republishes within a minute or two, at the same link. Your friend gets the new version the next time he opens the app while online (sometimes it takes a second reopen).

## Developer notes
- Test locally: `python3 tools/dev_server.py 8090`, then open http://localhost:8090
- Check exported files: `python tools/verify_exports.py <folder>` (needs Pillow)
- Force the backup (non-AI) outline method for testing: in the browser console, `localStorage.setItem("les_force_basic","1")`
- Code: `js/app.js` (interface), `js/segment.js` (AI + fallback outline), `js/imgproc.js` (mask helpers), `js/exporter.js` (SVG/PNG/zip), `js/store.js` (saving), `sw.js` (offline), `vendor/` (third-party, see vendor/README.md).
