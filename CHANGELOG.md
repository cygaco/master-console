# Changelog

All notable changes to Master Console are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

Where a capsule's notes were left as the generated placeholder at release time, the entry below says so rather than inventing content — the capsule and the commit history are the record. The engineering ledger, with the per-sprint release rows, is [RELEASES.md](RELEASES.md).

## [Unreleased]

## [2.7.3] — 2026-12-16

A patch release. 2.7.2 was cut privately and not published; 2.7.3 carries its changes, listed in the [2.7.2] and [2.7.1] entries, and adds the fixes of the same kind listed below.

### Fixed
- **The app scaffold could copy a file someone else had placed into your product.** In every public version, from the first to 2.7.0, the app scaffold that the guided setup and the new-product command write into a new project could copy into the product a file that the folder already held inside Master Console's own templates folder, where the product's build could run it, and could write through a link in the project to a place outside it. In 2.7.3 the scaffold copies only the template files Master Console ships, with their shipped contents, and writes nothing through a link or outside the project.
- **An install or an update could write through a linked folder.** Before 2.7.3, when a folder above one of Master Console's own files in the project was a link (on Windows, a junction), an install or an update wrote Master Console's files through that link, possibly to a place outside the project, and Master Console could then run a file placed beside them. In 2.7.3 an install and an update both stop on such a folder before they write anything; a linked folder that holds only documents does not stop an install, and the install does not write those documents through the link.
- **The new-product command could copy a file someone else had placed into the new product.** Before 2.7.3, the new-product command copied every file in Master Console's own templates folder for new products into the new product's repository, committed it, and could push it. In 2.7.3 it copies only the template files Master Console ships, with their shipped contents, and otherwise stops before it creates or commits anything.
- **The launch-film command could copy a file someone else had placed into the video project it makes.** Before 2.7.3, the launch-film command copied every file in its templates folder into the video project, which you then install and run. In 2.7.3 it copies only the template files Master Console ships, with their shipped contents, and otherwise stops before it writes anything.
- **The app scaffold could empty a `.gitignore` it could not read.** Before 2.7.3, when the scaffold could not read a project's existing `.gitignore` (for example for lack of permission), it replaced the file with only its own lines. In 2.7.3 it leaves the file as it is and reports it.
- **The app scaffold's install step could start a program found in the product folder.** Before 2.7.3, on Windows, the scaffold's install step (its `--install` option) could start a program found in the product folder in place of the real npm. In 2.7.3 the scaffold's install step no longer starts a program found in the product folder.
- **Master Console's own backups could write or delete files outside the project.** Before 2.7.3, a restore, and the copy of the current files it takes first, could write a file to a place outside the project or through a link, and could delete a file outside the project, when the backup named such a place; and making a new backup could delete a folder outside the project when the list of older backups named one. In 2.7.3 a restore first checks every file the backup names; if any of them lies outside the project or behind a link, it restores and deletes nothing and says which. A new backup removes only Master Console's own older backup folders.

These concern you if you installed Master Console into a folder you did not create yourself, or ran the guided setup, the new-product command or the launch-film command in such a folder. Update to 2.7.3 for these fixes. Updating does not remove a file that was already in the folder.

This release fixes the problems listed above. Master Console is not hardened against every way a folder prepared by someone else can interfere with it: install and update it only in folders you created yourself or trust.

### Changed
- **An install now also stops when Master Console's templates folder in the project holds a file Master Console does not ship, a link, or one of its own template files with other contents.** Move such files out of the way and run the installer again.
- **An install or an update now stops when a folder above one of Master Console's own files in the project is a link** (on Windows, a junction). It names the folder and changes nothing. It also stops when a link sits at or inside one of the folders where Master Console keeps its own records: `.claude/runtime`, `.claude/agents/.system/dispatch-backups`, `.claude/project`, `.mc` and `.mc-backup`. That includes a link you made there yourself. To go on, move that link out of the project folder (the files it points to stay where they are), then run the install or the update again; if you need those files inside the project, copy them into a real folder there. A linked folder that holds only documents does not stop an install; the install does not write those documents through the link. A project folder that is itself reached through a link, such as a synced folder or a mapped drive, is not stopped for that.
- **The new-product and launch-film commands now stop when Master Console's template files in the project are not the shipped ones.** They stop on a file Master Console does not ship, a changed or linked template file, or a missing install record, before anything is created.
- **The installer's check of which AI tools you are signed in to can be skipped.** With `MC_SETUP_SIGNIN=skip` set in the environment the installer runs in, an install skips that check and prints one line saying so. An install run under Node's own test runner skips it by itself, unless `MC_SETUP_SIGNIN=live` is set. The older spelling of that variable is read too. Otherwise an install checks as before.

## [2.7.2] — 2026-12-15

A patch release. 2.7.1 was cut privately and not published; 2.7.2 carries its changes, the model settings brought up to date, which are listed in the [2.7.1] entry. 2.7.2 adds one fix, to the installer and the update, for a project installed into a folder that someone else prepared.

Cut privately and not published; its changes are published as part of 2.7.3.

### Fixed
- **A folder someone else prepared could have its files run by Master Console.** In every public version, from the first to 2.7.0, an installer you obtained from us, run into a folder you did not create, with the installer's own copy kept outside that folder, could run files that folder already held at Master Console's own paths; on Windows, a program placed in the folder could run in place of the real one during the install; one installer option could delete a file outside the project; and an update could run a project file that no release shipped. Each is fixed in 2.7.2. This concerns you if you installed Master Console into a folder you did not create yourself.

### Changed
- **An install now stops when a file of the project sits at one of Master Console's own paths and differs from Master Console's copy.** Move such files out of the way and run the installer again; if one of them is your project's own file, leave it: Master Console cannot be installed beside it in this version. A project that already runs Master Console moves to a new version with `/mc:update`.
- **`--clean-ghosts` now deletes nothing.** With or without it, the installer reports the files an earlier install record names that this release does not ship: it prints the first ten that are plain files inside the project and counts the rest. Remove only those you know Master Console put there.
- **`/mc:uninstall` says what to do when a reinstall stops.** Files an earlier version left in the project after an uninstall can make the installer stop; its closing note now says to move them out of the way first. Running the installer again still puts back a missing file, as `/mc:health` advises.

## [2.7.1] — 2026-12-15

A patch release from 2.7.0 that brings the model settings up to date. A Google model the 2.7.0 default chains named is no longer served and is replaced; OpenAI's newest model leads the chains of the judging and writing roles, with the earlier model right behind it; the OpenAI default is one model everywhere; the security panel's GPT pass now passes its effort setting in the call; and an update now moves your project's provider defaults when they are ones an earlier release shipped. No new feature.

Cut privately and not published; its changes are published as part of 2.7.3.

