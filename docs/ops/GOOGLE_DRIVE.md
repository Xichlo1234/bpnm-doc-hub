# Hẹn giờ sao lưu từ ứng dụng lên Google Drive

Dành cho quản trị viên **SGII Doc Hub và BPNM Doc Hub**. Sau lần kết nối đầu tiên, vào **Quản trị → Tham số cảnh báo & hệ thống → Sao lưu tự động lên Google Drive** ở `/settings/alert_settings` để thay link và lịch. Máy của bạn có thể tắt.

Google Apps Script của bạn gọi ứng dụng mỗi 5 phút và tải các phần đã mã hóa lên Drive bằng tài khoản đã cấp quyền. Lịch do ứng dụng quyết định theo giờ Việt Nam. Không cần máy chủ riêng, Cloudflare Cron, Workflows, R2 dự phòng, token xuất D1, khóa S3 hay một ứng dụng Google công khai. Ứng dụng đang chạy trên Cloudflare vẫn phải truy cập được dữ liệu và tệp gốc qua các binding hiện có. Khi ứng dụng hoặc nguồn không hoạt động, Google không thể lấy dữ liệu mới.

**Phạm vi kiểm chứng** · Kiểm thử tự động dùng Google Drive mô phỏng. Xác nhận riêng từng đơn vị bằng biên nhận và diễn tập phục hồi ngoại tuyến. Lịch dữ liệu mặc định tắt. Khi thư mục và trigger đã hoạt động, ứng dụng mặc định lưu mã nguồn một lần cho phiên bản đang chạy, kể cả khi tắt lịch dữ liệu. Không tạo đường dẫn công khai đến dữ liệu.

## Nâng cấp kết nối có sẵn lên sao lưu gia tăng

