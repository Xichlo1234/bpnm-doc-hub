// workerd interprets every named export of the entry module as a Worker entrypoint.
import release from '../../dist/drive-release.json';
import { installRelease } from './utils/driveRelease';
installRelease(release);
export { default } from './index';