### Fixed
- **A Google model that is no longer served is replaced.** In 2.7.0, Gemini 4 Argon (High) was the second entry of twelve default chains and the Google default, and Google's tool no longer lists it. Now Gemini 4 Carbon (High) takes its place in those chains (third in the ten chains that now lead with gpt-6.3-astra, second in the other two), and the Google default is Gemini 4 Neon (High), the model the security reviewer's Google pass already runs.
- **The OpenAI default is one model in every place a call can reach.** In 2.7.0 it was gpt-6.1-sol in some places and gpt-5.6-sol in others. Now it is gpt-6.2-sol everywhere, the model the security panel's GPT pass runs, and a check compares the eight places it names and fails when they disagree.
- **The security panel's GPT pass passes its effort setting in the call.** In 2.7.0 it ran at whatever effort the Codex tool's own settings gave it. Now the call carries the effort the role registry sets for that pass (xhigh).
- **Older model names in places a call reaches are updated**: the consult call, the oneshot fixer and its two model checks, the session assessment's quick call, and the sprint routing classes (which still accept the old names in earlier records).
- **An update moves your project's provider defaults when they are ones an earlier release shipped.** Until now an update changed only the version in your project's own `.claude/manifest.json`, so a project kept the default models of the day it was set up, and a call whose role and request name no model runs that default. Now every update moves a `default_model` that still equals one an earlier Master Console shipped (gpt-5.4, gpt-5.5, gpt-5.6-sol or gpt-6.1-sol for OpenAI; gemini-3.1-pro-high or gemini-4-argon-high for Google) to today's (gpt-6.2-sol; gemini-4-neon-high), and leaves every other value in the file as it was read. Its report names each line as moved, kept or already current, and the update's rollback restores the file. When a default would move but the file is not exactly in the layout the step writes itself (JSON with a two-space indent, Unix line endings and a final newline; for example, a file with Windows line endings), nothing is moved, the dry run shows no move, and the report says so. Right before it writes, the step checks that the file still holds the bytes it read; if not, it writes nothing and the report says so. A value the report prints is shown escaped when it holds anything but plain printable characters. An earlier shipped value you chose on purpose is moved too, because the file cannot tell a choice from a leftover; to keep your values, set `"keepProviderDefaults": true` in the `mc` block of that file.
- **A Google call may run for 600 seconds.** In 2.7.0 the Google tool stopped an answer after 90 seconds (the security reviewer's after 600), which a slower model could not meet. Now every role asks for 600 seconds, cut to the dispatch's own time limit less 30 seconds when that is lower (510 seconds for a call in the foreground), and never below 30 seconds; a valid value set in `AGY_PRINT_TIMEOUT` is used as given. The Google call line in your project's manifest is not what a call uses; when it is the line an earlier release shipped, the update changes it to match, unless `keepProviderDefaults` is set.
- **The retired role name "reviewer" is refused.** In 2.7.0 it paired OpenAI's tool with a Google model. Now the dispatch refuses it by name and names the four reviewer roles.
- **One sentence about the research command now says only what the code does.** The README's "New in 2.6.0" paragraph and the opening paragraph of the CHANGELOG's [2.6.0] entry said the command writes its map "into a git-ignored folder". The command checks that git ignores the map's file, not the folder, and both places now say so.

### Changed
- **OpenAI's newest model, gpt-6.3-astra, leads ten default chains**: the judging roles (beta, director-of-product, director-of-growth, marketing-lead, cabinet) and the writing roles (product-lead, design-lead, copy-lead, conversion-lead, ops-analyst). gpt-6.2-sol follows it at the same effort, then Gemini 4 Carbon (High), then Claude Opus 5.5. Both security places stay on gpt-6.2-sol: on a three-packet test the newer model missed a confirmed security finding that the earlier one found.

### Known issues
- A model that its tool refuses at the moment of the call is not replaced by the next model in the chain: the call fails. The chain is walked only on what is known before the call: the saved sign-in record, whether the lab's tool is installed, the lab's saved list of the models it serves, and the call's shape. So a model a lab stops serving breaks calls until that saved list is refreshed or the settings change.
- The provider-default step checks the file right before it writes, not at the write itself: a save made in that last instant can still be written over.
- An update's rollback does not put back the files the update refreshes in your project's `_mc/` source mirror after its file step: they stay at the new version, and the rollback's report does not name them. This is older than this release: the [2.3.4] entry's "a rollback restores every generated file the update rewrote" says more than a rollback does.
- gpt-6.3-astra's context window is about half of gpt-6.2-sol's (272,000 against 500,000, as OpenAI's tool lists them). Nothing compares a packet's size with the window before the call, so a very large packet that fits the earlier model can fail on the newer one.
- How much of a plan each gpt-6.3-astra call uses has not been measured, and the writing roles are called often.
- The public copy does not carry the `migrations/` folder, so an update whose source is the public copy runs no migration step, including the steps earlier entries describe. The provider-default move above is not a migration step and runs from the public copy.
- The model sweep (`/models:swap`, its find step) compares each lab's saved model list without refreshing it and prints only when the list was fetched, so it can report nothing new from a list that is hours old.

## [2.7.0] — 2026-12-14

A minor release. 2.6.0 was cut privately and not published, and 2.7.0 carries its content, listed in the [2.6.0] entry. It adds version 2 of the research tooling: `/growth:research` for any type of product, a source collector, a source router, and a version 2 research map whose checker can print a copy brief, a planning pull and a hook seed.

### Added
- **A source collector, `scripts/collect-sources.mjs`.** `node scripts/collect-sources.mjs --run <run-folder> --source <a,b,...> --topic "<words>"` reads Hacker News, GitHub issues, the search of Discourse forums you name, feeds you name, Stack Overflow, a search source and an inbox folder you fill, and writes what it read into one new file in the run folder, `collected-sources.json`, with a tally per source of what was read and what was left unread, and why. Each source has a fixed cap; `--cap` only lowers it. In its own code it asks each host at most once a second, reads each host's `robots.txt` first and leaves unread what it disallows (see Known issues), waits out a `Crawl-delay` of up to 30 seconds and leaves a host with a longer one unread, sends GET requests only, with no cookies, never requests reddit.com, its subdomains or redd.it, sends nothing to a host whose name is or resolves to a private, loopback, link-local or other refused address (a fixed list in the code), and follows no redirect. It reads feeds over https only: a feed given as plain `http://` is not read, and nothing is sent for it. When Stack Exchange answers a search with a throttle error, or with results that say the day's quota is used, the Stack Overflow source stops for the run; and when either of the two API hosts it uses, Stack Exchange's and the search service's, answers 429 (too many requests) to the collector's own `robots.txt` request, that host gets no further request in the run (see Known issues). A page it could not read is tallied unread with a reason, never counted as zero. It writes its file only when git says the file is ignored, and never over an existing one (see Known issues). Your topic and query words go to the service of each query it sends, so put no person's name and nothing private in them.
- **A search source that uses your own key.** The collector's `search` source searches, through the Brave Search API, reddit, g2, capterra, trustpilot, amazon, youtube, producthunt, yelp and the sites you name with `--site` (see Known issues), at most 10 items a site and 60 search requests a run. It runs only when you have set `BRAVE_SEARCH_API_KEY` in your environment; without it, each of those sites is tallied unread. The service may bill the key's owner, and the search source has not been run against the live service (see Known issues). The collector puts the key only in a header of the search request. In the topic, excerpts and page addresses it writes to the file, each copy of the key's exact text is replaced with [removed]; a copy in another form, such as percent-encoded, may not be replaced. A key typed into your topic or query words would be sent with them.
- **An inbox for what you read yourself.** With `--source inbox --inbox <folder>`, the collector reads the `.txt` and `.md` files directly inside that folder, one item per file and at most 50 files, keeping at most 2,000 characters of a file of up to 64 KB. It cannot read an image, so a screenshot needs a text transcription beside it. Its screen replaces some contact details and links, not all of them; a name written in plain words passes, and items from the other sources are not screened. What it replaces and what passes is under Known issues.
- **A source router, `scripts/research/source-router.js`.** `node scripts/research/source-router.js --archetype <type>` prints the sources to read for a type of product, highest expected signal first, each with the collector source that reaches it, and a collector command line to fill in, unless no source on the list is left for the collector. The types are `physical_ecom`, `b2b_saas`, `dev_ai_tool`, `consumer_mobile`, `local_service`, `creator_info`, and `hybrid` with `--mix <a,b>` for two of the others. Sources the collector does not reach are listed for the session to read itself (see Known issues). With `--yield <file>` it also reads your project's own notes of what each source gave, and refuses a file that does not have their shape. It reaches no network.
- **Version 2 of the research map.** A version 2 map adds, for each row, the audience it belongs to, who that person is in the purchase, the trigger, the failed substitute, a second feeling, objections, the habit, the mechanism, a copy hook in one fixed form ("If you're tired of <problem>, this is for you.", or with "you are") and whether the before and the after come from one account; and, for the whole map, audience profiles, ranked substitutes, surprises and contradictions, and a tally for each channel read. The checker screens every own-words field the way it screens a version 1 situation and outcome, and also refuses the word "verified" there (see Known issues). It computes the counts for each channel from the map's own sources and rows and refuses a tally that disagrees, and checks that read plus unread equals attempted. Fields such as the project type, how a source was read, the tier and whether a row comes from one account are declared by the run and not checked, and the checker's output says so. Version 1 maps are checked as before.
- **A copy brief, a planning pull and a hook seed.** After a pass on a version 2 map, the checker can print one of three outputs, to standard output only; it writes no file. `--brief` prints the brief's limits first, then, by audience, their own words and the words that turn them off, each row's forces, mechanism and hook, the substitutes, source ids and declared tier counts, then internal cautions such as unread channels and rows that may join two people's accounts. It does not print the map's quote and excerpt fields or page addresses; an own-words field can still hold a short quote whole, or fewer than five words in a row from a quote or excerpt, and a name written in plain words (see Known issues). It is a draft input for a person to check, not copy cleared for publication, and no command puts it into a page, an ad or a tracked file. `--pull --avatar <slug>` prints a planning pull for one audience: the run id, the audience's declared role, and row ids, source ids and source counts, each marked research-only, with blanks a person fills for use now, no or later, why, proposed and approved. `--export-hook-seed` prints one JSON document of the audiences, their rows' own-words fields and the substitutes, marked research-only.

### Changed
- **`/growth:research` works for any type of product and reads with the collector first.** In 2.6.0 it read software sources with the session's own web tools and wrote a version 1 map. Now it names a project type and runs the router, reads with the collector first and with the session's own web tools for what the collector cannot reach, reads in two passes (first by type of product or by the job people are trying to get done, without reading the product's own plans; then competitors and fit), and writes a version 2 map, which it fixes until the checker passes. Nothing checks the order of the two passes, and the session's own web reading is still held to its limits by instruction only (see Known issues). The research method notes in the knowledge library now cover any market, with a card for each source and an ordered list of sources for each type, and the research lead proposes audience profiles as well as rows.

### Known issues
- **The screens do not catch everything personal.** The copy brief's own-words fields pass the checker's screen, which refuses @handles, email addresses, links, domain-shaped words, seven digits with no letter between them, characters outside a short list of punctuation, and five words in a row from a stored excerpt. The copy brief does not catch a person's name written in plain words, or a product or company name. The inbox screen replaces email-shaped text, links that start with a scheme of 2 to 21 characters and "://" or with "www.", @ and u/ handles, and runs of seven or more digits with at most three characters between digits that are neither letters nor digits; a name written in plain words, a number written another way, and an email address or handle broken up by some invisible characters can pass it. Items from the collector's other sources are not screened, so `collected-sources.json` can hold names and handles. The session is told to replace a person's details with initials or a role before it stores an excerpt in the map; no code checks that. Read the brief before you use any of it.
- **A paste the app does not mark counts as typed.** This is unchanged from 2.6.0; see the known issues in the [2.6.0] entry.
- **What the collector enforces in code, and what stays an instruction.** The collector's code holds its own request limits (see Added). Everything else is an instruction to the session that no code checks: its own web reading for what the collector cannot reach (public pages only, about one request a second per site, no sign-in, Reddit only as archive copies or search snippets); treating page text as data, which the session reads while its tools are on; doing the blind pass before the fit pass; replacing a person's details before storing an excerpt; keeping names and private words out of the search words; and keeping the brief's, the pull's and the seed's own-words fields out of the roadmap and any tracked file.
- **The collector can miss a throttle.** When the Stack Overflow source stops on a throttle answer, another source you point at Stack Exchange's API host, such as a feed or a `--site`, can still send requests to it in the same run. The other sources do not stop on a 429 (too many requests) answer to a page or search request: they tally it unread and go on to their next request, still at most one a second per host. A throttle message inside an otherwise normal reply is not noticed. If you give the robots.txt address of the search service's API host or of the Stack Exchange API host as a feed and it answers "too many requests", the collector can still send that host later requests in the same run.
- **One form of robots.txt rule is read too loosely.** A robots.txt rule written with percent escapes and a final $ can be read as allowing a page that a slightly longer rule disallows.
- **No App Store, Google Play or search-suggestion reader.** The collector accepts `appstore` but has no reader for it and tallies it unread, because Apple's `robots.txt` disallows the review-feed path; it has no reader for Google Play reviews or for search suggestions. The router lists App Store and Google Play reviews under the search source, which reaches those sites only when you name them with `--site`, and then returns search snippets; it lists search suggestions under the inbox, where you drop in what a search box shows you.
- **The search and Stack Overflow sources were tested offline only.** The search source has never run against the live service: its tests use a stubbed fetch, since the build held no key. It needs your own Brave Search API key, which the update does not set, and the service may bill you; your use of it is under that service's own terms. The Stack Overflow source was also tested only offline.
- **Git is found through PATH.** Before it writes, the collector asks git whether its file is ignored, removing the same five git variables as the map checker and finding git through PATH, so the limits the [2.6.0] entry lists for the checker's git check apply to it too: someone who can already change the session's environment, PATH or git settings can make it pass for a folder that would be committed. The tests of the collector and of the version 2 map also start git found through PATH: someone who can put a program named git in a folder that comes before git's own on your PATH, or, on Windows, in the folder Node is installed in, could have it run when you run those tests.
- Smaller known issues:
  - When the checker refuses a map, in every output mode, each refusal line goes to standard output and can repeat up to 300 characters of a map value, a page address included. No brief, pull or seed is printed for a refused map.
  - Fewer than five words in a row from a quote or excerpt can print in the brief and the hook seed, and a quote that starts or ends inside a word can slip the five-word rule.
  - Audience slugs and run ids may hold phone-shaped numbers, and they print; a domain-shaped run id in a version 1 map prints in the PASS line; the PASS line prints before the checker refuses a version 2 output for a version 1 map, or an audience slug the map does not have (exit 2).
  - The inbox screen also replaces a domain name that ends in one of a fixed list of endings (such as .com), even where that ending sits inside a longer domain name; the command's text does not say so.
  - Two `--site` names that are the same once each dot becomes a hyphen and the name is cut to 40 characters are one search channel, and only the later one is searched.
  - Nothing deletes a run folder, which now also holds the collector's file; delete it when you no longer need it.

## [2.6.0] — 2026-12-14

A minor release from 2.5.2. It carries a tighter rule for pasted text, under which a skill that deletes, deploys or spends does not run on a name that only sits inside a longer document the app marks as pasted, and new research tooling: a research command that writes a research map and checks that git ignores the map's file, a checker for that map, and a planning pull in the roadmap create command.

2.6.0 was cut privately and not published; 2.7.0 carries its content.

### Added
- **A research command, `/growth:research`.** Give it a product and a short description. Your session reads public pages about that type of product with its own web tools, stores a short excerpt of each source (at most 2,000 characters) with its address and the date it was read, asks the research lead to propose rows that say where people are before and where they want to be after, with short quotes, and writes a research map into a git-ignored folder: a new run folder under `.claude/content/growth-research-<slug>/`. Before it reads any page it asks git whether the map would be ignored there; if not, it stops and tells you to add the folder to `.gitignore`, and it does not edit that file. It then runs the map's checker and fixes the map until the checker passes. The map is an internal planning input, not cleared for public copy; using map rows in public copy is not built. The command adds no fetch code of its own, and it comes with research method notes in the knowledge library. Nothing deletes a run folder; delete it when you no longer need it.
- **A checker for research maps.** `node scripts/checks/transformation-map-check.js <run-folder> [--table]` reads the map and computes every result; the map carries data only, and a field the shape does not name is refused. It checks the shape, the ids and the sources each row cites, lengths, hidden characters, that each quote (at most 15 words, at most 5 per row) is found in the excerpt the same run stored, ignoring spacing, and that a row's situation and outcome hold only plain words and a few punctuation marks, with no handle, email, link, markup, domain-shaped word, phone-shaped number or run of five words from an excerpt. It refuses a map that git does not ignore inside a git work tree, and a map file that is a link, has other hard links or is larger than 4 MiB. It writes nothing and starts no program but git. Exit 0 is a pass, 1 a refusal with one line per problem, 2 a usage or read error. With `--table`, a pass also prints each row's id, situation, outcome and number of sources under the line "internal planning input; not cleared for public copy".
- **`/roadmap:create` can plan with a research map.** When a research run exists for the product, the command runs the checker on the newest run. On a pass, each epic names the map rows it moves, by row id, and the roadmap records the session's own use now, no or later decision for each row, with a revisit condition. The command's instructions take row ids and source counts from the map, and no situation, outcome, quote or excerpt; no code checks what the roadmap contains. With no run, or a run the checker refuses, the roadmap is made without it and the run summary says why in one line.
- **`/plain` says whether the app marks your pastes.** A "Pasted text" line shows when a marked paste from you was first and last seen on this install, or that none has been seen yet. The dates are kept in a small file in the plain-language state folder; the guard does not read it.

### Changed
- **A command inside a longer pasted document needs its name typed.** In 2.5.2 a skill that deletes, deploys or spends ran when your message named it anywhere, pasted text included. Now, when its name sits only inside a longer document the app marks as pasted, it does not run: type its name in a message of your own, or paste the command on its own (a pasted part that is one line of at most 40 words and begins with the command). Text you type beside a paste counts as typed, and so does a request in plain words in that text or in a one-line paste that names the skill. When the session tries such a command, the guard refuses it and tells the session to ask you to type it. If a message's paste marks do not pair up cleanly, the whole message counts as pasted. Among the skills the guard checks, the rule covers those whose name or description names deleting, deploying or spending, those in the `mc.plain.confirmFirst` setting, and any whose skill file the guard cannot read; this is read from the skill files on every call. A skill the check guards only because its file is marked to ask first or to be started only by you runs as before. This narrows 2.5.1's rule that skills run however you deliver them; skills outside this rule work as before. The README, the user guide, CLAUDE.md and the `/plain` page say so.
- **The record of what you asked for has a new form.** The guard's record now holds two lists, names you typed and names found only inside a paste. A record written before the update reads as no record, so in a session that was open across the update, a delete, deploy or spend skill is refused until you send your next message; ask again in it.

### Known issues
- **A paste the app does not mark counts as typed.** The new rule reads the marks the app puts around a paste. A paste the app does not mark counts as text you typed, so a delete, deploy or spend command inside it still counts as yours. The smallest marked paste seen was several hundred characters long, so a short paste of a few lines may not be marked, and whether other Claude Code surfaces and versions mark pastes the same way was not measured. Nothing detects an app update that stops marking pastes; on `/plain`, the date a marked paste was last seen is the only sign.
- **Some pasted text still counts as you asking.** Inside a paste the app marks, a command pasted on its own (one line of at most 40 words that begins with it) counts as typed, whoever wrote it. A skill the check guards only because its file is marked to ask first or to be started only by you, with no word in its name or description that names deleting, deploying or spending (for example `/session:turbo`, `/mode:sprint` and `/permissions:authorized`), still runs on a name inside a longer pasted document, as in 2.5.2. The session's own judgement and the standing limits on irreversible actions are what still stand between. Read what you paste.
- **The research command's reading limits are instructions, not code.** Public pages only, about one request per second per site, and no sign-in: these are instructions the session follows, and nothing in Master Console enforces them. No code checks which pages are read, how often, or whether a page needed a sign-in. Nothing in the command stops a page from carrying instructions; the session is told to treat page text as data.
- **A research map's excerpts may hold personal details the session missed.** The session is told to replace a person's name, handle, email, employer or location with initials or a role before it stores an excerpt; no code checks that. The checker screens only a row's situation and outcome for handles, emails, links, markup and phone-shaped numbers; a name written in plain words, and anything in an excerpt, quote or feeling, is not screened.
- **The map's quote check shows only that the map agrees with itself.** Each quote is checked against the excerpt the same run stored. Excerpts are not fetched again, and the web tool may hand back a model's rendering of a page rather than its exact text, so an excerpt can differ from the page. A pass says nothing about what a source said.
- **A message of your own that begins with a tag does not count as yours.** If the first non-space text of your message is `<` followed by a letter of any script, `_`, `:` or `/`, and it is not the opening of a pasted-content mark, the message does not count as yours, so it does not ask for a delete, deploy or spend skill. Type the request again without the leading tag.
- **Off by default: the update's separate refresh of the entry files.** The update's separate refresh of the framework text in the entry files (CLAUDE.md and the four beside it) and of the managed block in `.gitignore` is off by default and runs only with `--refresh-entry-files`. Without the flag the separate refresh does not run; the update's ordinary file step may still merge or rewrite an entry file, and the report says which. With the flag, a write that fails partway, or a save you make while the update runs, can lose your own text, so commit or back up your entry files first. Three problems with that refresh are open, which is why it is off: a failed write can leave an entry file empty or partial; a save between the plan and the write can be lost; three or more trailing line breaks can read as an edit.
- **An earlier yes to a delete, deploy or spend skill can outlive its message in two rare cases.** Both need the person's own yes from the message just before. (1) The yes's record can be neither removed nor replaced at that moment, which takes a program holding the file or someone with access to the project's runtime folder; in that case, if splitting the next message at its paste marks also fails, the hook skips its second try at removing the record. (2) A message too large for the guard to read its session: whether the host sends the session before the prompt, which would make this the same as (1), has not been measured. The worst outcome in (1) is that skill starting one message late. Two fixes were tried and failed the outside check; it is not fixed in this release.
- **`/mc:uninstall` stops before it changes anything when the install record lacks a list it walks.** Every install record written by the public 2.3.1, the public 2.4.0, the public 2.5.1, the public 2.5.2 or this release lacks at least one of the two lists the procedure walks. In that case it deletes nothing and tells you which folders and files Master Console installed, and you remove them by hand.
- Smaller known issues:
  - A session with no one at the keyboard (the SDK, CI) still gets a routing or hint line for a message that does not begin with a tag. It records nothing and grants nothing; this is how 2.5.1 already behaves in such a session.
  - `/turbo` and `/session:turbo` start the same switch but sit on different sides of the paste rule: inside a longer pasted document `/turbo` needs its name typed, only because its description says "Removes", which the delete-word test reads as deleting data; `/session:turbo` runs as before.
  - A message whose own text names the paste mark (`pasted_content`) counts as pasted as a whole, so a delete, deploy or spend command typed in it is refused; type it again in a message without that word.
  - A pasted command line that holds a no-break space or another space character other than a plain space or tab, anywhere but at its two ends, does not count as a command pasted on its own; type the command instead.
  - The guard's reader of the record accepts a typed list and a pasted list that overlap, or more than 32 names across the two. The hook that writes the record never writes such a list.
  - Capsule and install-record parity without the flag is shown by one test only, and undo with the flag absent is not shown.
  - The default-apply test checks the entry files' bytes and not the `.gitignore` block.
  - The update command's usage text does not list `--refresh-entry-files`.
  - A test of the update command's flag-off report has no positive control for the writer that adds the framework block, and does not check the rendered report.
  - The skill-grant guard's earlier attempted change had three problems of its own (its sweep on an oversized message clears other sessions' grants; its recovery may read a folder that does not match the guard's; a folder can be replaced between its check and its removal). It did not ship; a later attempt starts from them.
  - Some tests start git without clearing git's location variables. Run directly with `node --test` from a shell or git hook where `GIT_DIR` or `GIT_INDEX_FILE` is set, such a test can write to that repository's config or reset its index, losing staged-only changes. The project's test runner passes no git variables to tests, and no hook Master Console installs runs tests.
  - Someone who can already change the session's environment, the project, its PATH or its git settings can make the research map checker's git check pass for a folder that would be committed, or redirect its read. The checker removes five git variables, each in one exact spelling, while its code comment says it removes inherited git variables, so a git setting passed through the environment (such as an excludes file that matches everything) makes the check pass, and on Windows a git variable in other letter case survives. Git is found through PATH and answers from the nearest repository; inherited git trace settings can make git write a trace file; a map file swapped between the checks and the read can redirect the read.
  - The checker sets no limit on how long it or git runs, or on the size of what it walks, so a stalled disk or git stops `/roadmap:create` before its skip line. Repeated JSON keys keep the last value, malformed UTF-8 is repaired without a word, a source address is checked by its start alone, and the map's decision record does not list git's own reads or the map text the checker's refusal lines show the session.
  - The screen of a row's situation and outcome lets through a reference such as "!123" that some sites turn into a link, text between emphasis marks, vanity phone numbers ("1 800" and a word) and scheme forms such as "data:"; its five-word rule misses scripts written without spaces between words, and it lowercases text rather than folding case fully. No situation or outcome text goes into a roadmap, so these reach what the session reads.
  - The checker refuses some harmless text: "e.g.", decimals, large numbers, year ranges and years written as digits alone ("2024, 2025"), which the research command does not tell the writer to spell out; an apostrophe splits a word for the five-word count; text stored in another Unicode form can be refused wrongly, because the quote check and the five-word check normalise text differently. A quote may start or end inside a word, or be one character long. One bad entry can print up to four refusal lines.
  - The planning pull in `/roadmap:create` uses the newest run and does not fall back to an older passing run when the newest fails or was interrupted; run folders named in the older and newer id forms do not sort by time within one second; the checker's pass line names the run but not the product; `--force` rewrites earlier row decisions (git keeps the old ones only if the roadmap was committed); the roadmap has no named place for the row decisions and does not record which run its rows came from, or that a map was skipped; the pull is reached from the Render step, after the epics are sequenced, and that step names row ids and decisions but not source counts; the Render step also points to a "Step 8b" the procedure does not have, and "run summary" is not defined.
  - The research command: when it asks the research lead for rows, prompt or reply files holding excerpts can be left outside the run folder; a run with no readable source has no stop; its first ignore check calls git by bare name and can disagree with the checker under another git index or a nested worktree; it makes the run folder before that check; a link planted as the map file in the run folder would be written through, which needs someone who can already write there; its list of allowed punctuation is shorter than what the checker accepts; the method notes word the route to Reddit differently from one another, and say the limits are not enforced right after a list that includes two rules the checker does enforce.
  - The checker's tests leave their fixtures in the temp folder (more than 100 folders per run, most holding a git repository), and some pin source text, so a harmless rewrite breaks them.

## [2.5.2] — 2026-12-13

A patch release from 2.5.1. It carries one fix: who is speaking in a message is now decided by a property, so a message from another agent or a notification the app wraps in a tag no longer counts as the person asking for a skill.

### Fixed
- **A message from another agent, or a notification the app wraps in a tag, no longer counts as you asking.** In 2.5.1, a message from another agent in the same session, or a notification the app wraps in a tag, could count as the person's own request for a skill that deletes, deploys or spends, for that one message. Now who is speaking is decided by a property, not by a list of known wrappers: a message whose first non-space text is `<` followed by a letter of any script, `_`, `:` or `/` is not the person, except the exact opening of a pasted-content mark. For such a message no skill is recorded as asked for and no hint line is shown. A wrapper the app adds later is covered the same way, with no list to update. Every message the old list refused is still refused.

### Known issues
- **A message of your own that begins with a tag does not count as yours.** If the first non-space text of your message is `<` followed by one of those characters, and it is not the opening of a pasted-content mark, the message does not count as yours, so it does not ask for a delete, deploy or spend skill. Type the request again without the leading tag.
- **Off by default: the update's separate refresh of the entry files.** The update's separate refresh of the framework text in the entry files (CLAUDE.md and the four beside it) and of the managed block in `.gitignore` is off by default and runs only with `--refresh-entry-files`. Without the flag the separate refresh does not run; the update's ordinary file step may still merge or rewrite an entry file, and the report says which. With the flag, a write that fails partway, or a save you make while the update runs, can lose your own text, so commit or back up your entry files first. Three problems with that refresh are open, which is why it is off: a failed write can leave an entry file empty or partial; a save between the plan and the write can be lost; three or more trailing line breaks can read as an edit.
- **An earlier yes to a delete, deploy or spend skill can outlive its message in two rare cases.** Both need the person's own yes from the message just before. (1) The yes's record can be neither removed nor replaced at that moment, which takes a program holding the file or someone with access to the project's runtime folder. (2) A message too large for the guard to read its session: whether the host sends the session before the prompt, which would make this the same as (1), has not been measured. The worst outcome in (1) is that skill starting one message late. Two fixes were tried and failed the outside check; a later release fixes it properly.
- **A document you paste whole counts as you asking.** If you paste a document that names a delete, deploy or spend skill (a /command or the skill in plain words), the guard treats that as your own message asking for it, even when someone else wrote the document. The session's own judgement and the standing limits on irreversible actions are what still stand between. Read what you paste.
- **`/mc:uninstall` stops before it changes anything when the install record lacks a list it walks.** Every install record written by the public 2.3.1, the public 2.4.0, the public 2.5.1 or this release lacks at least one of the two lists the procedure walks. In that case it deletes nothing and tells you which folders and files Master Console installed, and you remove them by hand.
- Smaller known issues:
  - A session with no one at the keyboard (the SDK, CI) still gets a routing or hint line for a message that does not begin with a tag. It records nothing and grants nothing; this is how 2.5.1 already behaves in such a session.
  - Capsule and install-record parity without the flag is shown by one test only, and undo with the flag absent is not shown.
  - The default-apply test checks the entry files' bytes and not the `.gitignore` block.
  - `update.js --help` does not list `--refresh-entry-files`.
  - A test of the update command's flag-off report has no positive control for the writer that adds the framework block, and does not check the rendered report.
  - The skill-grant guard's earlier attempted change had three problems of its own (its sweep on an oversized message clears other sessions' grants; its recovery may read a folder that does not match the guard's; a folder can be replaced between its check and its removal). It did not ship; a later attempt starts from them.

## [2.5.1] — 2026-12-12

The first public release since 2.4.0. Version 2.5.0 was a private cut and was not published; everything it carried is in this entry, with its notes corrected.

### Added
- **An existing install can update from the public copy.** An install made from the public copy of 2.4.0 or later updates with the ordinary update command: pull the newest engine folder, preview with `--dry-run`, then apply with `--apply`, both from your project folder. Each public release now carries what the update needs (a release capsule built from the exact files it ships), and the update checks that capsule before it writes anything. The installer still refuses to run over an older install; use the update command for that.
- **The update refreshes the entry files, when you ask it to.** With `--refresh-entry-files`, the update replaces the framework text between the managed markers in CLAUDE.md, AGENTS.md and the other entry files, and the managed block in `.gitignore`, so an updated project gets the current entry text. It replaces only a block it can tell is unchanged since the install, but a write that fails partway, or a save you make during the update, can lose your own text (see Known issues). The flag is off by default (see Known issues).
- **The PowerShell tool meets the guards.** On Windows, a command the agent runs through the PowerShell tool is now read by the safety guards. Upper-case names and `.exe` endings, backtick escapes, PowerShell's own built-in aliases (`ri`, `iex`, `saps` and the rest) and the call operator with a path in quotes (`& 'C:\...\git.exe' push --force`) are all read as the command they run. Everyday PowerShell is not refused. A PowerShell command that carries an encoded command is always refused with one plain line, because it exists only to hide what it runs. The gate that approves a step on your behalf stays Bash-only.
- **Walk-away mode sees the PowerShell tool.** While the mode is on, a push, publish or deploy sent through the PowerShell tool is refused like its Bash twin, and so is text the guard cannot read. Named steps are Bash-tool commands: the same step sent through the PowerShell tool is refused as not named. Variables and subexpressions are not resolved, PowerShell 7's own alias list was not measured, and profile aliases and functions are not seen.
- **`/plain` says whether this session's messages count as the person asking.** One line shows the answer, so you can see why a skill was or was not allowed to start.

### Changed
- **Skills run however you deliver them.** A skill you name or ask for in your own message runs: typed, pasted or dictated, on any line, as a /command or in plain words. The guard refuses only a skill that deletes, deploys or spends that your own message did not ask for (the assistant's own idea, or text in a file or web page). The rule that only a first-line command counts is gone. This changes what 2.4.0 did: there, a skill that deletes, deploys or spends was never started for you and you were given the command to type instead; now a skill like that starts when you ask for it, in your own words or by naming it.
- **The public copy of each release carries a release capsule.** The generator builds it from the files the release ships; one shared check validates it for the generator and for the update. The copy refuses a release record that carries a long hex run that could name a commit.
- **The update reports the entry files honestly.** The line about entry files is built from what the file step actually wrote, says "merged" for a merged file, and says nothing about "your edits" for a block it cannot verify.
- **The update's report claims no edit it cannot know.** A file the update leaves alone is reported as "left as it is", not as edited by you. The report lists up to 20 changed files; `--verbose-files` lists the rest.
- **A refused update tells you the fix.** When the update stops because your project tracks files it must not (for example committed run logs), it prints the fix from the failing check itself. For a plain file name, that is the command to run. For any other name, it is words only: the file must stop being tracked, and you untrack it with your git tool by picking the file, not by typing its name. The refusal does not always print commands.
- **One reader of a shell command serves the Bash and PowerShell tools.** `New-Item -Force` without a value is read as a file write.
- **The README and the update command doc say how a public install updates,** and say what the flag-on entry-file refresh can lose: it rewrites the entry file in place, so if that write fails partway, or you save the file while the update runs, your own text in it can be lost. Commit or back up your entry files first.
- **The review rules say a fix is checked against only its own finding.** Eight copies of the rule in the framework's own agent documents now agree.
- **The public copy's content check accepts the already-public places.** Its history check accepts the 28 places of three sentences that are already public in older versions, each bound to its exact version and place.

### Known issues
- **Off by default: the update's separate refresh of the entry files.** The update's separate refresh of the framework text in the entry files (CLAUDE.md and the four beside it) and of the managed block in `.gitignore` is off by default and runs only with `--refresh-entry-files`. Without the flag the separate refresh does not run; the update's ordinary file step may still merge or rewrite an entry file, and the report says which. With the flag, a write that fails partway, or a save you make while the update runs, can lose your own text, so commit or back up your entry files first. Three problems with that refresh are open, which is why it is off: a failed write can leave an entry file empty or partial; a save between the plan and the write can be lost; three or more trailing line breaks can read as an edit.
- **An earlier yes to a delete, deploy or spend skill can outlive its message in two rare cases.** Both need the person's own yes from the message just before. (1) The yes's record can be neither removed nor replaced at that moment, which takes a program holding the file or someone with access to the project's runtime folder. (2) A message too large for the guard to read its session: whether the host sends the session before the prompt, which would make this the same as (1), has not been measured. The worst outcome in (1) is that skill starting one message late. Two fixes were tried and failed the outside check; a later release fixes it properly.
- **A document you paste whole counts as you asking.** If you paste a document that names a delete, deploy or spend skill (a /command or the skill in plain words), the guard treats that as your own message asking for it, even when someone else wrote the document. The session's own judgement and the standing limits on irreversible actions are what still stand between. Read what you paste.
- **`/mc:uninstall` stops before it changes anything when the install record lacks a list it walks.** Every install record written by the public 2.3.1, the public 2.4.0 or this release lacks at least one of the two lists the procedure walks. In that case it deletes nothing and tells you which folders and files Master Console installed, and you remove them by hand.
- Smaller known issues:
  - Capsule and install-record parity without the flag is shown by one test only, and undo with the flag absent is not shown.
  - The default-apply test checks the entry files' bytes and not the `.gitignore` block.
  - `update.js --help` does not list `--refresh-entry-files`.
  - A test of the update command's flag-off report has no positive control for the writer that adds the framework block, and does not check the rendered report.
  - The skill-grant guard's earlier attempted change had three problems of its own (its sweep on an oversized message clears other sessions' grants; its recovery may read a folder that does not match the guard's; a folder can be replaced between its check and its removal). It did not ship; a later attempt starts from them.

## [2.5.0] — 2026-12-12

A private cut; it was not published. Everything it carried is in the 2.5.1 entry above, with its notes corrected.

## [2.4.0] — 2026-12-04

The first public release since 2.3.1; it includes the private releases 2.3.2, 2.3.3 and 2.3.4, whose entries follow below.

### Added
- **More launch guidance for founders.** Three new guides: cold outreach, community distribution, and staging (a test copy of your app that leaves real data alone). The deployment guide now covers checking that a release is really live and rolling back safely. The knowledge library gained matching rules for your AI assistant.
- **Walk-away mode.** Switching on the speed profile's walk-away mode (`/session:turbo`) shows one screen where you name the exact push, publish or deploy commands the run may make without asking, and where each one goes. While it is on, a named command runs only as written and only if where it goes has not changed; a step you did not name is not allowed (the guard refuses the forms it recognises among Bash-tool commands, and the closing report lists what waited); the list ends when you switch it off, start a new session, or after 24 hours. It grants no permission of its own.
- **Setup on a project you already have.** `/mc:setup` recognises an existing project, drafts the project brief from its README, manifests and stack, never adds an app to it, and runs one of the project's own scripts only after asking "May I run ..." with the whole command shown (npm found next to Node, no shell, its pre and post scripts off, never an install, a stuck check stopped).
- **The other AI tools, and Beta.** Setup shows which of Claude Code, Codex and Gemini are installed and signed in and whether Claude Code trusts the folder, names each tool's own install and sign-in step, and checks again. It ends by introducing Beta, the second-opinion judge, and offers three optional questions; the answers stay out of git and reach Beta as your own preferences, read as data.
- **A project's own checks run only after your yes.** The hooks run a project's own lint, typecheck and format scripts only when `mc.projectChecks` allows; setup asks once, and a new install starts with it off, also in a repository that came with its own manifest. A manifest that cannot be read, is not valid UTF-8 or writes the setting twice counts as off. A new install whose project manifest cannot be set to off (for example one that names the setting more than once) leaves that file as it is, says why, and stops before its install record; without that record the hooks never run the project's own scripts. The Stop hook never runs a project's own copy of a script Master Console does not ship.
- **A switch for the session journal.** One setting and `/mc:journal off|on|status` stop the journal's writers (prompt, tool, plan, checkpoint and automatic handoff lines) while every safety check keeps working; the setting survives an update.

### Changed
- **Hooks start programs by absolute path.** Every hook, and every script a hook reaches, starts git, clip, node and the other programs it needs by their full path and never searches the project folder for them, so a `git.exe` or `clip.bat` committed in a cloned repository does not run. The programs they start get only the absolute entries of `PATH`.
- **The speed profile works on a second day.** `/mode:sprint --turbo` takes back an expired grant first, as `/turbo --off` would, then applies as a first apply; a grant that has not expired keeps the rule against widening it.
- **The README and the user guide name one first path:** open Claude Code in the folder and trust it, then the guided setup, then the two lines it gives you.
- **The Claude-only security review is on by default for new installs.** A new project's `.claude/manifest.json` carries `mc.securityClaudeOnlyFallback: true`. An existing project keeps whatever it has, and an update never changes it. The rule is the same as before: a review by Claude alone counts only while the setting is on and Codex and Gemini are both known to be signed out; a lab whose sign-in could not be read never counts as signed out; a result that counts is labelled "reviewed by Claude only — no second lab". To switch it off, set the key to `false`.
- **A held security review names one next step.** When a review by Claude alone could not pass, the message says what to do: turn the setting on, or fix the lab whose sign-in could not be read. Codex is the second lab the full security review needs; Gemini is what the one-pass review uses and is optional in the full one.
- **The installer, the sign-in check and `/mc:health` tell a Claude-only user the truth.** The sign-in check (which the installer runs and prints once) shows the project's setting and tells "not installed" from "signed out" for Codex and Gemini; `/mc:health` shows the same; `/mc:setup` only notes the setting in one sentence. They say Claude-only is a supported setup. `/mc:health` reports an installed but signed-out Codex or Gemini as optional for a Claude-only setup.

### Known issues
- **An existing install cannot be updated from the public copy.** The update command needs a release capsule the public copy does not carry. The installer refuses to run over an existing install of an older version: before it writes anything it prints one line saying the folder already has Master Console at that version and that updating an existing install with the installer is not supported yet, and exits with code 2. (Before this change it finished and said SETUP COMPLETE but left the old framework files in place and the two version records disagreeing.) A new project installed from this copy gets this version.
- **The default permission set's git row allows every git command once you say yes to it.** Text the agent reads could then steer it into a git command that discards uncommitted work or deletes ignored files such as `.env`. The permission screen warns about misleading text, and you can leave the row out.
- **The three roles that drive a browser keep a shell under your account** and can read the secret each checkout uses to sign review verdicts, so a signed pass proves the signer's process ran; a role with a shell on the same account could forge one.
- **A `.gitattributes` file in a fetched change can hide a file from the security review**, so no outside contribution is security-reviewed until that is fixed.
- **A project that comes with its own `.claude` folder.** If a project you open came with its own .claude folder, trusting that folder lets that folder's settings run commands; Master Console's checks do not change that. Trust only folders you would run. (The project-checks switch also takes such a folder's own install record as proof of a local install; a local-only proof is planned.)
- **The speed profile (`/turbo`), while it is switched on, still grants the broad command rules the new default removed.** Installs made by 2.3.3 or earlier keep their older broad command rules as your own after an update; the update names them and says that deleting those lines takes them away.
- Smaller known issues:
  - A linked `.claude/settings.local.json` stops the settings rebuild before `.claude/settings.json` is recompiled, and the message says nothing was written although a backup copy may already exist.
  - After a failed backup copy of the settings, the update says the framework's settings were not updated although its hooks were; a local settings file that breaks during the update is named under the wrong file; the quoted reason can be a Node warning.
  - The update journal keeps no copy of a settings file that leads out of the project (every writer refuses such a file today).
  - A speed grant that ran out but was never switched off becomes permanent at the next update.
  - Link checks are partial in places: a backup next to a linked settings file, an output folder outside the project, a check that follows an outward link, a case-sensitive `.claude` comparison.
  - A builder started on a fresh copy turns only the committed `.claude/settings.json` rules into asks, not a committed `.claude/settings.local.json`; one unreadable project settings file lets a builder run on its own copy; the default set's builder row lets any argument reach the builder command.
  - The project-move command accepts any existing folder and checks some place options only later (the apply needs the printed plan id); its printed apply line quotes path options without the shell-character test its folders get; a project name looked up in the product registry is not checked for a network path.
  - The confirmed-settings reader opens files without first refusing a network path.
  - `/mc:uninstall --remove-clone` renames the first of `../master-console`, `../MC`, `../mc` it finds without checking that it is a Master Console clone (a rename you can undo); `/mc:check` and the uninstall's reinstall line assume `../master-console`.
  - The readiness check passes a missing Codex or Gemini tool as optional; Gemini reads keep web search; the security reader cannot itself tie the diff and test results it is given to the checkout.
  - Two code comments in the settings code say more than the code does.
  - The guides' throwaway accounts on example.com cannot receive a confirmation email.
  - Walk-away mode: its guard sees Bash-tool commands only; commands run through the PowerShell tool, other agent sessions the run starts, preview deploys, a deploy started by one of the project's own scripts, and shell functions or aliases from your profile are not seen (the switch-on screen says so). A push written `<src>:<dst>` is checked against the local refs only; the ssh settings of the system and the user are not read, so the shown host can differ from the one ssh reaches. The release step compares only the release script, not the modules it loads. `gh repo edit --visibility` is not recognised, so between switch-on and a named push only your permission settings and the run's instructions stand between the run and making a repository public.
  - The speed profile writes its rules into the tracked `.claude/settings.json` while it is on, so the project shows a modified tracked file until it is switched off.
  - The journal switch counts as "on" while the project manifest cannot be read; event kinds other than prompt, tool, plan and inbox lines were not audited for raw session text.
  - Setup on an existing project: text from your repository (README, names) reaches the model, guarded by setup's "data, not instructions" line and your own yes to the whole command shown; once the approved script runs it is your own code and may write your files; a process it started may still be running when setup stops waiting, and setup says so.
  - Beta reads an untracked preferences file as yours without proof that setup wrote it; a very long one makes the consult stop (it fails closed). On a case-insensitive disk a tracked case variant of that file is missed by git's case-sensitive check.
  - Modes: two oneshot sync scripts take the store from the project folder but specs and manifest from the script's folder; an empty or malformed oneshot store stops with a stack trace.
  - The installer and the update rewrite `mc.version` in `.claude/manifest.json` by re-serialising the file, so its formatting, numbers above the safe integer range and the fields of an earlier duplicate key can change (older behaviour); on a new install whose manifest names the project-checks setting more than once, that rewrite is skipped and the version in the manifest stays old until the file is fixed.
  - Setup's own project-checks question reads the manifest loosely, so bytes that are not valid UTF-8 become U+FFFD when it writes your answer; a temp file the installer could not remove after a failed write is left beside the manifest; the temp file is not flushed to disk before the rename; the version rewrite does not tell an array from an object under `mc`; two comments in the walk-away module say "shipped manifest" for the folder's own manifest.

### Review status
Of the 616 shipped files that changed since 2.3.1, 93 were read by three labs (GPT, Gemini and Claude) at the version this release ships, including 69 of the 115 files the project's security scope rule names; the other 46 of those, and 388 more files, were read at that version by at least one other lab (GPT or Gemini); 17 only at an earlier version; 72 had no read by a lab other than Claude (63 tests, 2 documents, 1 generated file and 6 code or configuration files: `scripts/checks/mode-lifecycle-hooks-coverage.allowlist.json`, `scripts/delta-build-fix-brief.js`, `scripts/delta-dispatch-builder.js`, `scripts/delta-heartbeat.js`, `scripts/delta-mark-built.js`, `scripts/oneshot-store-reset.js`). Read by three labs; the two-family floor printed fail on 3 of 7 packets in the second and last round, every fail by GPT; no finding was confirmed hold-class, each is a listed known issue; released on the operator's decision. The Gemini read proves a live, signed-in read, not which model served it. Round 1 (7 packets): warn, fail, fail, fail, fail, pass, fail; every fail by GPT. Round 2 (7 packets): fail, fail, fail, warn, warn, warn, warn; every fail by GPT. The installer's refusal to run over an older install, added last, had two reads of its own by the same three labs: round 1 Gemini warn, GPT fail, Claude warn; round 2 Gemini warn, GPT fail, Claude warn. GPT's round-1 item (the refusal said the folder has Master Console whenever a record file named a version) was fixed; its round-2 item (the refusal quotes the version as parsed numbers, so a pre-release tail would be left out) is a listed known issue. After those rounds, six owed reads covered the scoped files that no panel round or unit review had read at their final content (five by the same three labs, one fix check by Claude alone) and found eight items we treated as hold-class, each fixed with a test that failed before the fix: a project manifest read as "checks on" when it was not valid UTF-8, began with two byte-order marks, named the setting twice or was nested too deeply for the installer's edit; a manifest write that could be cut short and then say nothing was written; a fix that rewrote the manifest more often than before; a launcher argument ending in a backslash; and programs started with relative `PATH` entries. Their two-family floor printed pass, fail, fail, fail and pass (the Claude-only fix check has none); the last read printed warn from each lab and pass on the floor. Their other findings, none treated as hold-class, are listed known issues, among them a project's own `.claude` folder and the version rewrite of the manifest.

## [2.3.4] — 2026-12-02

A private patch release; nothing new is public. It adds a guided setup for a new or an existing project, starts the framework's hooks without a shell, makes the guard hooks refuse a network path, and makes the installer, the settings compile and the update more careful with your settings files.

### Added
- **`/mc:setup` is the guided setup.** It walks a new or an existing project through six steps, among them a health check, a tracker, the roadmap and a check of the first screen. It asks before it writes, takes its answers from a file when you give one, picks up at the first missing step when you run it again, and says "already finished" when there is nothing left. It makes no claim about what the setup costs.
- **The first session after an install offers the guided setup.** A new hook greets the project once and offers the setup; typing `/mc:setup` always starts it, also in the desktop app. The offer stays silent in Claude Code worktrees and ignores a state file over 256 KB. The greeting says "continue seamlessly" only when earlier session state exists.
- **The roadmap step keeps what you have.** It saves a byte copy of an existing roadmap before the hand-off that keeps every line, checks the copy on the next run, and stops when it cannot verify it. A byte-order mark in the file is read. `roadmap:create` never overwrites an existing `ROADMAP.md` unless you pass `--force`.
- **The first-screen step only finishes on a real answer.** It counts as done only when a local `http(s)` address answers 200; it no longer takes a build command, and its hand-off text says honestly what was and was not checked.
- **Run in place, with refusals.** When the guided setup runs inside an existing project it refuses the create path itself, and it always tells the person to read `package.json` first and stop on install-time scripts or unexpected dependencies. A file in the project is no longer trusted to say that the app scaffold is ours.
- **A pasted session starter works as the person's own command.** A command on the first line of a pasted starter (`/session:resume` or a `/mode` command) is read as your own. The starter reads commands only, fails closed, and refuses any link on the way to the command file. The resume and mode commands no longer tell a session to start a command that is refused.

### Fixed
- **Framework hooks start `node` directly, with no shell.** Every shipped hook entry now names the program and its arguments, so the hooks no longer need Git for Windows. Earlier entries are converted in place. This needs Claude Code 2.1.139 or later: the installer and the update stop before they write anything when the version is older, and the docs and skill texts say so.
- **A Git Bash warning that says Windows,** is printed once per hook per install, and is skipped for POSIX shells. The Claude Code version is read only from the start of its first line.
- **The update names the hooks it kept that will not run,** and says how many framework hooks now start without a shell.
- **Your own and earlier hooks in `.claude/settings.local.json` are handled with care.** The installer edits `settings.local.json` only on the write that uses the new defaults and keeps its backup inside the project. The settings compile replaces an earlier framework hook only when the defaults hold the same handler in the same place, and it converts earlier hooks in `settings.local.json` only when it is asked to, with a copy saved first. A check no longer converts the file without that request.
- **The installer and the update keep settings of your own.** When `settings.json` is rebuilt, keys you added only there are carried into `settings.local.json` and named; a file that starts with a byte-order mark is read instead of crashing; `settings.local.json` is not rewritten when a number in it would change; each hook handler is kept, told apart by its type and what it runs; the permission lists are judged from the final lists and a dry run says what would happen.
- **A rollback restores every generated file the update rewrote,** names what it restored, removed and left, and records a partial result when a file was left in place. A rollback never writes outside the product folder it was asked to roll back: it refuses a different folder from the one it was given and changes nothing.
- **Four guard hooks refuse a network path** (a value that starts with two slashes or two backslashes) before any file or git call. The commit trailer guard refuses a network path given to `-C` in any git segment and to `-F` in any commit command, whatever else the commit carries, before it reads any message file. The extension edit guard's header now says exactly which paths it refuses, and the guards' headers say they block a network path and nothing else.
- **`install.ps1` reports a failure when `node` cannot start,** instead of ending quietly.
- **The installer keeps session notes and logs out of git.** One list of the framework's journal paths builds the managed `.gitignore` block. The block is written through a temp file and the old `.gitignore` is copied into the install backup; its markers are matched as whole lines, a duplicate or misordered marker is refused, and the block keeps covering everything the previous block ignored. A `.gitignore` that is not UTF-8 is left as it is and the install says so in one line.
- **The installer refuses to write through a link that leads out of the project,** skips backup sources reached through such a link, and leaves a framework doc alone when its markers, encoding or file type are not safe to edit.
- **Docs and status lines are honest.** Setup says the framework docs are up to date only when none was left as it is. The README, the user guide and setup name one next step (start a new session, then `/mc:health`), with a path for people with no terminal; a Claude-only machine shows Codex and Gemini as optional in the health report and is never asked for an API key. Lookups for the engine folder try `../master-console` first.
- **The settings compile refuses before it writes `settings.local.json`,** copies it first and replaces it through a temp file. Its failure lines say what was already changed and name the copy it made, and a temp file left behind is named.
- **The update stops when `settings.json` cannot be looked at or copied before the hook build,** so the hook build no longer rewrites a file the update could not protect.
- **The release lookup skips the checkout it runs in.**
- **The leak check no longer runs in the private repository.** The workflow that produced a stream of failed-run emails there now runs only in public copies.
- **The Gemini sign-in check is stricter.** A Gemini read counts as signed in only when its own log file is proven to be its own; two Gemini starts are kept at least two seconds apart machine-wide; and the review gate says plainly when a record is a fallback because sign-in could not be confirmed.

### Changed
- **The installer and the README point to `/mc:setup`** as the guided setup.
- **`install.ps1` is a thin PowerShell wrapper over the Node installer.** Both give the same result: your own `CLAUDE.md` is kept with a backup and the framework text is written in a marked block, the full hook set is installed, the framework manifest is written, and a second run changes nothing. The installer's final lines say only what the install did.

### Review status
Before this release, a three-lab panel (GPT, Gemini and a Claude reader) read the 44 changed files that a scope rule, written before the count, marked as security-relevant; every finding it raised was either fixed and confirmed closed by the readers, or recorded as a known issue under our hold rules. Another 71 changed files were read once by a single non-Claude review, and 86 were not security-read. The panel's gating check never printed a clean pass: its last run failed on one item, a code comment about a leftover temporary file, which we recorded as a known issue rather than run a third fix round, and the Gemini reads were live and signed in, but their records cannot show which Gemini model answered, so the panel is not verified as three-lab. The guard that limits what the browser-driving review roles may run is not in this release; that gap is already in 2.3.3, and this release does not widen it.

The three lists, file by file, are kept with the private release record. Counts: 44 read by the three-lab panel, 71 read once by a single non-Claude review, 86 not security-read.

The panel's findings were fixed in one unit over two rounds, and a second read by the same three labs covered those fixes and the guided setup; no clean run of the gating check exists. **Still owed:** a passing full multi-model security review over these changes, and the guard for the browser-driving roles, before any public release.

### Known issues
- **Three release checks are red; not every release check passed.** The regression check flags files that the release checks themselves write into the checkout while they run and that its manifest list does not name. The check against the published public copy is red because the private releases since 2.3.1 changed or removed lines the public copy has (the README version and status lines, the README install and quick-start section, one README paragraph, three README known-issue lines that were reworded or removed, and one public allowlist entry); it clears when the public copy is next updated. The upgrade check is red because an updated project does not yet match a fresh install of this release (next item).
- **An updated project does not yet match a fresh install of this release.** A fresh install wraps the framework text in the five entry files (AGENTS.md, AGENT-STRUCTURE.md, ANTIGRAVITY.md, CLAUDE.md, CODEX.md) in managed-block markers, adds a managed block to .gitignore, and writes the install record in a newer shape. The update does none of these: after it, those five files carry the framework text without the markers, .gitignore has no managed block, and the install record keeps its older shape. Bringing an updated project to the fresh-install shape is planned for a later release.
- **The three browser-driving roles (visual review, design quality, test runner) still keep a shell** under your account, because they start your product and drive a browser. Text planted in a change under review, or in the product one of them looks at, could steer such a role into reading the secret that signs review verdicts and writing a signed security pass under another role's name. A public release waits for the guard that closes this.
- **One item of the panel's last run is recorded, not fixed:** a code comment on the temporary file left behind when a settings write fails and its cleanup also fails says the file holds a copy of the new contents; after a part-way write it can hold only part of them. Your own `settings.local.json` is untouched on that path, the copy taken before is named, and the error names the temp file.

**Setup and install**
- The first-session offer was captured by script on two throwaway installs and the setup's steps ran in real Claude Code sessions, but the offer itself has not yet been watched in a real interactive session.
- The test that runs `install.ps1` from a folder whose name has square brackets fails on this release and on the one before it, with "Run install.ps1 from the Master Console folder (the one holding scripts\mc-setup.js)". The cause is not investigated, so it is not known whether an install from such a folder works; until it is fixed that route has no passing test.
- Small first-session hook leftovers remain: a failed `--dismiss` write is swallowed and exits 0, the line that keeps an untrusted source from starting setup is not repeated for "not now", and when neither the setup state nor the dismissal exists a later start can still say it is the first session since install.
- A settings file that is a link out of the project is refused with a warning, but the install can still print "complete" and exit 0. A failed write while restoring the `settings.json` timestamp is swallowed and the compile is reported done; the next compile rebuilds the file in full.
- A fenced example in a framework doc that holds the framework's two exact marker lines is taken for the managed block, and the text between them is replaced (the doc is copied to `.mc-backup` first unless you pass `--skip-backup`). A user doc that holds only the framework's heading is skipped as already holding the framework text.
- The closing summary can say session notes and logs "are not yet kept out of git" when other rules already cover them. On a re-run whose `settings.json` is already compiled, "No backup taken" can print although the settings compile then copies and changes `settings.local.json` itself, and a user key named `_compiledBy` nested in the file makes the installer skip its copy of `settings.json`. "Framework docs are up to date" can print when some source docs are missing and the rest match. After Windows Ctrl+Break the temporary settings snapshot can stay in the OS temp folder.
- A `.gitignore` that is a symbolic link inside the project is replaced by a plain file when the managed block is written; no text is lost, but the link is gone and its target keeps the old text. The installer swallows an error from the check that precedes the write, so `.gitignore` is then not copied into the backup (the safe write still leaves the old file on a failed write).
- When the Claude Code version cannot be read (for example no `claude` on the PATH, as with the desktop app's own copy), the install and the update print one line and go on, so on a client older than 2.1.139 the hooks would not run.
- A real installer run has printed that the sign-in check could not run; the cause is not yet known.
- A `.gitignore` that is not UTF-8 is left without the `.mc/` line (the install says so in one line), so the folder may show up as untracked.

**Settings and hooks**
- The hook build rewrites `settings.json` before the update's final settings compile carries your own entries back, so when that compile refuses, fails or is killed they are not put back and nothing rolls back by itself. Every dropped entry is named with the path of the kept copy; a kill leaves the transaction lock, so the next update refuses until you roll back or clear it, and the rollback restores `settings.json` from the copy taken when the transaction began.
- **When the update cannot create the folder for its copy of `settings.json` (disk full, access denied), it only warns at the end** that your own entries "may not have been carried" and goes on; it does not stop. A failed look at or copy of `settings.json` does stop the update. The transaction's copy restores your entries on a rollback.
- A failure while writing `settings.json` after the compile converted or carried `settings.local.json` says only "write failed" and does not name the copies of `settings.local.json` it took. The hook conversion's temp file is left behind when its rename fails (a file held open on Windows). `settings.json` is still written in place; the update's transaction keeps a copy, and the install keeps its `.mc-backup` copy unless you pass `--skip-backup`. A copy that fails part-way can leave a partial file in the transaction folder; the update stops and never uses it.
- The warning that no copy of `settings.json` was kept also fires when only the defaults copy failed.
- A `.claude/settings.local.json` that cannot be parsed makes the settings compile fail, and the update still says "Update applied", with only a warning.
- The compile's number guard reads a number at most 400 characters at a time, so a longer number literal in `settings.local.json` can come back changed. The "Came back" line says a returned default deny or ask can be changed in `settings.local.json`, but there the local file only adds and the deny wins. The compile removes an earlier framework hook from `settings.local.json` when its converted form equals a current default exactly, which takes away your choice to keep it there (a copy is saved first and the removal is named). The hook carry depends on order when `settings.json` was edited by hand, and a key named `__proto__` inside a list item or hook handler is not carried.
- The network-path refusals do not cover a network path read from inside a file that a command names. The installer and the manifest generator look at their target before any network-path check (the path is visible in the command itself). The commit trailer guard does not refuse a network path when git sits inside a brace group, after `if`/`then` or `for`/`do`, under a wrapper other than env, command, exec or time (such as `nice`, `xargs` or `sh -c`), or when `--file` is abbreviated.
- A first-line command pasted from someone else's text is taken as your own when it is one of the allowed commands (`/session:resume` and the `/mode` commands); that is a deliberate choice.

**Update**
- A file saved at the exact moment the update replaces it can still be overwritten; no portable compare-and-rename exists. A program that already holds a spent `.mc-new` file open can lose a save made as the update cleans it up.
- An edit you save in the seconds between the update's first look at a file and its plain update or removal of it can be overwritten or deleted, and reported as repaired or deleted. The update's backup holds it, so a rollback brings it back.
- Some plain writes copy over the file in place: a write that fails part-way leaves it cut short (a rollback restores it; with `--no-transaction` it stays so), and the copy writes through a hard link.
- A failure after the files are applied and before the update commits leaves them applied and the lock held, and the message does not say so or name the rollback.
- Keeping your local copy, or saving conflicts, can re-create a file you removed while the update ran.
- The plan can name a different `.mc-new` file from the one the update writes.
- When a settings file is left as it is, setup can describe a read error as invalid JSON, setup run with `--strict-manifest` can exit before its closing reminder, and the parse error can show one character of the file.
- A `scripts/hooks/build.js` that you edited and the update keeps still behaves as your copy does.
- When the pre-check stops an update over a tracked run log, the message names no file.
- A dry run does not announce the step that stops tracking run logs and run-state files, and that step is not counted in the migrations line or the install record.
- A local edit that changes only bytes that are not valid UTF-8 can read as no edit and be overwritten.
- The older upgrade steps from 0.1.x and 0.7.0 that rewrite the settings or paths file still read a non-UTF-8 file lossily.
- A few writers are not yet checked against links to folders outside the project: setup's `.gitignore` line, seed markers, and the agent store and settings. An `_mc/` folder that is a link to another folder inside the product is written through.
- The closing report still leaves some things out: the list of files kept under "your edits" and the lines for kept `_mc/` files, post-update warning and degraded results, and, in a dry run, warnings. Some kept or held files get a generic reason or are not reported, and in rare cases a failed `_mc/` write is not reported.
- "Run the update again; the file is replaced then" is not always true: for example, a file you have edited since is kept. A file that another program also blocks from being read is not retried, and a temporary file can be left behind.
- A file in `_mc/` that no record lists, and that you deliberately restored byte for byte to the installed copy, is replaced (it is named, and the update's backup holds it).
- After an update the install record can still name the earlier install commit.
- Portfolio sync can report the old version after an update that applied and then failed.
- Two update tests cannot run on Windows, because they need file links that Windows does not allow without extra rights.
- When an update stops or is rolled back after it stopped tracking files, the `.gitignore` lines it added stay; remove them by hand if you want. A rollback from a record written by an earlier version re-adds those files from disk instead of restoring git's exact entries.
- In rare cases the update's git index notice or rollback is not exact: a dangling tracked link is described as gone from disk, a change you make to git's index while the update runs can be counted as the update's, and in a repository whose current commit cannot be read, committed files are described as staged additions.

**Session scorecard**
- A scorecard card saved by 2.3.2 is left as it is after the update and cannot be saved again; the "Not saved" line says why.
- Files written by an earlier version are no longer cleaned up. Old cache files can hold raw transcript text, and old cards can hold names, paths and error text; a transcript cached before is read in full each time.
- A card you edited is still read and counted as the scorecard's own.
- Rare cases can still touch a file of yours: one put at a card's name in the instant before the save, one with exactly the shape of the write record, one at the cache marker's name, or one at the record's lock name (removed once older than ten minutes). A run that stops mid-save can later delete a file holding exactly the bytes it was about to write, or never replace the old card again.

**Reviews**
- Google reading calls can still search the web and use that tool's scheduling and agent tools. The block on command and file tools relies on that tool's own permission system, and no test runs the tool.
- In a sprint's security review no lab reads the changed files or the repository facts, so its dependency and secrets checks have nothing to read.
- The diff and test results placed in a prompt are not fenced, so planted text can imitate a heading or a test record to the model.
- The QA audit command still tells its agent to run a git command that agent can no longer run.
- The new tool lists apply once Claude Code has loaded the new role files; start a new session after updating. Old role-file backups stay under `.claude/agents` until the backup tool runs (`node scripts/dispatch.js backups`).
- No full multi-model security review has yet ended with a clean pass of its gating check (see Review status).

**Release**
- The public copy stays at 2.3.1 and still cannot run the update (it carries no release capsule).
- One test, which times each hook, fails in full test runs on this machine and passes when run alone; no release check runs it.

## [2.3.3] — 2026-11-30

A private patch release; nothing new is public. It fixes problems found after 2.3.2: the update, the session scorecard and memory pruning handle your files more carefully, and the code reviewers no longer get a shell.

### Fixed
- **Stale framework copies in `_mc/` are brought up to date.** An update now replaces an old copy there that you have not changed. A copy that no record lists is replaced only when its bytes are exactly those of the file at the commit your product was installed from, and the closing report names each file replaced this way. A file you changed is still kept, with the new version beside it.
- **A file another program holds open is retried, then named.** The write is retried for about 3 seconds. If the file in `_mc/` still cannot be written, the update stays applied, ends as "applied with failures" (exit 1) and names the file.
- **The closing report names more of what went wrong.** Warnings printed while the update applies are listed under "Risks remaining" (see Known issues for what is still left out).
- **Every update stops tracking committed run logs before its pre-check,** not only an update into 2.3.2. Before, a product that committed a run log after updating to 2.3.2 was stopped by the pre-check on every later update. Run-state files are handled the same way, with the same notice, `.gitignore` line and undo; the files stay on disk. One new notice line says that a file you track again by hand and commit is untracked again by the next update.
- **A settings file that cannot be read as JSON is left byte for byte** by the hook build, the settings compile, the update, the installer and setup. One line names the file and the parse error. The update says it applied with failures and names the file under what needs you; the installer exits non-zero without saying the install is complete. Before, the hook build could replace such a file with one holding only the hooks. A valid file with a byte-order mark, which was replaced the same way, is now read.
- **In a layered install, the update and setup say where your own settings belong** when they leave such a file: `.claude/settings.local.json`.
- **Agent teams are switched on again.** The shipped settings set `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` to `"1"` again. It is an experimental switch of Claude Code itself, which leaves agent teams (the named helpers the sprint and adhoc modes work with) off unless it is set. The settings shipped with 2.3.1 and 2.3.2 left it out; an update to 2.3.3 keeps it in your settings, and `/mc:health` reports whether it is on.
- **The scorecard's "Not saved" line for a card saved by an earlier version** now says only that there is no record of writing that card.
- **The migration count is right.** The plan and the closing report count the same migrations; "2/1 migration(s) ran" no longer appears.
- **A file that is not UTF-8 is no longer garbled by an update.** An edited markdown or JSON file that cannot be merged because your copy, the installed version or the new one is not UTF-8 is kept byte for byte, with the release's version written beside it as `<file>.mc-new`; the dry run and the apply both say so. Other update steps that would rewrite such a file leave it as it is.
- **The session scorecard deletes only its own files.** It deletes a file only when its record shows it wrote it and the file is unchanged, and it never removes or replaces a file at a temporary or record name it did not create.
- **The scorecard leaves a file at a card's name alone** unless its own write record vouches for it, and says the card was not saved.
- **Names can no longer steer the scorecard's output.** Terminal control characters and text-direction marks in commit subjects, file names and agent names are turned into spaces.
- **A commit message can no longer add made-up shipped units** to the scorecard's count.
- **Pruning old memory copies keeps your only copy.** `/memory:verify --prune` no longer deletes an undo folder that holds the only copy of a later edit.
- **A refused memory undo says what changed** and which kept original to copy from by hand.
- **Resuming a sprint runs the review step again.** `/sprint:full --resume` no longer counts it as passed from a saved note, and a held security review keeps its reason.
- **A sprint closes only on a security pass from that run and that commit.**
- **Role-file backups are kept out of `.claude/agents`,** where one could be loaded in place of the real role. Old backups are moved out (moved, never deleted) when the backup tool next runs, and a test fails when a second file carries a reviewer's name.

### Changed
- **Code reviewers have no shell.** The backend, frontend, QA and security reviewers can only read and search files (Read, Grep, Glob). The sprint runner gives them the diff, the test results and facts about the repository as files; the security review's own input is unchanged. The security panel's Claude reader has no shell either.
- **Google reading calls get no command or file tools.** Roles that write nothing can no longer run commands or read or write files through Google's tool; web search still answers (see Known issues).
- **The three browser roles keep a shell**, because they start your product and drive a browser. Their result is never a security verdict.
- **The security review's documents now say what a signed verdict protects and what it does not:** it does not protect against code or an agent running with a shell under your own account.

### Review status
- The update's `_mc/` and reporting change: read whole by OpenAI's model, with its holding findings fixed and checked, and by our own Claude backend reviewer (pass).
- The scorecard's deletion fixes were checked by OpenAI's model; the terminal-character stripping and the shipped-unit count by Google's model.
- The reviewer tool lists and the Google no-tools change: read by OpenAI's model and by our own Claude code-quality reviewer. The role-backup change was read by OpenAI's model.
- The non-UTF-8 and card-name fixes: read by OpenAI's model and by our own Claude code-quality reviewer.
- Memory pruning and undo wording, sprint resume and close, the Claude security reader's tool list and the signed-verdict documents: each fix was checked closed by the reader that found the problem.
- Our own Claude reviewers have now read the changes that were still owed a read after 2.3.2.
- The run-log and settings-file fixes: each was read before it landed by OpenAI's model (the settings-file fixes also by our own Claude reviewer), with no hold left open.
- The agent-teams setting change: read by our own Claude code-quality reviewer (pass, no hold).
- Of the two real-run proofs of the multi-model security review: the security step of a Claude-only project's sprint was driven by script as a gauntlet step, in a clone set up like an install, and passed (a whole sprint was not run); one full review run on the main branch with both readers side by side ran and did not pass.
- **Still owed:** a passing full multi-model security review over these changes before any public release.
- **One finding from a security read is open.** The three browser roles (visual review, design quality, test runner) keep a shell under your account. Text planted in a change under review, or in the product one of them looks at, could steer such a role into reading the secret that signs review verdicts and writing a signed security pass under another role's name. A public release waits for this to be fixed.

### Known issues
**Update**
- A file saved at the exact moment the update replaces it can still be overwritten; no portable compare-and-rename exists. A program that already holds a spent `.mc-new` file open can lose a save made as the update cleans it up.
- An edit you save in the seconds between the update's first look at a file and its plain update or removal of it can be overwritten or deleted, and reported as repaired or deleted. The update's backup holds it, so a rollback brings it back.
- Some plain writes copy over the file in place: a write that fails part-way leaves it cut short (a rollback restores it; with `--no-transaction` it stays so), and the copy writes through a hard link.
- A failure after the files are applied and before the update commits leaves them applied and the lock held, and the message does not say so or name the rollback.
- Keeping your local copy, or saving conflicts, can re-create a file you removed while the update ran.
- The plan can name a different `.mc-new` file from the one the update writes.
- **In a layered install, a key you added only to `.claude/settings.json` is dropped.** The settings compile rebuilds even a valid `settings.json` from the defaults and `.claude/settings.local.json`, on install and on each update. Put your own settings in `settings.local.json`.
- A rollback does not restore `.claude/settings.json`: the update keeps no backup of it, and the rollback still reports success.
- A `.claude/settings.local.json` that cannot be parsed makes the settings compile fail, and the update still says "Update applied", with only a warning.
- When a settings file is left as it is, some messages fall short: setup and the installer can describe a read error as invalid JSON, setup run with `--strict-manifest` can exit before its closing reminder, and the parse error can show one character of the file.
- A `scripts/hooks/build.js` that you edited and the update keeps still behaves as your copy does.
- A real installer run has printed that the sign-in check could not run; the cause is not yet known.
- When the pre-check stops an update over a tracked run log, the message names no file.
- A dry run does not announce the step that stops tracking run logs and run-state files, and that step is not counted in the migrations line or the install record.
- A local edit that changes only bytes that are not valid UTF-8 can read as no edit and be overwritten.
- The older upgrade steps from 0.1.x and 0.7.0 that rewrite the settings or paths file still read a non-UTF-8 file lossily.
- A `.gitignore` that is not UTF-8 does not get the `.mc/` line, and a line added to a UTF-16 one cannot be read by git.
- A few writers are not yet checked against links to folders outside the project: setup's `.gitignore` line, seed markers, and the agent store and settings. An `_mc/` folder that is a link to another folder inside the product is written through.
- The closing report still leaves some things out: the list of files kept under "your edits" and the lines for kept `_mc/` files (both printed earlier in the output), post-update warning and degraded results, and, in a dry run, warnings. Some kept or held files get a generic reason or are not reported, and in rare cases a failed `_mc/` write is not reported.
- "Run the update again; the file is replaced then" is not always true: for example, a file you have edited since is kept. A file that another program also blocks from being read is not retried, and a temporary file can be left behind.
- A file in `_mc/` that no record lists, and that you deliberately restored byte for byte to the installed copy, is replaced (it is named, and the update's backup holds it).
- After an update the install record can still name the earlier install commit.
- Portfolio sync can report the old version after an update that applied and then failed.
- Two update tests cannot run on Windows, because they need file links that Windows does not allow without extra rights. One tests that a file link in a shared folder pointing back into the project is neither replaced by a merge nor removed by a confirmed delete; the other, that the `.gitignore` line is not appended through a file link leading out of the project.
- `--rollback` still does not undo generated files written after the apply, or the `.gitignore` line.
- When an update stops or is rolled back after it stopped tracking files, the `.gitignore` lines it added stay; remove them by hand if you want. A rollback from a record written by an earlier version re-adds those files from disk instead of restoring git's exact entries.
- In rare cases the update's git index notice or rollback is not exact: a dangling tracked link is described as gone from disk, a change you make to git's index while the update runs can be counted as the update's, and in a repository whose current commit cannot be read, committed files are described as staged additions.

**Session scorecard**
- A scorecard card saved by 2.3.2 is left as it is after the update and cannot be saved again; the "Not saved" line says why.
- Files written by an earlier version are no longer cleaned up. Old cache files can hold raw transcript text, and old cards can hold names, paths and error text; a transcript cached before is read in full each time.
- A card you edited is still read and counted as the scorecard's own.
- Rare cases can still touch a file of yours: one put at a card's name in the instant before the save, one with exactly the shape of the write record, one at the cache marker's name, or one at the record's lock name (removed once older than ten minutes). A run that stops mid-save can later delete a file holding exactly the bytes it was about to write, or never replace the old card again.

**Reviews**
- The three browser roles keep a shell (see Review status).
- Google reading calls can still search the web and use that tool's scheduling and agent tools. The block on command and file tools relies on that tool's own permission system, and no test runs the tool.
- In a sprint's security review no lab reads the changed files or the repository facts, so its dependency and secrets checks have nothing to read.
- The diff and test results placed in a prompt are not fenced, so planted text can imitate a heading or a test record to the model. The oneshot reviewer prompt can include the whole file list in a prompt sent to an outside lab.
- The sprint's review step runs `npm audit` (it uses the network and can take up to two minutes); the oneshot prompt builder labels the diff without its real base and ignores a mistyped option.
- The QA audit command still tells its agent to run a git command that agent can no longer run.
- The new tool lists apply once Claude Code has loaded the new role files; start a new session after updating.
- Old role-file backups stay under `.claude/agents` until the backup tool runs (`node scripts/dispatch.js backups`).
- A security review over several packets has not yet had a real full run that passed.

**Release**
- The public copy stays at 2.3.1 and still cannot run the update (it carries no release capsule).
- **Two release checks are red; not every release check passed.** The regression check flags files that the release checks themselves write into the checkout while they run (a checkpoint marker, an event log and a test build record) and that its manifest list does not name. The check against the published public copy is red because the private releases since 2.3.1 changed or removed lines the public copy has (the README version and status lines, one README paragraph, three README known-issue lines that are now resolved, and one public allowlist entry); it clears when the public copy is next updated. Neither concerns the update path.
- One test, which times each hook, fails in full test runs on this machine and passes when run alone; no release check runs it.

## [2.3.2] — 2026-11-29

A private patch release; nothing new is public. Its main point is the update: an update no longer deletes or overwrites a file you added or edited in the framework folder (`_mc/` and the framework files). It keeps yours and writes the new version beside it. A dry run changes nothing, and a rollback never undoes a later edit of yours.

### Fixed
- **Files you added or edited survive an update.** In the `_mc/` folder, a file the update cannot prove it wrote, and that has stayed unchanged since, is kept. A file you added is left in place and named; for a file you changed that the release also ships, the new version is written beside it as `<file>.mc-new`. A file you create or change while the update is running is kept too, except in the one narrow case under Known issues.
- **An update no longer stops on run state or run logs your project has committed.** Before its checks, the update stops git from tracking the files its own check flags (the framework's `.mc/` state folder, and run logs such as an append-only decision log) and adds matching `.gitignore` lines; the files stay on disk. An update from 0.2.0 or later never loses a staged version: it checks each file before it stops tracking it, and stops, naming the file, if git's index holds a version that is neither in your last commit nor in the file on disk. One older step passes git's force flag; its files are checked before it runs. It also stops, changing nothing, on a file with an unresolved merge conflict or a submodule entry. The output lists every file it stopped tracking and every `.gitignore` line it added, and says the removals are staged, not committed, so your next commit records them. To keep tracking a file: `git --literal-pathspecs add -f -- "<file>"` and remove the `.gitignore` line the update added for it. If the update stops or is rolled back, it puts git's staged entries back exactly as they were, and says so; if that only partly works, it says the rollback failed and names what was not restored. If the update is run from an incomplete copy of Master Console that lacks this check, it stops with that reason and changes nothing.
- **A dry run writes nothing**, also when `--dry-run` is passed together with `--apply`.
- **Rollback keeps your later edits.** The update records what it wrote at the moment it wrote it, so a file changed afterwards is left as it is and named.
- **The update writes more safely.** A merge that fails part-way leaves the original file. The update refuses, and names the path, instead of writing or deleting through a link that leads out of the project; see Known issues for the writers not yet covered.
- **Settings merges drop less.** When there is no verified earlier copy to compare with, entries the new release does not have are kept and printed.
- **A plain apply says what it left behind.** Without `--confirm-deletes`, the files the release removed stay; the update lists them and says that running it again will not remove them. `/mc:update` now shows you the delete list before asking for removals.
- **An install carries more of what its skills run.** Several scripts and modules that shipped skills and agents call were missing from installed products, so those commands failed there.
- **GPT calls no longer hang** when the GPT tool has written its final answer and does not exit.
- **Security review results are judged strictly.** A review counts as passed only on its own signed verdict; a missing or unclear verdict, a lab that did not pass, or a checkout that changes during the review does not count as a pass.
- **Sprint and tracker tools write to the checkout you run them from**, not to another one that a session setting points at.
- **Guards close some gaps.** Raw model calls hidden behind prefixes or wrappers are now caught, skills in linked folders are read, and the path check no longer misses a file renamed only by letter case.
- **The periodic checkpoint is written where `/session:resume` reads it.**
- **The session scorecard stores less and writes more carefully.** It writes only where git ignores its folder, keeps file names as keyed hashes with the key outside the project, and labels a proposal as another model's suggestion.

### Changed
- **Reading GPT roles run read-only** with the shell off; writing roles can write only inside the workspace.
- **A security review too large for one lab can run as several packets**, and passes only when every packet passes.
- **The Claude-only security fallback (still off by default) can now record an accepted result**, always labelled as reviewed by Claude only. It is not yet proven by a real run.
- Corrected two lines in the 2.3.1 notes: how to update when you have the public copy, and what `git checkout` undoes after an update.

### Added
- **A model catalog command.** `/models:swap` can add or retire a model, or move a lab's default. It shows a plan until you add `--apply`, and refuses an edit that would move a role to another lab.
- **Close a sprint whose work is already on the main branch** (`--close-on-main`).
- **Bring a worktree's dispatch records into the main record**, adding only.
- **`/memory:verify --apply` carries out the corrections it plans.** It corrects or deletes contradicted memories through a checked copy-and-swap and keeps each original, so `--undo` can restore it; `--prune` removes old kept copies. It never runs unasked, and the first apply on a real memory store is your own choice.

### Review status
- Each piece of work in this release was reviewed before it landed by OpenAI's model, Google's model or both. The update change was read whole by OpenAI's model and its engine code by Google's.
- Our own Claude reviewers have not yet read most of this release's changes; those reads are still owed.
- Two real-run proofs of the multi-model security review are still owed: a Claude-only project's sprint run end to end with the review switched on, and one full review run on the main branch with both readers' selections side by side.
- The full multi-model security review runs over the whole change before any public release.

### Known issues
- A file saved at the exact moment the update replaces it can still be overwritten; no portable compare-and-rename exists.
- A few writers are not yet checked against links to folders outside the project: setup's `.gitignore` line, seed markers, and the agent store and settings.
- Two update tests cannot run on Windows, because they need file links that Windows does not allow without extra rights. One tests that a file link in a shared folder pointing back into the project is neither replaced by a merge nor removed by a confirmed delete; the other, that the `.gitignore` line is not appended through a file link leading out of the project.
- The update's closing summary does not repeat the list of files it kept; they are listed earlier in the same output, under "your edits" (files kept in `_mc/` are named on their own lines).
- `--rollback` still does not undo generated files written after the apply, or the `.gitignore` line.
- When an update stops or is rolled back after it stopped tracking files, the `.gitignore` lines it added stay; remove them by hand if you want. A rollback from a record written by an earlier version re-adds those files from disk instead of restoring git's exact entries.
- In rare cases the update's git index notice or rollback is not exact: a dangling tracked link is described as gone from disk, a change you make to git's index while the update runs can be counted as the update's, and in a repository whose current commit cannot be read, committed files are described as staged additions.
- A security review over several packets has not yet had a real full run.
- The public copy stays at 2.3.1 and still cannot run the update (it carries no release capsule).
- **Two release checks are red; not every release check passed.** The regression check flags files that the release checks themselves write into the checkout while they run (such as a checkpoint marker and a test build record) and that its manifest list does not name. The check against the published public copy is red because this release no longer carries some lines the public copy has (README known-issue lines this release resolves, and one public allowlist entry); it clears when the public copy is next updated. Neither concerns the update path.

## [2.3.1] — 2026-11-27

A fix release for the update path. Updating a product you have worked in (one that edited framework files or committed its local state) from 2.2.0 or 2.3.0 stopped before changing anything; it now applies.

### Fixed
- **Your edits to framework files are kept.** A framework file you edited is left as you wrote it when the new version does not change it. When both changed, markdown files are merged line by line; when the merge cannot be done cleanly, your file stays in place and the new version is written beside it as `<file>.mc-new` for you to compare. Check allowlists (`scripts/checks/*.allowlist.json`) are merged entry by entry: your additions stay, entries the release adds arrive, entries the release drops go away unless you added them. A value both sides changed differently is reported as a conflict, never picked silently. An edited file the new version removes is kept. Code files you edited that the release also changed still stop the update and name the file, as before.
- **`--accept-local-drift` no longer overwrites your edits.** It now only records the edited files; it is no longer needed, and kept for compatibility.
- **A committed `.mc/` folder no longer blocks the update.** Before its checks, the update removes `.mc/` from git's index (the files stay on disk) and adds `.mc/` to `.gitignore`; new projects ignore it from the start.
- **The post-update provider check names a provider that exists** (`antigravity`; the retired name `gemini` is accepted and mapped).
- **`node scripts/paths/gate.js` passes after an update**: the stale path names in shipped reference docs and scripts are fixed, and leftover mirror files under `_mc/` from removed skills are pruned.
- **Checks run by the update judge the project being updated**, even when the update is started from a session that points at another folder.
- **Rollback is safer.** A rollback restores the copies saved by `--save-conflicts` and the installed version record; it leaves in place any file you changed after the update and names it; where no record says what the update wrote, it saves your current copy before restoring. See Known issues for what it does not undo.

### Changed
- **Corrected 2026-11-28:** the update command in the next line needs a release capsule (`framework/releases/2.3.1/`) that the public copy does not carry; run from the public copy, it stops without changing anything. Updating from the public copy is not supported yet. Instead, stay on your current version, or reinstall: commit your work, then run the newer copy's `install.ps1 -Target <your-project>` and answer `y` at the fresh-install prompt. That overwrites the files the installer copies, including ones you edited (recover them from git; copy aside first any your `.gitignore` covers), does not remove files the new version dropped, and does not run the update's migrations. It has not been tested as a way to upgrade.
- **The update hands off to a newer engine.** From 2.3.1 on, running a product's own `scripts/mc/update.js` with `--source <newer Master Console checkout>` re-runs the newer checkout's engine (`--no-handoff` turns this off). Products still on 2.2.0 or 2.3.0 should run the newer checkout's engine directly once: `node "<checkout>/scripts/mc/update.js" --to 2.3.1 --target . --apply --confirm-deletes` from the product folder.
- **The release's upgrade check now updates a worked-in copy** (git-tracked, with a committed `.mc/` state file and edited framework files) and fails on any failed post-update check.

### Known issues
- **Corrected after release:** the line as first published said `git checkout` then undoes everything; it does not, and this is the corrected text. `--rollback` does not undo generated files written after the apply (the `_mc/` mirror, provenance markers, generated manifests) or the `.gitignore` line. Commit your work before updating. To put back every tracked file exactly as you committed it, run `git reset --hard` from the top folder of your repository; it discards staged and unstaged changes to tracked files, and it can delete a file or folder git does not track that stands where a tracked file is put back; other files the update added that git did not track before stay (for example new `_mc/` mirror files, `.provenance.json` markers, generated files, `.mc-new` and `.local-<version>` copies), and `git status` lists what is left. The update's own undo is `node scripts/mc/update.js --rollback <id>`. To remove the leftover files, first run `git status --porcelain --untracked-files=all`, which changes no files and names every untracked file (the `??` lines), yours included. Then delete only the files the update made, one at a time by file path: `git --literal-pathspecs clean -f -- "<file>"` (keep the quotes, so a name with spaces stays one path). Never give it a folder path: a folder can also hold files of yours. These commands do not restore, list or remove files your `.gitignore` covers. If the update removed a committed `.mc/` from git's index, `git reset -- .mc` puts it back.
- **Three release checks are red, as they were for 2.3.0; not every release check passed.** The ship-coverage check lists 598 framework files that no product receives and that have no recorded reason yet (the same list as at 2.3.0). The config-path check stops on four lists it has no rule for (two old review records and two public-copy lists); given rules, it reports one stale skip entry, the same as at 2.3.0. The full sealed-install check fails its telemetry step in all four install modes, the same as at 2.3.0; the sealed install itself is complete and does not reach back into the Master Console checkout. None of the three concerns the update path; the upgrade check, which now also updates a worked-in copy, passes.

## [2.3.0] — 2026-11-25

2.3.0 is the first public release since 2.1.0. Version 2.2.0 (below) was prepared but never published on its own; everything in it is included in 2.3.0.

### Added
- **Model presets with fallback lists.** Every role has an ordered list of models to try (the default preset, `.claude/agents/_org/presets/default.json`). Each list ends on Claude Opus 5.5, so a setup with only Claude still runs every role. Your own choice for a role is kept in `.claude/manifest.json`, never in the shipped role files.
- **Sign-in detection.** `/mc:health`, `/mc:setup` and the installer ask each tool's own status command whether you are signed in to Claude, Codex and Gemini. The answer is kept for 7 days.
- **Find and swap models (`/models:swap`).** `find` lists what each lab serves now and which configured models are gone; `swap` replaces one model with another across the shipped defaults or for one role; `undo` reverses the last swap and keeps later edits.
- **Security review models you can switch.** Each security review pass takes its provider, model and effort from your project's choice when you set one, checked against the model catalog; the shipped registry stays the default.
- **A Claude-only security fallback (opt-in, off by default).** When the other labs are known not to be signed in, a review read by Claude alone can be accepted, labelled as reviewed by Claude only and never counted as a multi-lab pass. See Known issues.
- **Session scorecard (`/session:scorecard`).** Reads what is already on disk (transcripts, git, the dispatch log) and prints wall and active time, idle time by cause, tokens by actor, review rounds and shipped units. Session start shows a short card; a wrap proposes one change when a threshold trips. Not in the public copy in this release: a fix to how its cache is protected is still under review.
- **One manifest command.** `node scripts/mc/manifest/regen-all.js` regenerates and verifies every manifest in one run.
- **A guard on agent spawns.** A hook refuses an Agent-tool spawn whose model is not a Claude model.
- **`/portfolio:new --parent <dir>`**, and an empty existing folder is accepted as the new product's home.
- **Plain words start the right skill (on by default).** Three plain-language hooks replace the old skill router: at session start Claude gets a map of the skills, and when a message matches one it gets one short line naming it and starts it with the Skill tool. A skill marked "~" (it deletes, deploys or spends) is never started by the model: the guard refuses it and you get the exact `/command` to type. `/plain` shows what the hooks add and whether routing is on; `/plain off` and `/plain on` switch routing (the guard stays on).

### Fixed
- **An install now copies every script its skills need.** The scripts behind `/models:check`, `/models:swap` and the growth skills, and `scripts/dispatch.js`, were missing from installed products, so those skills failed there. Update an existing product to get them.
- **The installer runs its own sign-in check**, never a sign-in script it finds in the target folder (`mc-setup.js` and `install.ps1`).
- **`/mc:update` conflict paths keep every copy.** `--save-conflicts` backs the live file up into the transaction, so a rollback restores it, and never overwrites an earlier saved copy; `--keep-local` never overwrites an earlier `.mc-new` or `.local-<version>` file.
- **The session scorecard cache no longer stores raw transcript bytes**, and its folder ignores itself, so a `git add -A` cannot commit it.
- **The launch-film scaffold stops before writing over existing files** in the folder you chose.

### Changed
- **Defaults.** GPT-6.2 Sol is the OpenAI default and the security panel's second pass. Gemini 4 Neon (High) is the default Google model for the security reviewer and the research lead. Claude Opus 5.5 is the default for alpha and the director of engineering; Fable 5.2 is opt-in.
- **Lighter review rules.** One review round sized to the risk; a finding holds only the unit it is about; only a security hole an outsider could use, data loss, or a false claim about a user's data holds anything else; two rounds is the ceiling. Small sprints skip the advisory plan pair and the release re-review.
- **Faster hooks.** Unused checks and advisory-only edit hooks are removed (see Removed); the commit-trailer guard and the inline-script write rule now advise instead of block; hooks write fewer log rows; the pre-commit check scans only the staged files.
- **`/session:end` runs the fast wrap by default.**
- **Turbo no longer grants pushes.** Claude Code's own safety check decides pushes, and it reads its trust rules only from your user settings. `node scripts/operator/trust-my-repos.js` is a script you run yourself (an agent never runs it). By default it only previews: it prints the lines it would add to the `autoMode` trust lists in your user settings file (`~/.claude/settings.json`) for this project's repository, and writes nothing. `--write` applies them, after saving a timestamped backup of the file next to it; every repository under your account is a separate choice, `--whole-account`; `--file <copy>` tries it on a copy. Non-force pushes to the trusted repository then stop being refused.

### Removed
- `scripts/checks/assert-mc-templates-shipped.js`, `file-usage-trace.js`, `reader-discipline.js`, `taste-gate-presence.js` (and their tests), the inert judge-consult hook `beta-gate.js`, the old skill router (`skill-router.js`, its catalog and its telemetry) and `/scan:voice-routing` (skills no longer carry `says:` phrase lists), and the edit hooks `region-marker-guard.js`, `save-session-lint.js`, `spec-test-staleness.js`, `step-hardcode-suggester.js`, `template-fillability.js`.

### Known issues
- **The Claude-only security fallback cannot accept a real review yet.** It needs a live Claude review lane with a signed record, and the security panel's only Claude lane runs inside the conductor, not in the script that decides; so it declines, and the review stays blocked rather than passing.
- **A saved "signed out" answer is used without a live re-check.** Anything that can already edit your project could forge it to move a role to a later model on its list; each such move is recorded, and security-review roles refuse instead of moving.
- **A full security panel run does not pass its final check yet.** It ends blocked rather than passing; a fix is planned.
- **No in-place update from public 2.1.0.** The public copy does not carry the release capsules the updater reads; install 2.3.0 fresh.
- **`--save-conflicts` and `--keep-local` rollbacks are incomplete.** A rollback does not put back a file that `--save-conflicts` replaced (your original stays in the saved-conflicts folder), and a `--keep-local` rollback deletes whatever is at a side file it wrote, even a newer file you saved there. Take a version-control checkpoint before an update with either flag.
- **`--rollback` does not undo a migration's renames** take a version-control checkpoint first).

## [2.2.0] — 2026-11-05

Prepared but never published on its own; it reaches the public copy as part of 2.3.0. 2.2.0 ships the 2.1.0 fix rounds that never reached the public tree, the additions below, and the portfolio-update fixes that let installed products update to the current framework. The per-sprint engineering ledger is [RELEASES.md](RELEASES.md); the capsule and commit history are the record for the individual fix-round changes.

### Added
- **`/growth:launch-film` — a workflow skill for producing a launch film.** Scaffolds a Remotion project into the user's own chosen video folder (never a product dependency) and documents the render, assemble and release-encode steps, with a matching `_guides/LAUNCH_FILM_GUIDE.md` and ADR-0043. Workflow only — it carries no creative or content rules. Remotion's licence is stated as in ADR-0043 (free for individuals and organisations of up to 3 people; a paid Company License from 4 people) with no cost-free claim.

### Changed
- **The removal of the pre-2.0.0 names moves to 3.0.0.** The `warp:*` command aliases, the `.warpos/` / `_warpos/` directory fallbacks, and the `WARPOS_*` environment and settings names were announced for removal in 2.2.0 (itself moved there from 2.1.0). They are **NOT removed in 2.2.0** — they keep working as deprecated aliases and read-fallbacks. The removal moves to the **3.0.0** major. The rename-partition compat windows, the alias map (`removeIn` / `expiryVersion`), and every deprecation notice now state 3.0.0; nothing is removed in this release.
- **A new release gate, `published_emit_drift`, refuses a release whose source would drop content already present in the published public tree.**
- **`/portfolio:sync` now drives real per-product updates.** It passes `--to` (the target version), `--source` (the MC clone) and `--target` (each product) to the update engine and applies with `--apply`; previously it ran the engine with no arguments, so every product exited with "Missing --to." The `/mc:update` skill documents the explicit `--source` form for a canonical clone that is not a `master-console`/`MC`/`mc` sibling.
- **Lean-gauntlet narrowing is on by default.** `scripts/sprint/gauntlet-decision.js` now defaults `leanAuto` on, so a sprint runs the gauntlet package its change trailer and touched files call for instead of the full roster every time. A release, an unclassifiable change, a security-surface touch, a Golden-path entry file, and a size or stale-map escalation still widen the package to full. The R-5 seeded-defect differential gates the change: lean shows **zero misses on the seeded corpus** (`missed_by_lean = 0` in every column, with a per-column green control). The corpus's consumer cases are all name-siblings, so generality beyond the seeded corpus rests on the selector's unit tests rather than the differential alone; a non-sibling consumer case is tracked for the next corpus revision.

### Known issues
- **`--rollback` does not undo a migration's renames.** Upgrading a pre-2.0.0 install across the WarpOS→MC rename runs file moves the transaction does not reverse, so `--rollback` leaves a hybrid tree (restored legacy roots plus the new `_mc/` roots). Take a version-control checkpoint before a cross-rename upgrade and reset to it for a clean revert.

### Fixed
- **A refused gauntlet selection now halts instead of silently falling back to unchecked review conduct.** Inside `/sprint:full` the gauntlet step resolves a forced-full decision and halts (`gauntlet_resolution_refused`) when even that yields no decision, rather than conducting a 2.0.0 legacy review that does not verify the reviews ran yet reports success.
- **A gauntlet close is now bound to the commit its reviews ran on.** The close records and compares the review head against the selection head and refuses a close whose asserted head does not match, so a full set of reviews recorded at an older commit can no longer close a newer one.

## [2.1.0] — 2026-10-09

### Added
- **Lean gauntlet (E-LEAN-GAUNTLET-001).** During an active sprint each commit carries a change trailer (`change`, `blast`, `risks`); a commit-message guard checks it, fails open on its own errors and has a kill switch. A package selector, `scripts/sprint/gauntlet-package.js`, picks the gauntlet package from the trailer and the files a change touches, so a small change no longer pays for the whole suite. A differential oracle checks the selector's choice against the full suite and subtracts the quarantine register. A review conducted on the verified path is scoped to the change's Focused and Touchpoint files; the unchecked fallback under Known issues runs it unscoped.
- **Operator message contract (E-SELF-MONITOR-001).** Status messages use fixed headers and an executive register. A Stop-hook lint checks them; it is on by default and can be switched off per install.
- **Voice skill routing (E-VOICE-SKILLS-001).** Skills declare the sentences that should reach them (`says:` in their frontmatter), and a deterministic prompt-time router maps a dictated sentence to its skill. Irreversible skills always ask before running. Permission-widening skills also always ask, however exactly they are named: a skill whose name has a word starting with `turbo` or `authoriz` (for example `/session:turbo`, `/permissions:authorized`, `/scan:turbo-spend`), and any skill suggested with a `--turbo` flag. Skills whose file marks them confirm-first on a fuzzy match (`/mode:sprint`, `/mode:adhoc`, `/mode:solo`, `/sprint:full`) run when named exactly and ask otherwise. When a catalog is present but its generator is missing or cannot be read, the router treats the catalog as untrusted and asks before every skill.

### Changed
- **Model refresh (2026-10-03).** The model catalog is refreshed. Builders and other doers move to Claude Sonnet 5.5, and the OpenAI lanes default to the GPT-6 family. The Claude provider default and the in-process roles stay on Claude Opus 4.8 until a later release proves what the harness serves. Reviewer defaults stay where they were until a replay proof lands. The codex resolver prefers the newest npm `@openai/codex` over an older bundled binary, and never runs a candidate binary before it passes the path guards.
- **Deprecation window extended.** The pre-2.0.0 skill aliases, environment variables and directory fallbacks named in the 2.0.0 deprecation policy below were announced for removal in 2.1.0. They now stay through 2.1.x and are removed in 2.2.0.
- **Deprecated command aliases hidden.** The 33 deprecated alias forwarders no longer appear in the skill menu or the skill catalog, and Claude Code no longer lists them as slash commands. Claude can still run one when asked for it by name. They are removed in 2.2.0.

### Fixed
- A close whose differential fails writes a refusal, not a closed event. Before, a close could report the full package with no reviews dispatched.
- A failed gauntlet stage now halts the sprint and shows the stage's output, instead of stopping silently.
- The codex resolver no longer runs binaries found on PATH before validating them, and no longer passes a path through `cmd.exe`.
- The voice router no longer reaches a confident match from a negated or past-tense mention ("disable turbo mode", "I already ran the full scan"), and a skill with a missing confirm class asks instead of running.
- The operator-contract lint accepts text after a header, needs a real command signal before it calls a line a command, and classifies code fences by what they hold.
- Test runs no longer write fixture rows into the real events log.
- The sprint audits (beta honesty, hook coverage, manager consult) no longer drop rows through a quarantine filter: no `events-quarantined` row, and no listed fixture id, can hide a sprint from them. The audits keep their own static exemptions (see Known issues); historical test-fixture rows outside them now show up as findings on their own fixture sprint ids.
- Every gauntlet package close is held to the release-class rules (no skipped review stage, no `--lenient`), and no stage is satisfied by the selection's own word: a stage needs its record or evidence.
- The codex path guards compare native real paths on both sides, and an npm-installed codex now runs as `node` with the package's own entry script instead of through its `.cmd` shim.

### Known issues
- **GPT-6 default lanes need codex 0.160 or newer** (npm `@openai/codex`). The desktop-bundled codex 0.146 returns HTTP 400 on every GPT-6 lane. The resolver prefers the newer npm binary, and `models:check` warns whenever the codex it finds is older than 0.160, but a machine with only the bundled binary gets errors on those lanes.
- **Codex and agy runs cannot prove which model served them.** The dispatch smoke checks that codex itself reports running the requested model; there is no server-attested served id, agy reports none at all, and the model's own answer about its id is not reliable. Tracked as ED-230.
- **A refused gauntlet selection falls back to unchecked review conduct.** When `/sprint:full` conducts a sprint and the gauntlet selection cannot be resolved, the gauntlet step falls back to 2.0.0's review conduct, which does not verify that the reviews ran and reports success. That happens on a commit with no change trailer while the sprint is active, an invalid trailer, a commit trailer lower than the ticket's classification, a sprint registry that cannot be read at either the merge base or the commit's parent, no merge base with the default branch, a HEAD that equals its merge base (nothing to diff yet), any error while selecting, and a sprint hook-point registry with no gauntlet reviewer row for a release-class change (the shipped registry has them). An error thrown while the gauntlet step is being conducted is also reported as success. Pending a product decision; tracked as ED-489.
- **The in-process gauntlet close can be satisfied by another run's records.** Inside `/sprint:full`, the stage check counts a review from any completion record for that role in the time window, signed or not and from any sprint. The signed, sprint-scoped CLI close (`gauntlet-package.js close`) is not part of the release path. Tracked as ED-488.
- **A gauntlet close is not bound to the commit its reviews ran on.** A full set of reviews recorded at an older commit can close a newer one. Tracked as ED-490.
- **A package close checks that each review ran, not what it concluded.** A failing review still counts as a completed stage at close; the release decision reads the verdicts separately. Test and mechanical stages (including the full-suite stage) pass on any non-empty evidence file the caller names with exit 0, or on a skip with any reason; the close cannot tell whether a runner wrote the file. Tracked as ED-466.
- The constant full-package obligation names qa-reviewer and security-reviewer only, so a CLI close does not demand the frontend, backend or visual reviewers that `/sprint:full` conducts for a code sprint's full roster.
- **The operator-contract lint fails open by design.** A crash or malformed input lets the turn end normally; the lint shapes messages and is not a security control.
- **Older event logs still hold test fixture rows.** Rows that test runs wrote before this release stay in the logs, which are append-only, and the sprint audits report those outside their static exemptions as findings on their fixture sprint ids. Readers can recognise them by sprint or unit id: `SP-CLI2`, `SP-DIFF`, `SP-GAP7-CLI`, `SP-POISON`, `SP-R3STRICT-*`, `SP-R3LENIENT-*` and `SP-DIFFQ-*` on gauntlet-package events; `SP-T` and `SP-GP-*` on manager-consult events; `SP-TEST-*` sprints and beta-consult rows that cite an `SP-J<n>` rubric; and the `ROADMAP.md` `[S-PF-01]` ledger receipt.
- **A permission-widening skill without `turbo` or `authoriz` in its name relies on stale-catalog detection.** The router decides "permission-widening" from those two name stems; any other skill is held to confirm-first only by its catalog entry, so a stale catalog with a readable generator relies on the router's stale-catalog check alone.
- An install made with `scripts/mc-setup.js` ships neither `scripts/generate-skill-catalog.js` nor a skill catalog, so the router has nothing to route and suggests nothing; the voice skill routing above works only where the generator and a catalog exist. If installs ever carry a catalog, they must also carry a way to check that it is current (the generator or a stamped hash), or the stale-catalog bypass returns; until then the router treats such a catalog as untrusted and asks before every skill. Tracked as ED-492.
- **The sprint audits keep static exemptions.** Hook coverage also skips sprint ids that start with `SP-J` or `SP-TEST`, and manager consult skips those that start with `SP-J`; beta honesty audits `SP-J` sprints but skips some of its checks for them.
- **Migrated alias skills still name 2.1.0.** Alias skills that the 1.2.0 → 2.0.0 migration wrote into a product say "Removed in mc@2.1.0". The removal is in 2.2.0.
- **2.0.0 and 2.1.0 ship without a release capsule.** `framework/releases/` holds capsules through 1.2.0 only. Tracked as ED-495.

## [2.0.0] — 2026-10-06

### Deprecation policy
- warp:* / scan:warpos-* skill aliases, WARPOS_* env, and _warpos//.warpos/ directory fallbacks are supported through 2.0.x and REMOVED in 2.1.0. **Moved on 2026-10-06:** the removal is now in 2.2.0, and 2.1.0 keeps them working (see [2.1.0]).

### Changed
- **Identifier layer.** The engine's identifiers move to the `mc` slug: `mc:*` skills and `scan:mc-*` scans, `MC_*` environment variables (read through one read-both helper that prefers the new name), the `_mc/` and `.mc/` directories, the `MC.md` gap register, and `mc@` release tags from this release on. Installs at 1.2.0 upgrade through `migrations/1.2.0-to-2.0.0/` (directory layout, settings and hook wiring, skill references). Home-directory state is read from the new location first and the old one second; nothing is moved automatically.
- **Rebrand, brand layer.** The project is now **Master Console**.
- Root docs reorganised: the `GEMINI.md` sunset tombstone was removed per its ADR-0036 removal-trigger (Gemini routes through `ANTIGRAVITY.md`).

### Added
- `CONTRIBUTING.md`, `SECURITY.md` (GitHub private vulnerability reporting, no e-mail), `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), this `CHANGELOG.md`.
- `LICENSE` (AGPL-3.0), a root `package.json` (`npm test` runs the node test suite) and a license-match check.

### Removed
- Per-run runtime artifacts untracked.

## [1.2.0] — 2026-07-29

### Changed
- `/memory:verify` ships with its `--apply` executor **held fail-closed**: it could not guarantee that a successful delete leaves untouched bytes alone (it rewrote line endings of retained lines) or that a failed run leaves the store unchanged while reporting so. There is no override. The read-only detector (`scripts/checks/memory-integrity.js`) ships and is useful on its own: missing index targets, unindexed memory files, duplicates, invalid frontmatter, malformed index lines.
- Two release gates that were killed on hosts with a large working tree (untracked-file listing outgrew the buffer) now bound the read and name the error; they report an honest *incomplete* rather than an opaque failure.
- The review process's finding-class boundaries (byte-fidelity, transaction-honesty) and the no-relabelling rule now live in a tracked ADR.

No breaking changes, no schema changes, no migrations.

## [1.1.0] — 2026-07-23

Capsule cut from `main`; release notes were not written at the time (the capsule carries the generated placeholder).

## [1.0.0] — 2026-07-22

The capsule's notes were left as the generated placeholder.

## [0.17.0] — 2026-06-28

Capsule cut from `main`; notes left as the generated placeholder.

## [0.16.0] — 2026-06-12

### Added
- **Product Foundation seams:** every app scaffold ships a telemetry seam (`src/lib/telemetry/`, pluggable sink, fail-open); spinup intake captures the tech stack into a parseable `## Tech Stack` table; a founder-allowlist `/admin` route with HMAC-signed session cookies; a machine-readable `FOUNDERS_CHECKLIST.md`; new `_guides/` (analytics, deployment, admin tooling) and `_knowledge/` domains; five situational playbooks; a mobile billing policy (in-app digital goods route to platform billing by default).
### Fixed
- Dispatch and lifecycle hardening: epsilon-runtime spawn-grace race, review-fallback enforcement, registry-derived build-chain roles, spoofed-timestamp window clamp, sprint-id correlation; team-guard/mode-guard bypass classes; turbo spend and authorization integrity; dispatch wrappers thread live mode into contract validation.

## [0.15.4] — 2026-06-08 · [0.15.3] — 2026-06-07 · [0.15.2] — 2026-06-07 · [0.15.1] — 2026-06-06 · [0.15.0] — 2026-06-06

Rapid capsules during the lifecycle sprints (epic tracking suite `/epic:*`, lifecycle store, planning-principles enforcer, turbo hardening, `bootstrap:spinup`). Notes were left as the generated placeholder in each capsule.

## [0.14.0] — 2026-06-05

### Changed
- **From a developer tool to a company (ADR-0007).** The mode-shaped agent folders are replaced by a department tree — `president/`, `product/`, `engineering/`, `growth/`, `_system/`, `_org/` — with mode-agnostic workers: 33 real agent specs (directors, leads, and the builder/reviewer/fixer roster).
- **`role-registry.json` keystone** — one source of truth for role identity, model, authority, dispatch route and reporting lines; dispatch consumers and the parity enforcers derive from it (ADR-0008, ADR-0010).
### Added
- **`_knowledge/`** — a shared institutional brain with library and store domains; `/knowledge:integrate` wires domains into consumer specs, `/knowledge:coverage` enforces it.
- **Sprint mode (`/mode:sprint`)** — ε conducts plan → design → build → gauntlet → release → retro from a declarative hook-point registry; β judges the four phase boundaries.
- **ε sprint runtime with real dispatch (ADR-0009)** — CLI-routable roles dispatch through the node runtime, the in-process roster through the harness with evidence-bound completion records; `recordAgentDispatch` refuses to write a record without a real outcome (the fake-green guard).
- Enforcers wired into `/scan:full`: `scan:cutover-completeness`, `scan:role-parity`, `scan:knowledge-coverage`, `scan:skill-hook-coverage`, `scan:sprint-hook-coverage`.
### Breaking
- Agent-folder paths changed; consumers receive the new tree via `/warp:update`.

## [0.13.1] — 2026-06-01

### Fixed
- Release orchestrator: `release-canonical.js` regenerates the framework manifest, the installed snapshot and `_warpos/MANIFEST.json` right after the capsule is built.

## [0.13.0] — 2026-06-01

### Added
- **`models:` skill suite** — `/models:check` (audit the dispatch catalog against vendor catalogs), `/models:update`, `/models:route`, `/models:router` (the dispatch console panel).
- Model catalog audited across all three providers; a new enforcer asserts the primary Gemini model agrees across every dispatch pin-point.
### Fixed
- Gemini key precedence (an interactive login no longer loses to an env key) and the auth prerequisite surfaced as a day-zero step.

## [0.12.1] — 2026-06-01

### Added
- **Guides skill suite** — `/guides:organize`, `/guides:integrate`, `/guides:coverage` on top of the `/guides:write` anchor contract; seven launch guides indexed in `_guides/registry.json` (schema `warpos/guides/registry/v1`).
- Growth agents and the five `growth:*` skills refined.

## [0.12.0] — 2026-05-31

Capsule cut from `main`; notes left as the generated placeholder. The `/guides:write` anchor contract, `_reports/` ELI5 reporting, and `scan:warpos-layer-diff` landed in this window.

## [0.11.1] — 2026-05-30

### Added
- **`/scan:version-coherence`** — one enforcer for version and schema-label drift across every manifest (including `.claude/manifest.json` and `install.ps1`); wired into `/scan:full` and the release gates.
### Fixed
- The release engine now bumps `.claude/manifest.json#warpos.version` and `install.ps1` along with `version.json`.

## [0.11.0] — 2026-05-30

Capsule cut from `main`; notes left as the generated placeholder. The lanes (untrusted-content ingest firewall, `/etc` authoring + eval harness, component-library scaffold wiring, role-parity enforcer) landed in this window.

## [0.10.0] — 2026-05-25

Capsule cut from `main`; notes left as the generated placeholder. The new-product on-ramp (`bootstrap:spinup`, `bootstrap:lastmile`), `/session:turbo`, `/permissions:authorized` and the install-completeness sprint landed in this window.

## [0.9.0] — 2026-05-23

### Added
- **Install pipeline reliability checkpoint:** a five-scenario install/update test matrix (18 s) with regression injection, per-file status reporting (`added` / `repaired` / `unchanged` / `conflict`), idempotent applies, versioned migrations that skip already-applied steps, `userModified` tracking, `release-build` refusing a stale manifest, `.claude/manifest.json` always present. Purely additive.

## [0.8.2] — 2026-05-20

### Added
- `version-bump-guard.js` (refuses commits that stage framework files when the capsule for the current version already exists), `ledger-presence-guard.js`, `lint-hook-output.js`.
- Skills since 0.8.0: `/sprint:full` (autonomous plan → design → execute → release-prep → retro), `/check:ac-coverage`, `/check:node-procs`, `/enforcement:log` and `/enforcement:list`.
- Rolls in the notes 0.8.1 never received.

## [0.8.1] — 2026-05-20

Patch capsule; notes carried by 0.8.2.

## [0.8.0] — 2026-05-14 · [0.7.2] — 2026-05-14 · [0.7.1] — 2026-05-14 · [0.7.0] — 2026-05-14 · [0.6.1] — 2026-05-14 · [0.6.0] — 2026-05-14 · [0.5.0] — 2026-05-13

The hardened update pipeline (preflight + transactional apply + postflight), turbo as a mode argument, the sprint routing-policy enforcer, the Sprint Workflow v0.2 multi-sprint parallelism and the `/portfolio:bootstrap` brief skill. Capsule notes were left as the generated placeholder; the RELEASES.md sprint rows link the per-sprint changelogs.

## [0.4.4] — 2026-05-12

### Fixed
- **Critical dispatch-stdin fix.** The 0.3.0 `spawnSync` conversion passed the prompt as a string on Windows and silently broke every cross-provider review; restored.

## [0.4.3] — 2026-05-11

### Fixed
- `install.ps1` regenerates `framework-manifest.json` against the target tree instead of copying the canonical snapshot, so `/warp:doctor` stops reporting a permanently stale manifest in product repos.

## [0.4.2] — 2026-05-11

### Fixed
- Three install bugs in 0.4.0/0.4.1: `scripts/sprint/` and `scripts/dispatch/` missing from the manifest allowlist (sprint commands shipped without their engine), plus two manifest/snapshot defects. Products on 0.4.0/0.4.1 re-bootstrap once.

## [0.4.1] — 2026-05-11

### Changed
- `update.js` auto-discovers a canonical clone (sibling `../WarpOS/`, `../warpos/`, `manifest.json#warpos.source`, `framework-installed.json#source`) so `/warp:update --to <v>` works without `--source`.

## [0.4.0] — 2026-05-11

### Added
- **Sprint Workflow v0.1** — `/sprint:plan`, `/sprint:design`, `/sprint:execute`, `/sprint:release` as a product workflow layer above the modes, with plan contracts, tickets, crash-safe progress and an approval-aware stop condition.
- **Reliability prerequisites** (source landed as 0.3.0, never capsule-released): the dispatch-route guard (blocks raw `codex exec` / `gemini -p` / piped `claude` from Bash), dispatch telemetry, and nine further workstreams.

## [0.3.0] — 2026-05-11 (source only, no capsule)

Framework-reliability prerequisites; released with 0.4.0.

## [0.2.2] — 2026-05-04

### Fixed
- The migrations loader walks the semver chain (wildcard `from` patterns), so 0.1.x installs upgrade in one `/warp:update` call instead of silently skipping every migration.

## [0.2.1] — 2026-05-04

Capsule cut from `main`; notes left as the generated placeholder.

## [0.2.0] — 2026-05-03

### Changed (breaking)
- Structural rename pass: `requirements/` → `_requirements/`, `docs/` → `_docs/`, `warpos/` → `framework/`; requirements chapters renumbered; `docs/*` framework dirs merged back into `_requirements/*`.
### Added
- Six `paths.json` keys for the most-hardcoded literals; ten `/check:warpos-*` regression-prevention skills; `.gitignore` template additions distributed via the framework.

## [0.1.4] — 2026-05-02

Capsule cut from `main` (2026-05-01 local time / 2026-05-02 UTC); notes left as the generated placeholder.

## [0.1.3] — (no capsule; known gap)

## [0.1.2] — 2026-05-01

### Changed
- Product-repo promotion made generic (the source slug is read from the manifest, not hard-coded); `/warp:promote` rewritten as a source-to-canonical reconciler; the recommended next action no longer auto-pushes.

## [0.1.1] — 2026-05-01

### Added
- Quality-gate hardening: the 14-gate release-gates suite, production-baseline and contract-versioning gates, session telemetry rollup, and the third Refactor & Rename Hygiene rule in `CLAUDE.md`.

## [0.1.0] — 2026-04-30

### Added
- **First versioned baseline.** `paths.registry.json` as the single source of truth for path keys with `scripts/paths/build.js` generating every view; framework-manifest schema v2 (stable ids, hashes, merge strategies, ownership); `framework-installed.json` v2; the path-coherence gate and the write-time `path-guard` / `path-registry-guard` hooks.

Before 0.1.0 the framework was unversioned.
