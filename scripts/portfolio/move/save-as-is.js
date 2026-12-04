'use strict';
const cp = require('child_process');
const path = require('path');
const { MoveRefusal, saveJ } = require('./journal');
const { gitBin } = require('./git');
const { addSnap, restoreSnap, gitStateFiles, refStorage, shaFile } = require('./snapshot');

function gitWrite(args, cwd) {
  const bin = gitBin(cwd);
  if (!bin) return { code: -1, stdout: '', stderr: 'git was not found on the program path' };
  const r = cp.spawnSync(bin, args, {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 10 * 60 * 1000, maxBuffer: 1 << 26,
    env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0' }),
  });
  return { code: r.status === null ? -1 : r.status, stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim() };
}

function statusEntries(repo) {
  const bin = gitBin(repo);
  if (!bin) return null;
  const raw = cp.spawnSync(bin, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'], {
    cwd: repo, windowsHide: true, timeout: 60000, maxBuffer: 1 << 26,
    env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
  });
  if (raw.status !== 0) return null;
  const parts = raw.stdout.toString('utf8').split(String.fromCharCode(0)).filter((x) => x !== '');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2);
    out.push({ rel: parts[i].slice(3), code });
    if (/[RC]/.test(code) && i + 1 < parts.length) { i++; out.push({ rel: parts[i], code: code + ' (old name)' }); }
  }
  return out;
}

