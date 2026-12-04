---
guide: LAUNCH_FILM
anchor: none
shape: walkthrough
timing: reference
lead_time: "none (the first preview sheet or render downloads the renderer's headless browser)"
---

# LAUNCH_FILM_GUIDE.md — Making a Launch Film With Code (for Total Newbies)

> **Part of the MC launch-guide library** (`_guides/`). Read **`README.md`** first for the shared rule about what only YOU can do versus your AI.
>
> **Who this is for:** you want a short launch film (a product video) built from code instead of a video editor, for any product, and you want it small enough to attach where people will watch it. This guide gives the process: what to decide, in what order, and how to check it.
>
> **Agent version:** `/growth:launch-film` walks these steps with you, with one recommended path at each stop. **Paid generated video ads** are a different tool: `/growth:ad-video`.

---

## 1. What you are building

A **video folder** on your machine, separate from your product's code. In it you keep the film's inputs and source, the rendered files (`out/`), the assembly scripts and a credits file. A renderer turns code into video frames; ffmpeg adds the sound and encodes the copies you deliver.

> 🧒 Think of it as a tiny film studio in a folder. Your product's repository is the shop; the studio is next door, so nothing in the shop depends on the studio's tools.

**Rule: the video folder must NOT be inside the framework's own repository.** This keeps the renderer out of the framework's dependencies. Find the framework root with `git rev-parse --show-toplevel`, run in the checkout that holds `scripts/growth/launch-film-kit.js`. Then run `git -C <folder> rev-parse --show-toplevel` and compare (for a folder that does not exist yet, check its nearest existing parent); if they match, pick another folder. `fatal: not a git repository` (exit 128) for your folder means it is outside any repository, which is fine: go on. Anywhere else, a separate folder is still advised so the renderer stays out of your own app's dependencies (advice, not policy).

Ground rules for the folder: product facts come only from the product itself or its owner; nothing personal goes on screen (names, emails, user names in paths, private messages); nothing is bought or signed up for without the owner's yes.

## 2. Pick a renderer (and read its licence first)

This guide is tool-agnostic. Any code-driven renderer works if it can output numbered frames or a video file. The worked example below names **Remotion** (React-based), the renderer the starter kit uses.

Remotion says it "is free to use for individuals and companies up to three people" (https://www.remotion.dev/license, accessed 2026-12-03). Its full terms: https://www.remotion.dev/docs/license/terms.

**Remotion licence, stated honestly.** The kit pins Remotion 4.0.536, and this wording covers that version. It is free for individuals, for for-profit organisations with up to 3 people, for non-profits, and for evaluators not yet using it commercially. A Company License is required for everyone else (for-profit organisations with a combined headcount of 4 or more). The licence changes in Remotion 5.0 (`LICENSE.md` line 3).

Licence terms: https://www.remotion.dev/docs/license/terms

Accessed 2026-10-31. Read the page yourself before you install, and after the install read `node_modules/remotion/LICENSE.md`; it governs this install. The terms page may describe the terms of a later Remotion version than the one you installed. If you need a Company License, budget for it or choose a different renderer.

## 3. Tools you need

| Tool | Why |
|---|---|
| Node | runs the renderer and the audio scripts |
| ffmpeg **and** ffprobe on your PATH | assembly, loudness, encoding |
| bash (Git Bash on Windows) | the assembly scripts |

The renderer also needs a headless browser (a browser with no window). It is a free download into the video folder, made on the first preview sheet (`npm run sheet`) or first render.

## 4. Decide what the film says

Write these down before any code.

1. **Brief:** the product, who it is for, the one thing a viewer should remember, and what they should do next.
2. **Storyboard:** one row per scene: what is on screen, the words, and how long it stays. Name the product early. One idea per scene, in plain words.
3. **Seconds per scene:** count all the words of the scene's text together (title and end: text and sub; line: text; feature: title and text; screenshot: caption). Take 2 s plus 0.3 s for each word past four, with a minimum of 2.5 s for title and end scenes and 1.5 s for the others. Add the scene's `hold` seconds, if any, then round **up** to a whole number of beats (60 / bpm seconds; 0.5 s at 120 bpm). The kit's review sheet shows its own numbers; if they differ from yours, the kit's win.
4. **Fact check:** list every claim and check it against the product itself: confirmed, partly, or not found. If there are no docs to check against, the owner's answer is a valid source: record it as "owner's answer, <date>". Narrow what is only partly true and remove what you cannot find.

The film should make sense with the sound off.

## 5. Set up the project

The starter kit is copied into your video folder, where it becomes your own files:

`node <framework>/scripts/growth/launch-film-kit.js --to <folder>`

`<framework>` is the framework's root folder. Add `--dry-run` to see the list first. The copier will not write over existing files. Then run `npm install` in the video folder (it may report vulnerabilities in the renderer's own dependencies; do not run `npm audit fix --force`, which replaces the pinned versions; keep the pins) and fill in `film.json` (your product's name, words, colours, scenes and sound). `STORYBOARD.md` and `FACTCHECK.md` hold the work from section 4; the folder's `README.md` explains its commands.

Rules that matter if you build your own project instead:

- Every `remotion` and `@remotion/*` package is pinned to **one identical exact version** (no `^`, no `~`). Mixed versions break renders.
- Self-host fonts with `@fontsource/*` so renders are the same offline and on every machine.
- Read every word and colour from one inputs file, and keep layout and timing in shared modules.
- Keep scenes repeatable: no clock, no unseeded randomness, fonts loaded before the first frame.

## 6. Preview, then render

1. **Sheet first.** `npm run sheet` makes one image with a frame of every scene. Check it: text inside the safe area, no text smaller than the kit's floor (capital letters 28 px high on a 1080p frame, about a 39 px font; the kit's own text keeps to it, but text inside screenshots is yours to check), every claim true of the product, plain words, the product named early, nothing idle on screen.
2. **Then video:** `npm run render` writes `out/picture.mp4`. The render uses `--gl=angle` (needed for WebGL content and the reliable choice on Windows) and `--crf=16` (intermediate quality; the final encode sets delivery quality). If renders run out of memory, add `--concurrency=<n>` and lower it.

