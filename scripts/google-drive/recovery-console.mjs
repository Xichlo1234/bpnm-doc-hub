// Installed as Khoi-phuc-SGII.mjs next to the existing Windows .cmd files.
import {readFileSync,realpathSync,lstatSync,mkdtempSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline/promises';

const home=dirname(fileURLToPath(import.meta.url));
const verifier=join(process.env.LOCALAPPDATA,'DocHub-Verify-document-manage');
const config=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const requireValid=(ok,code)=>{if(!ok)throw Error(code);};
const format=t=>new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',dateStyle:'short',timeStyle:'medium'}).format(new Date(t));
async function run(){
  const [option,flag,...extra]=process.argv.slice(2);
  const mode=option==='DuPhong'?'D':option;
  requireValid(['D','Drive'].includes(mode)&&[undefined,'--verify-only'].includes(flag)&&!extra.length,'USAGE');
  const install=config(join(process.env.LOCALAPPDATA,'DocHub-SGII-LocalRecovery','installation.json'));
  requireValid(install.folder===home && realpathSync(home)===home && realpathSync(verifier)===verifier,'INSTALLATION');
  const pins=Object.entries(install.dependencies);
  requireValid(pins.length>=9,'INSTALLATION');
  for(const [name,expected] of pins){
    const file=join(verifier,name);
    requireValid(!name.includes('..') && lstatSync(file).isFile() && realpathSync(file)===file &&
      createHash('sha256').update(readFileSync(file)).digest('hex')===expected,'TOOL_CHANGED');
  }
  const cfg=config(join(verifier,'verifier.json'));
  requireValid(cfg.tenant==='document-manage' && cfg.mirror===true,'INSTALLATION');
  const {newestRecovery,materializeSelected}=await import(pathToFileURL(join(verifier,'scripts/google-drive/latest-recovery.mjs')).href);
  console.log('\nSGII  |  '+(mode==='D'?'Ổ D':'Google Drive')+'  |  Tìm bản dữ liệu mới nhất…');
  const selected=newestRecovery(cfg,mode);
  const {report:r,rejected}=selected;
  if(rejected)console.log('CẢNH BÁO  •  Có '+rejected+' mốc thiếu hoặc không hợp lệ. Hãy đối chiếu thời điểm trước khi tiếp tục.');
  console.log('Bản mới nhất đọc được trên nguồn này  •  '+format(r.dataAt)+' (giờ Việt Nam)');
  console.log('Mã mốc  '+r.id);
  console.log('Đã xác minh chữ ký và nội dung  •  '+r.records+' hồ sơ kể cả Thùng rác  •  '+r.files+' tệp');
  console.log('So với giờ dữ liệu trên SGII. Nếu mốc cũ hơn dự kiến, hãy chờ đồng bộ rồi mở lại.');
  if(flag==='--verify-only'){console.log('Đã kiểm tra. Không tạo bản giải mã.');return;}
  console.log('\nBản dựng chứa dữ liệu đã giải mã. Giữ riêng trên máy này. Website và bản gốc được giữ nguyên.');
  const ui=createInterface({input:process.stdin,output:process.stdout});
  let answer;
  try{answer=await ui.question('Gõ 1 rồi nhấn Enter để dựng bản riêng trên ổ D. Nhấn Enter để chỉ kiểm tra. ');}
  finally{ui.close();}
  if(answer.trim()!=='1'){console.log('Đã kiểm tra. Không tạo bản giải mã.');return;}
  const out=mkdtempSync(join(home,'Ban-dung-'+mode+'-'));
  console.log('Thư mục riêng cho lần này  '+out);
  const restored=materializeSelected(selected,out);
  console.log('Đã dựng và đọc lại thành công  •  '+format(restored.dataAt)+'  •  '+restored.warnings+' cảnh báo');
  console.log(join(out,restored.targetId));
  console.log('Giữ kín app.db và uploads. Chỉ dọn thư mục mới tạo khi không còn cần bản giải mã.');
}
run().catch(e=>{
  const code=/^[A-Z0-9_]{2,40}$/.test(e.code||e.message)?e.code||e.message:'CHECK_FAILED';
  console.error('Đã dừng an toàn ('+code+'). Kiểm tra ổ đĩa, đồng bộ Drive, bộ khóa và các khối dữ liệu của SGII.');
  console.error('Chỉ sử dụng bản dựng có thông báo thành công. Không có thay đổi trên website.');
  process.exitCode=1;
});
