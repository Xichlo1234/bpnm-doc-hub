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
function sgiiPersist_(folder, job, data) {
  const name = job.final ? 'manifest.sgb' : String(job.index).padStart(6, '0') + '.sgb';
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
      action === 'ready' || !job ? {} : {id:job.id, index:job.index}, extra || {}));
    let failure = 'DRIVE_ACCESS';
    try {
      const parent = sgiiCheckFolder_(DriveApp.getFolderById(poll.folder));
      job = request('ready').job;
      if (!job) return;
      const folder = sgiiSessionFolder_(parent, cfg, job);
      failure = 'DRIVE_WRITE';
      let data;
      while (job && (data || Date.now() < deadline)) {
        if (!job.pending) {
          const result = request('step');
          job = result.job;
          data = result.data;
        }
        if (job.pending) {
          sgiiPersist_(folder, job, data);
          // The receipt can carry the next encrypted part back. Fall back to
          // separate calls on v1 or near the Apps Script execution deadline.
          const receipt = {hash:job.pending};
          if (poll.protocol === 2 && !job.final && Date.now() < deadline - 20000) receipt.advance = true;
          const next = request('ack', receipt);
          job = next.job;
          data = next.data;
        }
      }
    } catch (err) {
      // On transient transport failures resume from the last server checkpoint.
      // Never log URLs, response bodies, keys, file names or document content.
      if (String(err.message).startsWith('AGENT_HTTP_')) throw err;
      if (['DRIVE_READBACK','DRIVE_ACCESS','AGENT_INTERRUPTED'].includes(err.message)) failure = err.message;
      try { request('failure', {error:failure}); } catch (_) { /* next poll detects a stale job */ }
      throw Error(failure);
    }
  } catch (err) {
    const code = String(err.message);
    throw Error(/^(AGENT_HTTP_\d{3}|DRIVE_ACCESS|DRIVE_READBACK|DRIVE_WRITE|AGENT_INTERRUPTED|SETUP_REQUIRED)$/.test(code) ? code : 'AGENT_UNAVAILABLE');
  } finally {
    lock.releaseLock();
  }
}
