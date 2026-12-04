---
description: Guided process for a short launch film of any product, rendered from code in the user's own video folder (storyboard, preview sheet, render, sound, delivery copies). Plain questions, one recommended path; no paid generators without approval.
---

# /growth:launch-film — Make a Launch Film

Make a short film about a product, rendered from code. The user answers a few plain questions; you copy a starter kit
into their video folder, fill it with their product's words, show a preview sheet, then render, add sound and prepare
delivery copies. The kit takes one inputs file, `film.json`. Its sample describes a made-up product.

The paid sibling is **`/growth:ad-video`** (generated video ads through a paid API). This skill makes no
paid calls.

> **Remotion is never a product dependency.** It is installed into the video folder the user chooses,
> never into the product's own repository (Step 1 enforces that). See ADR-0043.

## Input

`$ARGUMENTS` — optional: the path of the video folder. If absent, ask for it.

## How to talk to the user

- Plain words, one question at a time.
- Ask **at most five questions** before the user sees the first preview (the five marked **Question** below).
- Every stop offers **one recommended path** the user can accept with "OK". Changes are welcome; do not lay out menus.
- Do not promise how long a step will take or how good the result will be.
- **Never invent a product fact.** Take facts from the user or from the product's own files (read only). If you
  cannot find one, leave the claim out or ask.
- Work only inside the video folder. Nothing personal goes on screen (names, emails, user names in paths, private messages).
- No sign-ups, purchases or paid calls without the user's explicit yes.

## Procedure

### Step 1: Choose the video folder (the only gate)

**Question 1.** Recommend one concrete new, empty folder outside the product's repository.

