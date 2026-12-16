// Private standalone Google Apps Script. No Web App deployment, no public URL.
// Script properties: TENANT (document-manage or bpnm), DRIVE_AGENT_SECRET (64 hex).
// Only the account that owns the trigger should edit this project.
function installDriveSchedule() {
  const config = sgiiConfig_();
  sgiiRequest_(config, 'poll', {});
  DriveApp.getRootFolder().getId(); // verify that Google authorization was granted
  const old = ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sgiiDriveTick');
  ScriptApp.newTrigger('sgiiDriveTick').timeBased().everyMinutes(5).create();
  old.forEach(t => ScriptApp.deleteTrigger(t));
}

function removeDriveSchedule() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sgiiDriveTick')
    .forEach(t => ScriptApp.deleteTrigger(t));
}

function sgiiConfig_() {
  const props = PropertiesService.getScriptProperties();
  const tenant = props.getProperty('TENANT');
  const key = props.getProperty('DRIVE_AGENT_SECRET');
  if (!['document-manage', 'bpnm'].includes(tenant) || !/^[a-f0-9]{64}$/.test(key || '')) throw Error('SETUP_REQUIRED');
  return {
    tenant: tenant,
    url: 'https://' + (tenant === 'document-manage' ? 'document-manage' : 'bpnm') + '.tungcv.vn/api/drive-agent',
    key: key.match(/../g).map(v => {const n = parseInt(v, 16); return n > 127 ? n - 256 : n;})
  };
}
function sgiiHex_(bytes) {
  return bytes.map(v => (v & 255).toString(16).padStart(2, '0')).join('');
}
function sgiiRequest_(cfg, action, args) {
  const payload = JSON.stringify(Object.assign({action:action, tenant:cfg.tenant, time:Date.now(), nonce:Utilities.getUuid()}, args));
  const input = Utilities.newBlob('sgii-drive-v1\n' + payload).getBytes();
  const signature = sgiiHex_(Utilities.computeHmacSha256Signature(input, cfg.key));
  const response = UrlFetchApp.fetch(cfg.url, {method:'post', contentType:'application/json', payload:payload,
    followRedirects:false, muteHttpExceptions:true, validateHttpsCertificates:true,
    headers:{'X-Drive-Signature':signature}});
  if (response.getResponseCode() !== 200) throw Error('AGENT_HTTP_' + response.getResponseCode());
  return JSON.parse(response.getContentText());
}
function sgiiCheckFolder_(folder) {
  if (!folder || folder.isTrashed() || folder.getSharingAccess() !== DriveApp.Access.PRIVATE) throw Error('DRIVE_ACCESS');
  return folder;
}
function sgiiSessionFolder_(parent, cfg, job) {
  const name = cfg.tenant + '-' + job.id;
  const iterator = parent.getFoldersByName(name);
  if (iterator.hasNext()) {
    const folder = iterator.next();
    if (iterator.hasNext()) throw Error('DRIVE_ACCESS');
    return sgiiCheckFolder_(folder);
  }
  if (job.index !== 0 || job.pending) throw Error('AGENT_INTERRUPTED');
  return sgiiCheckFolder_(parent.createFolder(name));
}
function sgiiHash_(bytes) {
  return sgiiHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
}
function sgiiPersist_(folder, job, data, block) {
  const name = block ? job.pending + '.sgb' : job.final ? 'manifest.sgb' : String(job.index).padStart(6, '0') + '.sgb';
  const matches = folder.getFilesByName(name);
  let file;
  if (matches.hasNext()) {
    file = matches.next();
    if (matches.hasNext()) throw Error('DRIVE_READBACK');
  } else {
    if (!data) throw Error('AGENT_INTERRUPTED');
    const bytes = Utilities.base64Decode(data);
    if (sgiiHash_(bytes) !== job.pending) throw Error('DRIVE_READBACK');
    file = folder.createFile(Utilities.newBlob(bytes, 'application/octet-stream', name));
  }
  // Always read from Drive by ID, including after an interrupted acknowledgement.
  if (sgiiHash_(DriveApp.getFileById(file.getId()).getBlob().getBytes()) !== job.pending) throw Error('DRIVE_READBACK');
}