1. Giữ bản gốc, hai khóa phục hồi và phiên bản công cụ đi cùng từng kỳ. Sao chép mã Code.gs hiện hành để có thể quay lại. Cập nhật ứng dụng trước, rồi thay riêng Code.gs trong dự án của đơn vị bằng [mã cùng bản phát hành](../../scripts/google-drive/Code.gs). Lưu, không tạo lại trigger, không đổi Script Properties, không Deploy Web App. Không cần migration, binding mới hay khóa Cloudflare mới. Mỗi đơn vị tự quản lý kết nối của mình.
2. Kiểm tra mục **Sao lưu gia tăng** sau lần chạy tiếp theo của `sgiiDriveTick`. Công việc cũ đang chạy giữ định dạng cũ cho đến khi hoàn thành. Agent cũ vẫn nhận định dạng cũ trước khi chuyển đổi. Sau khi đã có kết nối v3, lỗi `AGENT_UPDATE` yêu cầu cập nhật lại đúng Code.gs. Đừng hạ riêng phiên bản ứng dụng khi đang có việc v3.
3. Lượt dữ liệu đầu tiên tạo mốc đầy đủ mới, không sửa các bản trước. Một mốc v3 gồm **cả thư mục `<tenant>-<UUID>` chứa `manifest.sgb` và thư mục dùng chung `<tenant>-blocks-v3` cạnh nó**. Mỗi mốc chỉ thẳng đến những khối nó cần. Không phải ghép lịch sử các lần sao lưu. Giữ cả hai khi chép sang ổ khác. Không xóa hoặc đổi tên kho khối, kể cả khi một bản cũ đã hết hạn. Nhiều mốc có thể dùng cùng một khối.
4. Kỳ tiếp theo so sánh các phần SQL theo SHA-256 và tệp theo khóa, phiên bản R2, ETag, kích thước và thời điểm gốc. Tệp thay đổi được đọc và kiểm tra lại. Tệp đã xóa khỏi kho không xuất hiện trong mốc mới. Hồ sơ trong thùng rác và tệp còn lưu trong kho vẫn được bảo toàn. Bản ghi SQL thay đổi có thể làm nhiều phần SQL phải gửi lại. Trạng thái thao tác và chỉ mục sao lưu được loại khỏi SQL để tránh tự kích hoạt thay đổi.
5. Apps Script đối chiếu SHA-256 của các khối có sẵn bằng [metadata Drive](https://developers.google.com/workspace/drive/api/reference/rest/v3/files) trên API Google, chỉ gửi mã truy cập tạm thời đến Google. Nếu không có checksum hoặc API không sẵn sàng, script đọc và băm khối được yêu cầu. Khối mới luôn được đọc lại. Khi không có thay đổi, kiểm tra thêm manifest cũ, giữ nguyên ID và giờ sao lưu, chỉ cập nhật thời điểm kiểm tra. Không có thư mục dữ liệu mới trong trường hợp này.
6. **Tạo lại bản đầy đủ** buộc đọc nguồn và ghi tập khối độc lập mới. Chỉ thực hiện khi đã kiểm tra nguồn còn nguyên vẹn và Drive đủ chỗ. Không sửa hay thay thế bản bị hỏng. Giữ thêm bản sao ngoại tuyến riêng của cả hai thư mục cùng khóa lưu ký tách biệt. Tác vụ Windows tự động chỉ nhận mã nguồn.

## 1. Người quản trị ứng dụng chuẩn bị một lần

1. Xác minh cấu hình đang phục vụ. SGII dùng `document-manage.tungcv.vn`, Worker `quan-ly-cong-van`, `ANDROID_TENANT=document-manage`, `DB=document-manager-db`, `BUCKET=document-manager-files`. BPNM dùng `bpnm.tungcv.vn`, Worker `bpnm-doc-hub`, `ANDROID_TENANT=bpnm`. Mỗi bên dùng một project Apps Script, bộ khóa, thư mục và kế hoạch riêng. Không trộn cấu hình.
2. Dùng Node 24 trên máy quản trị tin cậy để tạo khóa **một lần**. Không cần máy này chạy liên tục. Chọn thư mục có sẵn đã mã hóa, chỉ người phụ trách được đọc, nằm ngoài Git và ngoài thư mục đồng bộ. Ví dụ dưới đây giả định ổ bảo mật đã gắn tại `E:\KhoaSGII`. Thay đường dẫn cho đúng trước khi dùng. Chạy từ thư mục gốc của mã đã duyệt.

```powershell
node scripts/google-drive/keys.mjs --tenant document-manage --out "E:\KhoaSGII"
```

Lệnh tạo thư mục mới `document-manage-drive-keys` và ba tệp hex 64 ký tự. Nếu đã có thư mục, lệnh dừng để giữ khóa cũ. Không dán nội dung vào chat, log, bảng tính, Git, mã Apps Script hay trường nhập link. Lưu ký **hai khóa phục hồi** cùng ID khóa tại nơi độc lập, có thủ tục lấy lại khi mất máy hoặc tài khoản. Mỗi lần đổi khóa phải giữ cặp cũ theo ID, hoàn tất job hiện tại trước khi đổi và kiểm tra lại.

| Tệp nguồn | Tên bí mật trong môi trường máy chủ ứng dụng | Cấp cho Google Apps Script |
|---|---|---|
| `document-manage.agent.hex` | `DRIVE_AGENT_SECRET` | Có, chỉ qua Script Properties |
| `document-manage.cipher.hex` | `DRIVE_ARCHIVE_KEY` | Không, lưu ký để giải mã |
| `document-manage.signature.hex` | `DRIVE_MANIFEST_KEY` | Không, lưu ký để kiểm tra manifest |

3. Người có quyền phát hành đưa đúng phiên bản ứng dụng đã duyệt lên đích được phép, cấu hình ba giá trị dưới dạng **Secret** của backend đúng tenant. Ứng dụng hiện được lưu trữ trên Cloudflare nên vị trí cấu hình là **Workers & Pages → Worker tương ứng → Settings → Variables and Secrets**. Không đưa khóa vào biến công khai, frontend hoặc `wrangler.jsonc`. Việc xác nhận cấu hình có thể tạo phiên bản triển khai, phải theo quy trình phát hành. Không cấp thêm token dữ liệu và không chạy migration. Hướng dẫn [Cloudflare Workers Secrets](https://developers.cloudflare.com/workers/configuration/secrets/).
4. Đối với staging, người phụ trách dùng project và khóa thử riêng, thay đúng URL cố định ở `sgiiConfig_` của **bản sao thử** bằng tên miền HTTPS staging đã xác minh. Không trỏ bản thử vào hai tên miền đang hoạt động. Kiểm tra rằng ứng dụng đọc dữ liệu giả và không có đường ghi ra ngoài. Phiên bản bàn giao đã khóa tên miền theo tenant. Không cho phép nhập một URL máy chủ tùy ý ở giao diện.

## 2. Chủ tài khoản Google kết nối một lần

1. Đăng nhập [Google Drive](https://drive.google.com/) bằng tài khoản được đơn vị duyệt. Tạo thư mục riêng trong **Drive của tôi**, ví dụ `Sao lưu SGII`. Trong mục Chia sẻ, chọn **Bị hạn chế** và rà soát từng người có quyền, kể cả quyền thừa kế. Dùng thư mục trống riêng do tài khoản này sở hữu. Không chọn công khai hoặc bất kỳ ai có liên kết. Sao chép liên kết thư mục.
2. Vào ứng dụng với quyền admin. Mở **Quản trị → Tham số cảnh báo & hệ thống**. Tìm khối **Sao lưu tự động lên Google Drive**, dán link dạng `https://drive.google.com/drive/folders/…` vào **Thư mục nhận bản sao**. Để lịch tắt và bấm **Lưu lịch**. Không dùng ô liên kết Drive ở chi tiết hồ sơ. Ô cũ chỉ lưu địa chỉ mở tệp.
3. Mở [Google Apps Script](https://script.google.com/) bằng cùng tài khoản. Chọn **Dự án mới** và đặt tên `Sao lưu SGII`. Thay nội dung file `Code.gs` bằng toàn bộ nội dung tệp `scripts/google-drive/Code.gs` trong bản phát hành rồi lưu. Không triển khai Web App, không công khai dự án. Người có quyền sửa dự án có thể đọc thuộc tính script, nên chỉ chủ tài khoản phụ trách được sửa.
4. Mở **Cài đặt dự án** (biểu tượng bánh răng) → **Thuộc tính tập lệnh / Script Properties → Thêm thuộc tính**. Đặt hai thuộc tính và lưu. [Hướng dẫn của Google](https://developers.google.com/apps-script/guides/properties).

   | Tên | Giá trị |
   |---|---|
   | `TENANT` | `document-manage` |
   | `DRIVE_AGENT_SECRET` | 64 ký tự từ tệp `document-manage.agent.hex`, trùng bí mật cùng tên phía ứng dụng |

5. Trở về trình chỉnh sửa. Chọn hàm `installDriveSchedule` rồi bấm **Chạy / Run**. Xem kỹ quyền Drive, quyền chạy theo thời gian và gọi HTTPS. Chỉ đồng ý nếu chính sách của đơn vị cho phép. Google cấp quyền qua tài khoản cài trigger. Thư mục riêng không giới hạn toàn bộ quyền OAuth của DriveApp nên ưu tiên tài khoản chuyên dụng, bảo vệ xác minh hai bước. Nếu Workspace chặn, liên hệ quản trị viên, không bỏ qua kiểm soát.
6. Mở **Trình kích hoạt / Triggers**. Kiểm tra chỉ có một trigger `sgiiDriveTick` mỗi 5 phút cho project này. Chạy thủ công `sgiiDriveTick` một lần để kiểm tra kết nối. Quay về ứng dụng và bấm nút làm mới. Mốc Google Apps Script phải cập nhật. Có tín hiệu mới chỉ chứng minh script nhìn thấy thư mục. Quyền ghi được xác nhận bằng bản thử.

## 3. Chọn lịch ngay trong ứng dụng

1. Với dữ liệu được phép thử, bấm **Sao lưu dữ liệu ngay**. Chờ lượt kiểm tra kế tiếp, hoặc chạy `sgiiDriveTick` để nhận ngay. Yêu cầu chỉ xếp hàng, không buộc trình duyệt mở. Không bấm lặp.
2. Đối chiếu **Lần sao lưu dữ liệu gần nhất** và mã bản với thư mục `<tenant>-<UUID>`. Bản cũ có các phần `000000.sgb`, `000001.sgb`… và `manifest.sgb` ghi cuối. Với v3 cần cả kho khối như hướng dẫn ở trên. Giữ nguyên tên và nội dung. Không coi thư mục thiếu manifest là bản hoàn chỉnh.
3. Sau khi thử phục hồi đạt và lịch được cho phép, chọn một tần suất, đánh dấu **Bật lịch sao lưu dữ liệu** và bấm **Lưu lịch**. Tùy chỉnh ngay tại đây về sau. Không phải tạo lại trigger.

| Tần suất | Ví dụ thiết lập | Khi đến hạn |
|---|---|---|
| Hằng giờ | Phút 15 | Mỗi giờ vào phút 15 |
| Hằng ngày | 02:00 | Mỗi sáng lúc 2 giờ Việt Nam |
| Hằng tuần | Thứ Hai, 02:00 | 2 giờ sáng thứ Hai hằng tuần |

Google kiểm tra theo chu kỳ 5 phút, có thể trễ do [lịch của Apps Script](https://developers.google.com/apps-script/guides/triggers/installable) hoặc hạn mức. Nếu bỏ lỡ nhiều kỳ, hệ thống ưu tiên kỳ đến hạn gần nhất. Lịch hằng giờ có thể kiểm kê 24 lần mỗi ngày. Một yêu cầu thủ công có thể hoàn thành thay kỳ đã đến hạn.

4. Sau kỳ đầu, kiểm tra **Executions / Lượt thực thi**, tín hiệu của script, thư mục Drive và ID trong ứng dụng. Biên nhận chỉ xác nhận bản mã đã được đọc lại từ Drive. Khối “Có thể khôi phục đến” dựa trên bằng chứng phục hồi độc lập. Sao chép thành công không tự nâng trạng thái này hoặc cấp quyền chuyển hệ thống.
5. Để tắt cả hai, bỏ dấu **Bật lịch sao lưu dữ liệu** và **Tự động lưu mã nguồn khi có phiên bản mới** rồi **Lưu lịch**. Khi ứng dụng cảnh báo, xem lại vì thay đổi có thể hủy công việc đang chờ hoặc đang chạy. Chạy `removeDriveSchedule` nếu muốn gỡ cả trigger Google. Nếu dừng hẳn, thu hồi quyền theo chính sách, giữ khóa lưu ký và mọi bản cũ. Công cụ không tự xóa bản cũ. Rà soát dung lượng và duy trì ít nhất 30 bản đã thử phục hồi theo chính sách của đơn vị.

## 4. Xác minh và phục hồi ngoại tuyến

Khi có sự cố, dừng thao tác làm thay đổi nguồn theo quy trình của đơn vị, cô lập bản hỏng và chọn mốc tốt trước thời điểm mất dữ liệu. Dùng mã nguồn tương ứng để kiểm tra phiên bản schema. Với v3, đặt thư mục `<tenant>-blocks-v3` cạnh thư mục mốc, không đặt bên trong. Biến `$BanDaTai` trỏ tới thư mục mốc. Phục hồi không cần kết nối Cloudflare hoặc bảng chỉ mục của hệ thống đã mất.

Tải nguyên một thư mục bản sao về môi trường phục hồi được phép, giải nén nếu cần. Chọn đúng thư mục chứa trực tiếp `manifest.sgb`, không kèm tệp khác. Chuẩn bị thư mục riêng chỉ có hai khóa lưu ký `document-manage.cipher.hex` và `document-manage.signature.hex` của kỳ tương ứng. Mọi đường dẫn phải ở ngoài repo, khác nhau, không lồng nhau, không symlink. Chỉ dùng bản thật ở đích chuyên dụng được duyệt.

Ví dụ PowerShell với ba biến chứa đường dẫn tuyệt đối. Thư mục đích đã có sẵn, mỗi lần phục hồi tạo một thư mục UUID mới.

```powershell
npm run drive:restore -- --tenant document-manage --from "$BanDaTai" --keys "$KhoaLuuKy" --verify-only
npm run drive:restore -- --tenant document-manage --from "$BanDaTai" --keys "$KhoaLuuKy" --out "$DichThu"
```

Lệnh đầu xác thực HMAC, giải mã AES-256-GCM, kiểm tra tenant, ID, thứ tự phần, hash, schema, integrity, khóa ngoại, tham chiếu và nội dung. Lệnh sau kiểm tra lại, dựng `app.db`, `uploads` và `metadata.json`, chạy preflight rồi mới ghi `verified.json`. Không có marker thì cô lập đích, không sửa bản gốc. Đích được dựng không mang trạng thái lịch Apps Script để tránh chạy ngoài ý muốn.

Lần dựng v3 thành công tạo thêm `drive-proof.json` có chữ ký, ràng buộc đơn vị, mốc, SHA-256 manifest, số hồ sơ, tệp, dấu kiểm dữ liệu và thời điểm thử. Chỉ `--verify-only` không tạo biên bản. Trong **Quản trị → Google Drive → Kiểm chứng phục hồi và tạo bản đầy đủ**, nhập riêng `drive-proof.json` của mốc gần nhất. Không tải lên khóa, tệp dữ liệu hoặc `verified.json`. Đối chiếu SHA-256 với biên nhận lưu độc lập, xem cảnh báo và lưu hồ sơ từng lần thử. Người giữ khóa ký có thể lập biên bản nên cần phân quyền và kiểm tra độc lập.

Chỉ sau khi đối chiếu độc lập, đăng nhập đúng vai trò, mở hồ sơ, tải tệp cũ và mới, thử từ chối quyền, ghi thử và khởi động lại mới ghi nhận vòng 4. Dùng quy trình sáu vòng trong `docs/ops/BACKUP_RESTORE.md`. Biên bản ngoại tuyến không tự phê duyệt chuyển môi trường. Mốc lưu chỉ bao phủ dữ liệu có tại kỳ đó. Không tự khôi phục thay thế hệ thống thật.

### 4.1. Kiểm chứng tự động sau từng lượt sao lưu dữ liệu

Chỉ cài trên máy Windows do đơn vị kiểm soát. Người dùng Windows chạy tác vụ cần quyền đọc hai khóa phục hồi và thư mục Google Drive đã đồng bộ. Khóa nằm tại chỗ. Ứng dụng nhận biên bản có chữ ký và mã lỗi giới hạn. Không nhập khóa vào giao diện. Dùng tài khoản và đường dẫn riêng cho từng đơn vị. Nếu chưa ghép nối, quy trình thủ công ở trên vẫn hoạt động.

1. Sau khi ứng dụng mới hoạt động, xác nhận có một mốc dữ liệu v3 đã hoàn tất, kiểm tra Drive trên máy có cùng mốc và kho khối. Không cần thay Code.gs, lịch Google hoặc thêm secret vào Cloudflare. Không dùng lại máy SGII cho đơn vị khác.
2. Từ bản mã nguồn đã kiểm tra, dùng Windows PowerShell 5.1, Node.js 24.14 trở lên có hỗ trợ SQLite. Chuẩn bị đường dẫn tuyệt đối. Chọn thư mục mới ở gốc đĩa NTFS cục bộ, ngoài mọi thư mục đồng bộ. Ví dụ với SGII, đặt `$ThuMucKhoa` là thư mục chứa hai tệp hex ở mục 4.

```powershell
.\scripts\google-drive\Install-Verification.ps1 -Tenant document-manage -Drive 'G:\My Drive\BACKUP SGII DOC HUB' -Keys $ThuMucKhoa -Work 'D:\KiemChungDocHub-SGII'
Get-ScheduledTaskInfo -TaskName 'DocHub-Verify-document-manage'
```

3. Trình cài đối chiếu SHA-256 của mốc hiện có trước khi ghép nối. Mã kiểm chứng được chép riêng vào `%LOCALAPPDATA%\DocHub-Verify-document-manage`, không phụ thuộc nhánh Git đang mở. Tác vụ chạy với quyền người dùng đăng nhập, khi đăng nhập và mỗi 5 phút, bỏ qua lần kích hoạt trùng. Máy tắt vẫn sao lưu trên Google, các lượt chờ được kiểm chứng bù khi máy đăng nhập, có mạng và Drive sẵn sàng. Khi nhàn rỗi mỗi lần chỉ thực hiện một yêu cầu có chữ ký, không ghi D1 và không đọc nội dung Drive. Không gửi dữ liệu hồ sơ, mật khẩu hay khóa.
4. Mỗi lần Google xác nhận thành công một lượt dữ liệu v3 sau khi ghép nối, ứng dụng tạo một mục chờ riêng trong bảng `meta`, kể cả khi nội dung không đổi. Không kiểm chứng các lượt chép mã nguồn, bản dở hoặc lượt chỉ kiểm tra kết nối. Chỉ mục và biên bản được loại khỏi dữ liệu xuất để tránh tự sinh thay đổi. Tác vụ xử lý theo thứ tự, tối đa ba lượt mỗi lần, không tải lên bản sao mới. Mỗi lượt cần đọc lại các khối được tham chiếu, giải mã và dựng SQLite cùng tệp thật. Nên dự trù trên hai lần kích thước bản sao và 128 MiB cho vùng tạm.
5. Tác vụ dùng thư mục tạm riêng, đối chiếu dữ liệu đã dựng, kiểm tra toàn vẹn, khóa ngoại, tham chiếu, SHA-256 và cấu trúc. Chỉ gửi biên bản sau khi dọn bản thử. Bản tự động giữ `receipts\<mã lượt>\drive-proof.json` trong thư mục đã chọn. Không tự xóa bản thử thủ công, tệp Drive hoặc biên bản cũ. Khi bị tắt đột ngột, lần sau chỉ dọn vùng tạm mang chữ ký đúng của tác vụ đã dừng. Không đồng bộ vùng tạm, không đặt dữ liệu khác vào đó.
6. Mở **Quản trị → Google Drive → Tự động kiểm chứng phục hồi** để xem lượt chờ, thời điểm và cảnh báo. Sau khi sao lưu không đổi, giờ ghi mốc ban đầu vẫn giữ nguyên. Giờ kiểm tra và giờ biên bản thay đổi riêng. Kết quả chỉ xác nhận khả năng dựng dữ liệu tại mốc tương ứng. Cần kiểm tra đăng nhập, phân quyền, ghi và khởi động lại trong môi trường cách ly trước khi chuyển hệ thống thật.

Khi không dựng được, tác vụ báo mã lỗi và thử lại sau tối thiểu 5, 15 rồi 60 phút. Sau bốn lần lỗi, ứng dụng ghi nhận thất bại và tiếp tục lượt khác. Khi không liên lạc được với máy chủ, yêu cầu vẫn chờ, biên bản đã ký được gửi lại ở lần kiểm tra kế tiếp. Cảnh báo xuất hiện nếu chờ quá 24 giờ. Kiểm tra Drive, đường dẫn, quyền và dung lượng. Với `LOCAL_CLEANUP`, kiểm tra vùng tạm còn lại trên máy trước khi tiếp tục. Không xóa dữ liệu gốc. Có thể nhập biên bản thủ công cho mốc hiện hành sau khi khắc phục.

Khi cần tạm ngưng, dùng `Disable-ScheduledTask -TaskName 'DocHub-Verify-document-manage'` rồi kiểm tra lần đang chạy. Khi muốn khôi phục tác vụ đã ghép nối, dùng `Enable-ScheduledTask` và `Start-ScheduledTask` với cùng tên. Đổi thư mục Drive trong ứng dụng sẽ tách ghép nối cũ. Sau khi kiểm tra đúng đơn vị, mốc và đường dẫn mới trong `verifier.json`, chạy lại `node "$env:LOCALAPPDATA\DocHub-Verify-document-manage\scripts\google-drive\auto-verify.mjs" --activate`. Khi thay đổi schema cần cập nhật bản công cụ cục bộ theo phiên bản đã duyệt. Không tự tải hoặc chạy mã mới từ thư mục đồng bộ.

### 4.2. Lịch sử sao lưu và kiểm chứng phục hồi

Trong **Quản trị → Tham Số Cảnh Báo & Hệ Thống → Sao lưu tự động lên Google Drive**, mở **Lịch sử sao lưu và kiểm chứng phục hồi**. Chọn một dòng để xem chi tiết. Các mốc giờ dùng UTC+7. Mỗi trang hiển thị tối đa 8 lượt, mới nhất trước. Chọn **Cũ hơn**, **Mới hơn** hoặc nút đọc lại để về trang đầu.

| Mục | Cách đọc |
|---|---|
| Dữ liệu | Xem giờ kết thúc, số hồ sơ, số tệp, kích thước và kết quả. Mở dòng để xem giờ bắt đầu, số tệp gửi mới và dùng lại, số phần CSDL đã gửi, mã lượt, mã mốc và SHA-256 của manifest khi có. Một lượt không đổi có mã lượt riêng và có thể dùng lại mã mốc cũ. |
| Kiểm chứng phục hồi | Đối chiếu mã lượt và mã mốc với dữ liệu. Xem giờ kiểm chứng, số cảnh báo hoặc lỗi và thời gian thử lại. Mỗi lượt tự động có trạng thái riêng, kể cả khi nhiều lượt cùng kiểm tra một mốc. Các lần nhập biên bản thủ công hợp lệ được ghi riêng. |
| Mã nguồn | Đối chiếu phiên bản Git, dung lượng, mã bản sao và SHA-256 của tệp ZIP với bản lưu trên máy. Đây là lịch sử gửi lên Drive, không xác nhận trạng thái bản sao trên ổ D. |

Lịch sử thuộc từng đơn vị và được giữ khi đổi thư mục. Nếu đổi thư mục trước khi kiểm chứng xong, lượt đang chờ của kết nối cũ hiện **Kiểm chứng gián đoạn**. Không lấy kết quả của mốc khác thay cho lượt chưa kiểm chứng. Kết quả phản ánh thời điểm ghi nhận. Trước khi khôi phục thật, kiểm tra lại các tệp và thực hiện quy trình phê duyệt riêng.

Khi nâng cấp, ứng dụng đọc những mốc còn trong trạng thái cũ, các bản mã nguồn còn lưu và hàng đợi hoặc biên bản tự động còn tham chiếu được. Các lượt đã bị ghi đè trước bản nâng cấp có thể thiếu thông tin hoặc không xuất hiện. Mở lịch sử không quét Drive để suy đoán dữ liệu đã mất.

Chỉ quản trị viên được đọc `GET /api/admin/drive-backup/history?kind=data` (hoặc `verify`, `source`). Truyền lại `before` do API trả về để xem trang cũ. Ứng dụng đọc theo khóa trong bảng `meta`, không ghi khi xem, không tải lịch sử theo từng tín hiệu Google. Khi ghi nhận kết quả, các mục `drive_backup_ref:<đơn vị>:history:*` đi cùng giao dịch kiểm tra phiên bản của tác vụ. Các mục này và biên bản tự động được loại khỏi bản xuất dữ liệu. Lịch sử sẽ tăng theo số lượt, không có thao tác tự xóa. Biên bản ký trên máy vẫn là bằng chứng độc lập nếu mất cơ sở dữ liệu nguồn.

Không cần migration, khóa mới, thay đổi Code.gs, tác vụ Windows hay lịch. Giao diện không trả về khóa, dữ liệu tệp, địa chỉ thư mục hoặc chữ ký của biên bản trong API lịch sử.

### 4.3. Mở công cụ phục hồi trên máy Windows của SGII

Trong **Quản trị → Tham Số Cảnh Báo & Hệ Thống → Sao lưu tự động lên Google Drive**, ngay dưới trạng thái kết nối, chọn **Phục hồi từ ổ D** hoặc **Phục hồi từ Google Drive** rồi chọn **Mở trên Windows**. Nếu trình duyệt hỏi, cho phép mở công cụ SGII trên máy đã cài. Với Google Drive, dùng đúng tài khoản Drive cho máy tính và chờ đồng bộ các khối của bản sao.

**Chọn mốc mới nhất.** Sau khi nâng cấp theo mục 4.4, hai nút và các tệp `1-Tu-o-D.cmd`, `2-Tu-Google-Drive.cmd` tự chọn mốc dữ liệu SGII v3 mới nhất đọc được tại từng nguồn. Màn hình quản trị hiển thị thời điểm bắt đầu mốc dữ liệu của thư mục đã lưu. Windows hiện thời điểm và mã của mốc thực sự đã chọn. Đối chiếu hai thời điểm trước khi xác nhận, nhất là khi máy vừa bật lại.

Nhấn Enter để chỉ kiểm tra. Khi cần dựng bản riêng, gõ `1` và nhấn Enter. Công cụ kiểm tra lại đúng mã mốc và SHA-256 đã hiển thị, kể cả khi bản mới xuất hiện trong lúc chờ. Mở thư mục mới công cụ báo sau khi đọc lại thành công. Bản này chứa dữ liệu nhạy cảm đã giải mã. Bảo vệ thư mục và chỉ dọn bản dựng vừa tạo sau khi hoàn tất kiểm tra.

Trang quản trị chỉ phát yêu cầu mở công cụ. Trình duyệt không biết Windows đã hoàn tất hay chưa. Xem kết quả trong cửa sổ Windows và `verified.json`. Hai nút không thay đổi D1, R2, lịch, khóa, mã nguồn hay Thùng rác. Phục hồi lên hệ thống thật cần đối soát riêng theo `BACKUP_RESTORE.md`.

**Cài đặt một lần cho tài khoản Windows của người vận hành**

Máy cần Node.js 24.14 trở lên tại Program Files, bộ kiểm chứng SGII ở mục 4.1 và thư mục riêng trên ổ D có sẵn hai tệp lệnh, `Khoi-phuc-SGII.mjs` cùng `Bien-ban\SHA256.txt` tin cậy. Đối chiếu bộ công cụ tại máy trước khi cài. Không chép khóa vào mã nguồn. Chạy từ thư mục gốc mã nguồn bằng Windows PowerShell 5.1 với đúng tài khoản Windows.

```powershell
$folder = Read-Host 'Đường dẫn thư mục KhoiPhuc-SGII trên ổ D'
.\scripts\google-drive\Install-LocalRecovery.ps1 -RecoveryFolder $folder -CheckOnly
.\scripts\google-drive\Install-LocalRecovery.ps1 -RecoveryFolder $folder
```

Chạy dòng cài đặt cuối sau khi kiểm tra đạt. Trình cài từ chối ghi đè đăng ký hoặc thư mục đã có. Chỉ đăng ký `sgii-recovery` dưới `HKCU\Software\Classes` và cài trình mở vào `%LOCALAPPDATA%\DocHub-SGII-LocalRecovery`. Không chạy dịch vụ nền hay thay đổi tác vụ kiểm chứng. Khi thay bộ công cụ, quản trị viên kiểm tra lại mã SHA-256 và đăng ký đúng bản mới.

API `POST /api/admin/drive-backup/local-recovery` chỉ nhận nguồn `disk` hoặc `drive` từ quản trị viên SGII cùng nguồn gốc. Liên kết có chữ ký dùng một lần trên máy, hiệu lực 90 giây. Trình mở chỉ truyền lựa chọn cố định `D` hoặc `Drive` đến bộ phục hồi nội bộ đã đối chiếu SHA-256. Không truyền đường dẫn, khóa, dữ liệu hay tùy chọn tự giải mã qua trình duyệt. Thư mục `opened` chỉ giữ dấu dùng một lần dưới dạng tệp rỗng. Không chuyển tiếp liên kết. Khi hết hạn, bấm **Thử lại**. Nếu không có cửa sổ, kiểm tra máy đang dùng, đồng hồ, quyền mở ứng dụng của trình duyệt và hai tệp trong thư mục `D:\KhoiPhuc-SGII-*`. Có thể chạy trực tiếp một trong hai tệp đó khi website không truy cập được.

Để ngừng tích hợp trên máy, kiểm tra lệnh đăng ký đang trỏ chính xác tới trình mở đã cài. Gỡ riêng đăng ký `HKCU\Software\Classes\sgii-recovery` và giữ lại các bản sao, bộ khóa và bộ kiểm chứng. Không gỡ các đăng ký của phần mềm khác. Không cần thay Code.gs, thêm biến Cloudflare, migration hay cấu hình BPNM.

### 4.4. Nâng cấp máy SGII để tự chọn mốc và lưu bản mã hóa độc lập

Áp dụng riêng cho máy có trình mở ở mục 4.3, bộ kiểm chứng đã ghép nối ở mục 4.1, tài khoản Google Drive đang đồng bộ và ổ D cục bộ NTFS. Giữ bộ khóa ở nơi an toàn tách khỏi bản mã hóa. Mở Windows PowerShell 5.1 bằng đúng tài khoản vận hành, chạy từng lệnh từ gốc mã nguồn đã kiểm tra khi tác vụ `DocHub-Verify-document-manage` đang ở trạng thái Ready.

```powershell
.\scripts\google-drive\Update-LocalRecovery.ps1 -CheckOnly
.\scripts\google-drive\Update-LocalRecovery.ps1
```

Chạy lệnh thứ hai khi kiểm tra đạt. Công cụ xác thực quyền thư mục, hàm băm và phiên bản, sao chép mốc mới nhất từ Drive, đọc lại trên D, nâng cấp công cụ tại máy rồi kiểm tra riêng hai nguồn. Bản trước của các tệp chương trình được giữ cùng mã lần cài đặt. Thất bại khi thử sẽ hoàn nguyên các tệp đã thay. Không cần kết nối lại, đổi Cloudflare, sửa Code.gs, cài lịch khác hay ghép nối BPNM.

- Khi bật `mirror` cho SGII, tác vụ kiểm chứng dùng lại các khối mã hóa đã đọc từ Drive. Chỉ các khối chưa có mới được ghi vào `BanSaoMaHoa\document-manage-blocks-v3` dưới thư mục làm việc của bộ kiểm chứng. Mỗi tệp được kiểm tra SHA-256, không ghi đè nếu nội dung cũ khác. Sau khi đủ khối, công cụ công bố thư mục mốc và kiểm tra lại bản trên D trước khi gửi biên bản. Nếu hết dung lượng hoặc có lỗi, kiểm tra trạng thái kiểm chứng trong quản trị và nhật ký Task Scheduler. Lúc nhàn rỗi không quét lại Drive. Máy tắt sẽ nhận các lượt chờ khi đăng nhập và có mạng.
- Nút ổ D đọc bản mã hóa tại máy kể cả khi ổ Google Drive mất kết nối. Nút Drive đọc thư mục đã cấu hình trong bộ kiểm chứng. Nếu website mất kết nối, chạy trực tiếp tệp lệnh tương ứng. Khi Drive chưa đồng bộ, hai mốc có thể khác nhau. Nếu không thấy mốc dự kiến, chờ đồng bộ rồi kiểm tra lại thay vì xác nhận mốc cũ.
- Thứ tự dựa vào thời gian của manifest đã xác thực, bỏ qua mốc mã nguồn, thư mục tạm, biên bản và dữ liệu khác đơn vị. Nếu bản mới thiếu khối hoặc bị hỏng, công cụ thử bản cũ hơn và cảnh báo. Không có bản hợp lệ thì dừng. Bản cũ định dạng v1 có thể xử lý riêng theo mục 4.
- Không có thao tác tự dọn các mốc cũ. Các mốc có thể dùng chung khối. Muốn khôi phục một đợt đã chuyển vào Thùng rác, khôi phục nhóm về thư mục riêng, giữ nguyên thư mục khối kề các mốc. Đối chiếu mốc và tất cả khối trước khi dùng. Không thay thế kho đang hoạt động.

## 5. Sự cố và giới hạn

| Dấu hiệu | Xử lý |
|---|---|
| Nút bật bị khóa | Kiểm tra đúng phiên bản ứng dụng, tên miền, đủ ba Secret khác nhau và link thư mục đã nhập. Có thể lưu trước khi bật. |
| `AGENT_HTTP_403` | Kiểm tra đúng tenant, URL, giờ hệ thống và khóa xác thực ở hai đầu. Không gửi khóa cho người hỗ trợ. |
| `AGENT_HTTP_409` | Trạng thái hoặc lịch đã đổi. Làm mới, kiểm tra có nhiều project Google cùng chạy hay không. |
| `DRIVE_ACCESS`, `DRIVE_WRITE` | Kiểm tra link thư mục, quyền ghi, dung lượng, chủ trigger, quyền chia sẻ và nhật ký thực thi của Google. |
| `AGENT_HTTP_422`, `SOURCE_CHANGED` hoặc `FILE_MISSING` | Đọc mã lỗi trong ứng dụng, đối soát kho hiện hành, chọn giờ ít thay đổi và tạo lượt mới sau khi xử lý. |
| `DRIVE_READBACK`, `AGENT_INTERRUPTED` | Giữ nguyên bản tốt trước, cô lập bản dở, thử lại với mã mới. |
| `DRIVE_BLOCK_MISSING`, `BLOCK_CHANGED`, `BLOCK_MISSING` | Giữ lại mọi mốc. Kiểm tra quyền, đồng bộ, thùng rác, khối trùng tên, bản ngoại tuyến. Nếu nguồn còn nguyên, tạo bản đầy đủ mới và thử phục hồi. |
| `DRIVE_LIMIT`, `COST_LIMIT`, `JOB_TIMEOUT`, `NO_PROGRESS` | Kiểm tra hạn mức, nhật ký, độ lớn và phân trang. Không chạy nhiều trigger hoặc tự động thử lại vô hạn. |
| Chưa cấu hình kết nối hoặc chưa kết nối thư mục | Kiểm tra bộ khóa của đúng đơn vị và đường dẫn thư mục Drive đã lưu. Cảnh báo xuất hiện ngay cả khi tắt lịch dữ liệu. |
| Chưa nhận tín hiệu | Chưa có lần kiểm tra thư mục thành công. Chờ lượt 5 phút tiếp theo và kiểm tra quyền Drive, trigger `sgiiDriveTick` cùng mục Executions nếu vẫn chưa có tín hiệu. |
| Tín hiệu chậm hoặc mất kết nối | Từ 10 phút hệ thống cảnh báo chậm, từ 20 phút báo mất kết nối. Kiểm tra Triggers, Executions và hạn mức. Khi Google xác nhận lại thư mục, cảnh báo tín hiệu tự hết. |
| Không kiểm tra được kết nối | Trình duyệt không đọc được trạng thái từ ứng dụng. Kiểm tra mạng hoặc đăng nhập lại khi được yêu cầu. Làm mới trạng thái trước khi thay đổi thiết lập. |

Script nhường sau khoảng 4 phút hoặc 120 vòng xử lý và tiếp tục ở lượt kế tiếp. Google giới hạn [thời lượng chạy và hạn mức theo tài khoản](https://developers.google.com/apps-script/guides/services/quotas). Phiên bản cũ giới hạn 256 MiB, 4 giờ. V3 đặt ngưỡng bảo vệ 64 GiB tổng SQL và tệp mỗi mốc, 100.000 bước, dưới 1.024 trang chỉ mục, 48 giờ và tối đa 4 giờ không tiến triển. Mỗi tệp ứng dụng tối đa 5 MiB, mỗi phần SQL tối đa 8 MiB. Đây là giới hạn từ chối, không đảm bảo đạt được. Hạn mức tài khoản, bộ nhớ SQLite, dung lượng ổ đĩa, tốc độ và thay đổi đồng thời có thể dừng công việc sớm hơn. Không có giao dịch nguyên tử xuyên DB và kho tệp. Đặt lịch vào giờ ít người sửa dữ liệu.

Khi nhàn rỗi mỗi lượt kiểm tra chỉ thăm dò và báo tín hiệu. Không đọc nội dung R2, không tạo tệp Drive. Lúc sao lưu, hệ thống kiểm kê hai lần và so sánh để phát hiện nguồn thay đổi. Các lượt liệt kê, truy vấn SQL, cập nhật tiến độ và đối chiếu Drive vẫn sử dụng hạn mức. Chỉ mục tạm trong `meta` giữ tham chiếu đã xác nhận theo từng khóa tệp hoặc phần SQL, tách theo đơn vị, thư mục và bộ khóa. Không lưu nội dung bản sao trong chỉ mục. Một lần ghi có điều kiện tránh xác nhận trùng. Kiểm thử bằng `node --test scripts/google-drive/checks.mjs` với `SYNTHETIC_DRIVE_TENANT` là `document-manage` hoặc `bpnm`. Đặt thêm `SYNTHETIC_DRIVE_LARGE=1` để thử trên 256 MiB.

Đường sao lưu này dùng HTTPS qua API của ứng dụng. Apps Script không nhận tài khoản ứng dụng, quyền đọc trực tiếp database, khóa ký manifest hoặc khóa giải mã. Ứng dụng ghi lịch và tiến độ vào khóa riêng trong bảng `meta` hiện có. Không thay đổi schema, không xóa tệp Drive, không tự ghi đè dữ liệu nguồn. Các URL Drive của từng hồ sơ vẫn là liên kết ngoài. Tệp ngoài không tự được tải vào bản sao.

## 6. Mã nguồn theo phiên bản và cảnh báo

Trên mọi thẻ **Quản trị**, quản trị viên có thể bấm ô **Google Drive** ở đầu trang để mở phần sao lưu. Mốc tín hiệu là giờ Việt Nam (UTC+7) của lượt Apps Script đã xác nhận truy cập đúng thư mục. Mốc này khác với giờ ghi bản sao và không đảm bảo quyền ghi còn hiệu lực. Khi đổi thư mục, ứng dụng chờ tín hiệu mới. Việc kiểm tra trạng thái không tạo bản sao, không đổi lịch dữ liệu và không phụ thuộc vào Google Drive cho máy tính. Chuông thông báo hiển thị một cảnh báo hiện hành cho quản trị viên tới khi xử lý xong.

- Mỗi lần phát hành, Vite dùng Git đóng gói đúng commit đang build thành ZIP tối đa 16 MiB. Gói gồm mã ứng dụng, công cụ, giao diện, kiểm thử, tập tin build, Android, migration và tài liệu vận hành. Không lấy thư mục dữ liệu, lịch sử Git, tệp người dùng, khóa của dịch vụ hoặc thay đổi chưa commit. Kiểm tra nội dung commit trước khi phát hành. Bộ lọc tên tệp không phát hiện được bí mật viết trực tiếp trong mã.
- Build bằng checkout Git sạch. Mỗi bản build sử dụng khóa vận chuyển riêng. Không xuất bản `dist/drive-release.json` hoặc gói Worker. Các tệp tĩnh chứa phần đã mã hóa. `GET /api/source-version` chỉ trả về tenant, Git SHA và SHA-256 của ZIP thuộc kho công khai. Máy chủ mã hóa từng phần lại bằng khóa của đơn vị và ký manifest riêng như với dữ liệu.
- Trong **Quản trị → Sao lưu tự động lên Google Drive**, mục **Tự động lưu mã nguồn khi có phiên bản mới** độc lập với lịch dữ liệu. Mặc định bật khi thư mục được kết nối. Lần kiểm tra đầu tiên lưu phiên bản đang chạy. Các lượt sau bỏ qua phiên bản đã ghi nhận tại cùng thư mục. Build lại cùng commit không tạo bản mới. Có lưu biên nhận cho 32 phiên bản gần nhất để xử lý quay lại bản cũ. Khi đổi nơi lưu hoặc quay lại bản quá cũ, có thể có một bản đầu tiên tại đích. Đổi khóa không thay thế bản cũ. Giữ khóa tương ứng từng bản.
- Khi trùng thời điểm, hệ thống phục vụ yêu cầu dữ liệu đến hạn trước rồi nhận mã nguồn ở lượt kế tiếp. Mỗi lượt chỉ thấy phiên bản đang chạy. Hai lần phát hành liên tiếp trước khi Google nhận bản trước có thể bỏ lỡ phiên bản trung gian. Trước khi nâng cấp tiếp, kiểm tra mã phiên bản và nhãn **Đã lưu trên Drive**. Nếu cùng phiên bản gặp lỗi, tự thử lại sau một giờ hoặc dùng **Lưu phiên bản này**. Khi ứng dụng nhận bản mới, có thể thử ngay.
- Thư mục mã nguồn mang tên `document-manage-5c0de…` hoặc `bpnm-5c0de…`. Ba ký tự hexa sau `5c0de` cho biết số phần ngoài manifest. Xác nhận qua mã và thời gian ở **Bản sao mã nguồn**. Đây là chứng từ đọc lại lúc ghi. Nếu người dùng xóa tệp trên Drive sau đó, ứng dụng không tự phát hiện hoặc tạo lại bản đã mất.
- Dùng hai lệnh mục 4 với thư mục mã nguồn. Kiểm tra đúng `kind=source`, tenant, commit và SHA-256. Kết quả là `source-<commit>.zip` và `verified.json` trong thư mục mới. Không tự giải nén, chạy mã, khôi phục dữ liệu hoặc triển khai. So SHA-256 với bản đã duyệt, giải nén trong khu vực thử. Để build lại, dùng checkout sạch của commit gốc hoặc khởi tạo Git riêng ở bản giải nén sau khi xét duyệt và commit lại. Trường hợp sau sẽ có SHA mới.
- Giữ trigger hiện tại. Script cũ vẫn nhận bản mã nguồn và các cải tiến phía server. Để giảm lượt gọi, thay nội dung `Code.gs` của từng dự án bằng [bản mới](../../scripts/google-drive/Code.gs), lưu và giữ nguyên hai Script Properties. Thực hiện khi không có lượt đang chạy. Không cần triển khai Web App hay tạo trigger thứ hai. Chạy `sgiiDriveTick` một lần để kiểm tra nếu đã được phép. Phiên bản mới nhận phần tiếp theo cùng lúc gửi xác nhận đã đọc lại. Kích thước trang mới chỉ áp dụng cho lượt mới. Vẫn kiểm tra hai lượt dữ liệu và kho tệp, giữ thứ tự và đọc lại từ Drive.
- Chuông quản trị và trang cấu hình báo lỗi truy cập, ghi, đọc lại, thiếu cấu hình, mất tín hiệu hoặc không tiến triển quá 20 phút. Cảnh báo hiển thị theo trạng thái trong ứng dụng, không gửi email riêng. Xem **Executions** của Google và kiểm tra quyền ghi, dung lượng, tài khoản và trigger. Với `SOURCE_ASSET` hoặc `SOURCE_HASH`, kiểm tra build đúng commit và binding ASSETS. Giữ nguyên bản tốt trước và điều tra trước khi thử lại. Không gửi khóa cho người hỗ trợ.

## 7. Bản sao độc lập trên Windows

Dùng [Google Drive cho máy tính](https://support.google.com/drive/answer/10838124?hl=vi), đăng nhập tài khoản được cấp quyền. Không đưa `D:\SaoLuuDocHub` vào danh sách thư mục đồng bộ. Chọn thư mục cục bộ được bảo vệ bằng quyền Windows và mã hóa ổ đĩa nếu có. ZIP chứa mã nguồn công khai ở dạng đọc được. Bản `.sgb` giữ nguyên mã hóa của đơn vị.

Từ kho chính đã kiểm tra, dùng PowerShell của người sử dụng với Git và Node 24. Thay hai đường dẫn Drive theo File Explorer nếu khác. Không cần nhập mật khẩu hay khóa.

```powershell
.\scripts\google-drive\Install-Windows.ps1 -Root 'D:\SaoLuuDocHub' -SgiiDrive 'G:\My Drive\BACKUP SGII DOC HUB' -BpnmDrive 'G:\My Drive\BACKUP BPNM DOC HUB'
node "$env:LOCALAPPDATA\DocHubSource\windows.mjs"
```

- Tác vụ **DocHub-Source-Releases** dùng quyền thường của tài khoản đang đăng nhập. Kiểm tra khi đăng nhập và 18 giờ mỗi ngày theo giờ máy. Nếu Windows không cấp quyền tạo tác vụ, trình cài dùng shortcut Startup chỉ chạy lúc đăng nhập. Chạy lệnh thứ hai ngay sau mỗi lần phát hành để nhận ngay. Nếu máy tắt hoặc ngoại tuyến, kiểm tra bù khi đăng nhập có kết nối.
- Mỗi lần kiểm tra, máy đối chiếu phiên bản thực tế của từng website. Khi thiếu commit, công cụ lấy đúng SHA từ GitHub công khai, không thay nhánh hay tệp đang sửa. Chỉ ghi ZIP khớp SHA-256 vào `D:\SaoLuuDocHub\SGII\<commit>` hoặc `D:\SaoLuuDocHub\BPNM\<commit>` với `SHA256.txt`. Khi ZIP đã có chỉ kiểm tra. Bản hỏng sẽ báo lỗi và được giữ nguyên.
- Khi Drive hiện trong File Explorer, công cụ nhận thêm các thư mục mã nguồn đã đồng bộ đủ phần, kể cả phiên bản cũ, vào cùng thư mục đơn vị. Đọc lại từng tệp từ ổ D và so SHA-256 trước khi hoàn tất. Không quét nội dung hồ sơ, không chép bản dữ liệu định kỳ, không xóa bản cũ theo Drive. Xác minh chữ ký và giải mã riêng theo mục 4. Nếu thư mục Drive chưa có, bản ZIP vẫn hoạt động độc lập.
- Xem `%LOCALAPPDATA%\DocHubSource\status.json`. Kiểm tra `state` là `saved` hoặc `unchanged`, `connected` và `incomplete`. Khi đổi ký tự ổ đĩa hay thư mục đã chọn, sửa `settings.json` ở cùng nơi và chạy lại. Nếu thấy `RELEASE_HASH`, kiểm tra Git, SHA đã duyệt và công cụ đóng gói. Không bỏ qua đối chiếu. Thư mục `.partial-…` là lần ghi chưa hoàn thành.
- Muốn ngừng kiểm tra, tắt tác vụ trong Task Scheduler hoặc bỏ shortcut cùng tên trong Startup. Khi nâng cấp trình nhận, kiểm tra tệp mới trước khi thay hai tệp mjs trong thư mục công cụ của người dùng. Không xóa kho bản sao. Trình cài từ chối ghi đè cài đặt đã có.