1. Ask the user where the video project should live.
2. **Check where the folder lives.** This protects the framework's own dependencies: the renderer must
   never become one of them. First find the framework's root: run `git rev-parse --show-toplevel` in the project
   where this skill is running (the checkout that holds `scripts/growth/launch-film-kit.js`). Then run
   `git -C <folder> rev-parse --show-toplevel` and compare the two; for a folder that does not exist yet, run it on
   the nearest existing parent.
   - `fatal: not a git repository` (exit 128) for the chosen folder: it is outside any repository. That is fine;
     go on. This applies to that message only; if git fails some other way, show the message and stop.
   - Same root (inside the framework's own repository): **STOP** and ask for another folder.
   - Anywhere else: suggest a separate folder so Remotion stays out of the user's app dependencies
     (advice, not policy). The user decides.
3. Before installing anything, state the renderer licence. The scaffold pins Remotion 4.0.536, and this
   wording covers that version. Remotion is free for individuals, for for-profit organisations with up to
   3 people, for non-profits, and for evaluators not yet using it commercially. A Company License is
   required for everyone else (for-profit organisations with a combined headcount of 4 or more).
   The licence changes in Remotion 5.0 (`LICENSE.md` line 3).
   Licence terms: https://www.remotion.dev/docs/license/terms
   Accessed 2026-10-31. Re-check the page before relying on it; terms can change.
4. The folder is the one hard gate: if the check says STOP, nothing else happens. Do not download anything outside it.

Prerequisites on PATH: Node, `ffmpeg` and `ffprobe`, and a bash shell (Git Bash on Windows). The renderer
needs a headless browser (a browser with no window). It is a free download into the video folder, made on the
first `npm run sheet` (or the first render).

### Step 2: The product, in a few answers

**Question 2.** Recommended: "Point me at your product's docs (a README or a product page file) and I will draft
the brief from them." Without docs, ask in the same message for: the product's name, what it does in one sentence,
who it is for, and what the viewer should do next.

**Question 3.** Show the brief for OK: product, who it is for, the one thing to remember, what to do next. Mark
anything you could not find in the product, and do not fill it in yourself.

### Step 3: Storyboard and sound

Draft the storyboard in the conversation first. Nothing is written yet: the copier in Step 4 refuses a folder that
already holds one of the kit's files, `STORYBOARD.md` included.

- Scene types: `title`, `line`, `feature` (a screenshot is optional), `screenshot` (needs an image) and `end`.
- Recommended shape: title, one line that states the problem or the promise, a few features or screenshots, end.
- Name the product early. One idea per scene, in plain words.
- Seconds per scene come from the words on screen. Work them out by the kit's rule, in this order:
  1. Count the words (anything separated by spaces) in all of the scene's text together: `title` and `end`: text
     and sub; `line`: text; `feature`: title and text; `screenshot`: caption.
  2. Base 2 s, plus 0.3 s for each word past four.
  3. Minimum 2.5 s for a `title` or `end` scene, 1.5 s for the others.
  4. Add the scene's `hold` seconds, if it has any.
  5. Round **up** to a whole number of beats. A beat is 60 / bpm seconds (0.5 s at the default 120 bpm).

  Example: a title "Pebble Notes" with the sub "Keep small thoughts before they slip away." has 9 words:
  2 + 5 x 0.3 = 3.5 s, already on a beat. The review sheet (Step 5) shows the kit's own numbers; if they differ
  from your table, the kit's win: correct the table and tell the user.

**Sound.** Recommend music **generated in code** by the kit. The other routes:

- **Their own file**, recorded in `CREDITS.md` before use.
- **A free-licence pack** item, with its licence and URL recorded in `CREDITS.md`. Read the licence on the item's
  page at download time; the guide lists sources to start from.
- **Paid generators** (music, sound or voice): only with the user's explicit yes. They cost money and need
  accounts; never sign up or spend on the user's behalf.

**Question 4.** Show the storyboard as a table (scene, what is on screen, seconds), the total, and the sound
recommendation, for one OK. Screenshots are optional: say which scenes would use one; without them, features show
a plain drawn panel.

### Step 4: Copy the kit and install

Never overwrite the user's files. If `package-lock.json` or `node_modules/` already exist in the folder, **STOP**
and suggest a new empty folder (the install step rewrites them).

**Question 5.** Say that you will copy the kit and install its packages into the folder, repeat the renderer licence
from Step 1, and ask for OK. Then:

```
node <framework>/scripts/growth/launch-film-kit.js --to <folder> --dry-run
node <framework>/scripts/growth/launch-film-kit.js --to <folder>
```

`<framework>` is the framework's root folder. The first command only lists what would be written. The copier
refuses a folder inside the framework's repository, a link or junction on the target path, and existing files (it
lists them and writes nothing). On a refusal, show its message and suggest a new empty folder; do not copy the
files by hand to get around it.

In the video folder run `npm install`. It may report vulnerabilities in the renderer's own dependencies. Do not run
`npm audit fix --force`: it replaces the pinned versions. Keep the pins, and tell the user what was reported. After the install, read `node_modules/remotion/LICENSE.md`; it governs this
install. The terms page linked above may describe the terms of a later Remotion version than the one the kit pins.

Now save what the user approved:

- `STORYBOARD.md`: the brief and the scene table.
- `FACTCHECK.md`: one row per claim, checked against the product. Remove or narrow anything not confirmed, and tell
  the user what changed.
- `film.json`: name, product, colours, scenes and sound. Keep the kit's colours unless the user gave their own.
- Screenshots go in `public/screenshots/` and are named in `film.json` as `screenshots/<file>.png`.
- `CREDITS.md`: a row for every asset the film uses.

The folder's `README.md` explains its commands.

### Step 5: Preview sheet

Run `npm run sheet`. It writes `out/sheet.jpg`, one frame of every scene. Look at it yourself first, then show it
with this checklist:

- Text is inside the safe area.
- No text is smaller than the kit's floor: capital letters 28 px high on a 1080p frame (`MIN_TEXT_PX` in
  `src/layout.ts`, a font size of about 39 px). The kit's own text does not go below it, and the sheet is scaled
  down, so do not judge this by eye there. Text inside a screenshot is not covered: if it has to be read, check its
  capital letters against the same height, or crop closer.