// Only ciphertext hashes leave the application. Prefer a read-only checksum
// listing from Google. Where the API is unavailable, read each nominated
// ciphertext once per invocation. Never trust the file name or size alone.
function sgiiChecksums_(folder) {
  if (!ScriptApp.getOAuthToken || !folder.getId) return null;
  const id = folder.getId();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const query = encodeURIComponent("'" + id + "' in parents and trashed=false");
  const url = 'https://www.googleapis.com/drive/v3/files?pageSize=1000&fields=nextPageToken,incompleteSearch,files(name,sha256Checksum)&q=' + query;
  const hashes = new Map(), tokens = new Set();
  let token = '';
  for (let page = 0; page < 8; page++) {
    const response = UrlFetchApp.fetch(url + (token ? '&pageToken=' + encodeURIComponent(token) : ''), {
      method:'get', headers:{Authorization:'Bearer ' + ScriptApp.getOAuthToken()},
      followRedirects:false, muteHttpExceptions:true, validateHttpsCertificates:true
    });
    if (response.getResponseCode() === 429) throw Error('DRIVE_LIMIT');
    if (response.getResponseCode() !== 200) return null;
    const data = JSON.parse(response.getContentText());
    if (data.incompleteSearch || !Array.isArray(data.files)) return null;
    for (const f of data.files) {
      if (!/^[a-f0-9]{64}\.sgb$/.test(f.name)) continue;
      hashes.set(f.name, hashes.has(f.name) ? 'duplicate' : f.sha256Checksum);
    }
    token = data.nextPageToken;
    if (!token) break;
    if (tokens.has(token)) throw Error('DRIVE_LIMIT');
    tokens.add(token);
  }
  return hashes;
}
function sgiiChild_(parent, name, create) {
  const found = parent.getFoldersByName(name);
  if (!found.hasNext()) {
    if (!create) throw Error('DRIVE_BLOCK_MISSING');
    return sgiiCheckFolder_(parent.createFolder(name));
  }
  const child = found.next();
  if (found.hasNext()) throw Error('DRIVE_ACCESS');
  return sgiiCheckFolder_(child);
}
function sgiiVerifyFile_(folder, name, hash) {
  const files = folder.getFilesByName(name);
  if (!files.hasNext()) throw Error('DRIVE_BLOCK_MISSING');
  const file = files.next();
  if (files.hasNext() || sgiiHash_(DriveApp.getFileById(file.getId()).getBlob().getBytes()) !== hash)
    throw Error('DRIVE_BLOCK_MISSING');
}
function sgiiIncrement_(parent, cfg) {
  const checked = new Set();
  let pool, hashes;
  return function(job, data) {
    if (!/^[a-f0-9]{64}$/.test(job.pending)) throw Error('DRIVE_READBACK');
    if (job.final) {
      const folder = sgiiChild_(parent, cfg.tenant + '-' + (job.reuseId || job.id), !!data && !job.onlyCheck);
      if (job.onlyCheck) sgiiVerifyFile_(folder, 'manifest.sgb', job.pending);
      else sgiiPersist_(folder, job, data, false);
      return;
    }
    if (!pool) pool = sgiiChild_(parent, cfg.tenant + '-blocks-v3', !!data && !(job.checks || []).length);
    for (const hash of job.checks || []) {
      if (checked.has(hash)) continue;
      if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('DRIVE_READBACK');
      if (hashes === undefined) hashes = sgiiChecksums_(pool);
      const name = hash + '.sgb';
      const known = hashes && hashes.get(name);
      if (!known) sgiiVerifyFile_(pool, name, hash);
      else if (known !== hash) throw Error('DRIVE_BLOCK_MISSING');
      checked.add(hash);
    }
    if (!job.onlyCheck) {
      sgiiPersist_(pool, job, data, true);
      checked.add(job.pending);
    }
  };
}

function sgiiDriveTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const deadline = Date.now() + 240000;
    const cfg = sgiiConfig_();
    const poll = sgiiRequest_(cfg, 'poll', {});
    if (!poll.folder) return;
    let job = poll.job;
    const request = (action, extra) => sgiiRequest_(cfg, action, Object.assign({revision:poll.revision},
      poll.incremental === 3 ? {v3:true} : {},
      action === 'ready' || !job ? {} : {id:job.id, index:job.index}, extra || {}));
    let failure = 'DRIVE_ACCESS';
    try {
      const parent = sgiiCheckFolder_(DriveApp.getFolderById(poll.folder));
      job = request('ready').job;
      if (!job) return;
      const folder = job.incremental ? null : sgiiSessionFolder_(parent, cfg, job);
      const incremental = sgiiIncrement_(parent, cfg);
      failure = 'DRIVE_WRITE';
      let data, steps = 0, previous = -1;
      while (job && (data || Date.now() < deadline)) {
        if (job.incremental && job.index <= previous) throw Error('DRIVE_LIMIT');
        previous = job.index;
        if (++steps > 120) return;
        if (!job.pending) {
          const result = request('step');
          job = result.job;
          data = result.data;
        }
        if (job.pending) {
          if (job.incremental) incremental(job, data);
          else sgiiPersist_(folder, job, data);
          // The receipt can carry the next encrypted part back. Fall back to
          // separate calls on v1 or near the Apps Script execution deadline.
          const receipt = {hash:job.pending};
          if (poll.protocol === 2 && !job.final && steps < 120 && Date.now() < deadline - 20000) receipt.advance = true;
          const next = request('ack', receipt);
          job = next.job;
          data = next.data;
        }
      }
    } catch (err) {
      // On transient transport failures resume from the last server checkpoint.
      // Never log URLs, response bodies, keys, file names or document content.
      if (String(err.message).startsWith('AGENT_HTTP_')) throw err;
      if (['DRIVE_READBACK','DRIVE_ACCESS','AGENT_INTERRUPTED','DRIVE_BLOCK_MISSING','DRIVE_LIMIT'].includes(err.message)) failure = err.message;
      try { request('failure', {error:failure}); } catch (_) { /* next poll detects a stale job */ }
      throw Error(failure);
    }
  } catch (err) {
    const code = String(err.message);
    throw Error(/^(AGENT_HTTP_\d{3}|DRIVE_ACCESS|DRIVE_READBACK|DRIVE_WRITE|DRIVE_BLOCK_MISSING|DRIVE_LIMIT|AGENT_INTERRUPTED|SETUP_REQUIRED)$/.test(code) ? code : 'AGENT_UNAVAILABLE');
  } finally {
    lock.releaseLock();
  }
}