## 7. Sound and music

Decide this with the storyboard. Record every asset in `CREDITS.md` before you use it: file, source, licence, where to find it (URL) or "made by me", and date.

- **Generated in code (recommended):** `npm run sound` writes music as long as the picture. There is no third-party file to license, and you run it again when timing changes.
- **Your own file:** put it in `audio/`, add its credits row, and name it in `film.json`.
- **Free-licence packs:** check the licence of each item at download time and record it. Places to look:
  - **jsfxr** for 8-bit sound effects (The Unlicense).
  - **Kenney packs** (CC0). Keep each pack's licence file with the files. The Kenney logo is reserved and is not covered.
  - **Mixkit** items showing the Free licence only. Check each item; do not assume.
- **Paid generators** (music, sound or voice): only with your explicit approval. They cost money and need accounts.

## 8. Assemble and encode

`npm run assemble` checks the credits, joins the picture with the sound, sets loudness in two passes (measure, then apply) with a limiter, and encodes the master (libx264, crf 18, yuv420p, AAC 192k, faststart) to `out/<name>.mp4`. Watch and listen to the result.

Traps worth knowing if you write your own script:

- Take a clip's duration from its **video** stream, not the container; a container can include an audio tail and drift sync.
- A two-pass encode needs a pass 1 that writes nothing. Use `-f null -`; a file named `NUL` is created as a real file on Linux and macOS.
- Strip carriage returns (`tr -d '\r'`) from lists edited on Windows.

**Fresh eyes (optional):** show someone who knows nothing about the product, a person or a fresh AI agent, the sheet and a plain description of the screen. Ask what they understood and where they got lost, then fix one round.

## 9. Delivery copies

**Bitrate, not resolution, sets file size.** Check your channel's current limit first. With the kit you work out no bitrate: run `npm run release -- <master.mp4> <out-dir> <name> <capBytes> <audioK> <maxVideoK>` (paths are relative to `out/`), passing the cap in bytes and the audio and video ceilings in kbit/s from the table. The script works out the rest.

If you write your own script, to hit a size cap: total bitrate ≈ cap × 8 / duration; target video bitrate ≈ cap × 8 / duration − audio bitrate, with a margin. Then check the real size: if the copy is over the cap, re-encode once at the video bitrate scaled by (cap / actual size) × 0.95; if it is still over, stop and report the file, its size and the cap.

| Copy | Encode settings | Size cap | Source |
|---|---|---|---|
| Master | 1080p, crf 18 | none of ours; the platform's upload limit applies | check the platform |
| Web / self-host | 1080p, about 6 Mbps (maxrate 7.5M) | none | n/a |
| GitHub issue / pull request / comment video attachment | 720p two-pass, about 600k video + 64k audio | 10 MB when the repository is on a free GitHub plan, 100 MB on a paid plan | docs.github.com, Attaching files page, accessed 2026-10-31 |

Keep the rendered video out of git history (gitignore `out/`) and attach or upload each copy where the target platform expects it.

## 10. Fact-check table

Every number or licence claim above that comes from outside this repo, with where it came from.

| fact | value | source | accessed |
|---|---|---|---|
| Remotion licence, free use | Version 4.0.536: individuals, for-profit organisations with up to 3 people, non-profits, evaluators not yet using it commercially; changes in Remotion 5.0 | https://www.remotion.dev/docs/license/terms | 2026-10-31 |
| Remotion licence, Remotion's own summary | "is free to use for individuals and companies up to three people" | https://www.remotion.dev/license | 2026-12-03 |
| Remotion Company License | Required for everyone else (for-profit organisations with a combined headcount of 4 or more) | https://www.remotion.dev/docs/license/terms | 2026-10-31 |
| GitHub video attachment on an issue, pull request or comment | 10 MB when the repository is on a free GitHub plan, 100 MB on a paid plan | https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files | 2026-10-31 |
| Kenney assets | CC0; attribution not required; logo reserved | https://kenney.nl/support | 2026-10-31 |
| Mixkit Free licence | Commercial use without attribution for items marked Free; Restricted items are non-commercial; check each item | https://mixkit.co/license/ ; https://mixkit.co/llm-info/ ; https://mixkit.co/free-sound-effects/ | 2026-10-31 |
| jsfxr | The Unlicense (public domain) | https://github.com/chr15m/jsfxr | 2026-10-31 |

## 11. Before you hit publish

- [ ] The video folder is outside the framework's own repository.
- [ ] You read the renderer licence and, after the install, `node_modules/remotion/LICENSE.md`.
- [ ] Every claim in the film is true of the product.
- [ ] Nothing personal is visible on screen.
- [ ] Every asset has a line in `CREDITS.md` with source URL and licence.
- [ ] You checked the real upload limit of each place you will attach the film.
- [ ] No paid generator ran without your approval.