- Every claim is true of the product (`FACTCHECK.md`).
- Plain words.
- The product is named early.
- Nothing sits idle on screen.

Recommend one next move: the fix you would make, or "render it". Change `film.json` and run the sheet again until
the user says OK. `npm run studio` previews motion.

### Step 6: Render, sound, assemble

```
npm run render      # out/picture.mp4
npm run sound       # generated music only: out/audio/score.wav, as long as the picture
npm run assemble    # out/<name>.mp4
```

With the user's own file or a pack item, put it in `audio/`, add its `CREDITS.md` row, set
`"sound": { "source": "file", "file": "audio/<file>", "volume": 0.9 }` in `film.json`, and skip `npm run sound`.
`npm run assemble` stops if a used audio file has no credits row.

Check that the output file exists and is new, then ask the user to watch and listen to it.

- Words or timing changed: run render, sound (if generated) and assemble again.
- Renders run out of memory: add `--concurrency=<n>` to the render script and lower it.

### Step 7: Fresh-eyes pass (optional)

Recommended before publishing. Give a fresh agent, with no knowledge of the product or this conversation, only
`out/sheet.jpg` and a plain description of what is on screen, scene by scene. Ask what it understood and where it got
lost. Compare with the brief and the fact check, fix one round, and leave decisions about content to the user.

### Step 8: Delivery copies

`npm run release -- <master.mp4> <out-dir> <name> <capBytes> <audioK> <maxVideoK>` encodes a size-capped 720p copy.
Run it in the video folder; use this command, not the script by hand.
Master, out-dir and name are all relative to `out/`: the master is a relative path; out-dir and name are plain names
(no `/`, `\`, `..` or drive letter).

Do not work out a bitrate yourself. Check your channel's current limit, then pass three numbers: the size cap in
bytes, the audio bitrate and the highest video bitrate (both in kbit/s; the table below gives them). For a 10 MB cap
with the table's 64k audio and 600k video:

```
npm run release -- <name>.mp4 share <name>-small 10000000 64 600
```

This writes `out/share/<name>-small.mp4`. The script works out the video bitrate from the cap and the film's length,
never above your ceiling. It then checks the real size: if the copy is over the cap it re-encodes once at a lower
video bitrate, and if it is still over it stops with an error naming the file, its size and the cap. A copy over the
cap is never left under the final name.

Web copy (no size cap), run in the video folder: `ffmpeg -i out/<name>.mp4 -c:v libx264 -preset slow -b:v 6000k -maxrate 7500k -bufsize 12000k -pix_fmt yuv420p -c:a aac -b:a 160k -ar 48000 -movflags +faststart out/web.mp4`.

Delivery size table:

| Copy | Encode settings | Size cap | Source |
|---|---|---|---|
| Master | 1080p, crf 18 | none of ours; the platform's upload limit applies | check the platform |
| Web / self-host | 1080p, about 6 Mbps (maxrate 7.5M) | none | n/a |
| GitHub issue / pull request / comment video attachment | 720p two-pass, about 600k video + 64k audio | 10 MB when the repository is on a free GitHub plan, 100 MB on a paid plan | docs.github.com, Attaching files page, accessed 2026-10-31 |

Keep `out/` and any `.mp4` out of git history (the kit gitignores `out/`). Attach or upload the right copy where the
target platform expects it; for a repository, use that host's release or attachment mechanism rather than committing
the file. The user publishes.

## Out of scope

Anything from the framework's own film (its scenes, wording, characters or sounds); a renderer dependency in the
product; paid calls without the user's explicit approval (paid video ads are `/growth:ad-video`).

## Related

`_guides/LAUNCH_FILM_GUIDE.md` (tool-agnostic version with the dated fact-check table);
ADR-0043.
