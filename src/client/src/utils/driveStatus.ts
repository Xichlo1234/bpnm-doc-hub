import type { Translations } from '../i18n/index.ts';

export function driveStatus(t:Translations, code?:string) {
  switch(code){
    case 'VERIFY_FAILED': return {label:t.driveAutoIssue,hint:t.driveAutoAdvice};
    case 'VERIFY_DELAYED': return {label:t.driveAutoDelayed,hint:t.driveAutoAdvice};
    case 'NOT_CONFIGURED': return {label:t.driveUnconfigured, hint:t.driveSetup};
    case 'NO_FOLDER': return {label:t.driveMissingFolder, hint:t.driveFolderHelp};
    case 'WAITING_FOR_SIGNAL': return {label:t.driveWaiting, hint:t.driveFirstHelp};
    case 'SIGNAL_DELAYED': return {label:t.driveLate, hint:t.driveLateHelp};
    case 'NO_SIGNAL': return {label:t.driveLost, hint:t.driveStale};
    case 'DRIVE_ACCESS': return {label:t.driveAccessDenied, hint:t.driveAccessHelp};
    case 'DRIVE_BLOCK_MISSING': return {label:t.driveBlockMissing, hint:t.driveBlockHelp};
    case 'AGENT_UPDATE': return {label:t.driveUpdate, hint:t.driveUpdateHint};
    case 'DRIVE_WRITE': case 'DRIVE_READBACK': return {label:t.driveWriteIssue, hint:t.driveCheck};
    case 'DRIVE_UNAVAILABLE': return {label:t.driveUnknown, hint:t.driveRetryHint};
    case 'NO_PROGRESS': return {label:t.driveAlert, hint:t.driveStalled};
    case undefined: return {label:t.driveConnected, hint:''};
    default: return {label:t.driveFailure, hint:t.driveCheck};
  }
}