function saveAsIs(repo, J, { message } = {}) {
  if (!message || typeof message !== 'string') throw new MoveRefusal('A message for the save-as-is commit is needed. Nothing has changed.');
  const st = gitWrite(['status', '--porcelain', '--untracked-files=no'], repo);
  if (st.code !== 0) throw new MoveRefusal("Could not read the project's git state. Nothing has changed.");
  const br = gitWrite(['symbolic-ref', '-q', '--short', 'HEAD'], repo);
  const branch = br.code === 0 ? br.stdout : null;
  if (!st.stdout) { J.saveAsIs = { commit: null, branch, snaps: [] }; saveJ(J); return { commit: null, branch }; }
  if (refStorage(repo) !== 'files') {
    throw new MoveRefusal('This project keeps its git references in a storage format other than plain files, so the save-as-is commit cannot be undone exactly and was not made. Nothing has changed. Save the changes yourself, or leave them out, and run the move again.');
  }

  const snaps = gitStateFiles(repo).map((f) => addSnap(J, f));
  J.saveAsIs = { commit: null, branch, state: 'committing', snaps };
  saveJ(J);

  const beforeList = statusEntries(repo);
  const covered = [];
  for (const e of beforeList || []) {
    const file = path.join(repo, ...e.rel.split('/'));
    covered.push({ file, rel: e.rel, code: e.code, sha: shaFile(file) });
  }

  const rollback = () => {
    const bad = [];
    for (const s of snaps) {
      const r = restoreSnap(s, { expectSha: shaFile(s.file) });
      if (r !== 'restored') bad.push({ file: s.file, why: r.replace(/^left: /, '') });
    }
    const seen = new Set(bad.map((b) => b.file));
    const add = (file, why) => { if (!seen.has(file)) { seen.add(file); bad.push({ file, why }); } };
    for (const c of covered) {
      let cur; try { cur = shaFile(c.file); } catch (e) { cur = undefined; }
      if (cur !== c.sha) add(c.file, 'changed while the commit was tried, and it was not put back');
    }
    const afterList = statusEntries(repo);
    if (beforeList === null || afterList === null) {
      add(repo, "git's file list could not be read, so the files could not be compared");
    } else {
      const was = new Map(beforeList.map((e) => [e.rel, e.code]));
      const now = new Map(afterList.map((e) => [e.rel, e.code]));
      for (const rel of new Set([...was.keys(), ...now.keys()])) {
        if (was.get(rel) !== now.get(rel)) add(path.join(repo, ...rel.split('/')), was.has(rel) ? (now.has(rel) ? 'its state in git changed while the commit was tried' : 'it is no longer listed as changed') : 'it was changed or created while the commit was tried');
      }
    }
    return bad;
  };
  const fail = (text) => {
    const bad = rollback();
    if (!bad.length) { J.saveAsIs = null; saveJ(J); throw new MoveRefusal(`${text}; no change to any file git lists was found. Files git ignores were not compared.`); }
    J.saveAsIs = { commit: null, branch, state: 'rollback-incomplete', snaps, covered, named: bad.map((b) => b.file) };
    saveJ(J);
    const names = bad.map((b) => `${b.file.split(path.sep).join('/')} (${b.why})`).join('; ');
    throw new MoveRefusal(`${text}, and these were NOT put back as they were: ${names}. Check them by hand; the move's record keeps what is needed to finish. Files git ignores were not compared.`);
  };
  const add = gitWrite(['add', '-u'], repo);
  if (add.code !== 0) fail('Could not stage the tracked changes');
  const commit = gitWrite(['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'commit', '-m', message], repo);
  if (commit.code !== 0) fail('The project refused the save-as-is commit (its own checks did not pass)');
  const head = gitWrite(['rev-parse', 'HEAD'], repo);
  for (const s of snaps) s.afterSha = shaFile(s.file);
  J.saveAsIs = { commit: head.stdout || null, branch, state: 'committed', snaps };
  saveJ(J);
  return { commit: J.saveAsIs.commit, branch };
}

function saveAsIsNote(J) {
  const rec = J && J.saveAsIs;
  const c = rec && rec.commit ? rec.commit : null;
  if (!c) return 'The saved commit was left in place.';
  const b = rec.branch ? ` on branch ${rec.branch}` : '';
  return `The save-as-is commit ${c}${b} was left in place, so the saved changes are still in it. To take them back out of the commit, check out ${rec.branch ? `branch ${rec.branch}` : 'the branch it is on'} and run: git reset --soft ${c}^`;
}

function undoSaveAsIs(J) {
  const rec = J && J.saveAsIs;
  if (!rec || !Array.isArray(rec.snaps)) return [];
  if (rec.state === 'rollback-incomplete') {
    const results = [];
    for (const s of rec.snaps) {
      let cur; try { cur = shaFile(s.file); } catch (e) { cur = undefined; }
      results.push({ file: s.file, result: cur === s.sha ? 'restored' : 'left: still not as it was before the commit was tried' });
    }
    for (const c of Array.isArray(rec.covered) ? rec.covered : []) {
      let cur; try { cur = shaFile(c.file); } catch (e) { cur = undefined; }
      if (cur !== c.sha) results.push({ file: c.file, result: 'left: a tracked file that the commit would have covered is not as it was' });
    }
    const covers = new Set((Array.isArray(rec.covered) ? rec.covered : []).map((c) => c.file));
    for (const f of Array.isArray(rec.named) ? rec.named : []) {
      if (!covers.has(f) && !rec.snaps.some((s) => s.file === f)) results.push({ file: f, result: 'left: changed while the commit was tried, and it was not put back; check it by hand' });
    }
    if (results.every((r) => r.result === 'restored')) { rec.state = 'undone'; saveJ(J); }
    return results;
  }
  const differs = [];
  for (const s of rec.snaps) {
    let cur;
    try { cur = shaFile(s.file); } catch (e) { differs.push(s.file); continue; }
    if (cur !== s.sha && (typeof s.afterSha === 'undefined' || cur !== s.afterSha)) differs.push(s.file);
  }
  if (differs.length) {
    const names = differs.map((f) => path.basename(f)).join(', ');
    return [{ file: null, result: `left: ${saveAsIsNote(J)} These git files no longer hold what the save left, so none were put back: ${names}.` }];
  }
  const results = rec.snaps.map((s) => ({ file: s.file, result: restoreSnap(s, { expectSha: s.afterSha }) }));
  if (results.every((r) => r.result === 'restored')) { rec.state = 'undone'; saveJ(J); }
  return results;
}

module.exports = { saveAsIs, undoSaveAsIs, saveAsIsNote };
