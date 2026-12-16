# Hẹn giờ sao lưu từ ứng dụng lên Google Drive

Dành cho quản trị viên **SGII Doc Hub và BPNM Doc Hub**. Sau lần kết nối đầu tiên, vào **Quản trị → Tham số cảnh báo & hệ thống → Sao lưu tự động lên Google Drive** ở `/settings/alert_settings` để thay link và lịch. Máy của bạn có thể tắt.

Google Apps Script của bạn gọi ứng dụng mỗi 5 phút và tải các phần đã mã hóa lên Drive bằng tài khoản đã cấp quyền. Lịch do ứng dụng quyết định theo giờ Việt Nam. Không cần máy chủ riêng, Cloudflare Cron, Workflows, R2 dự phòng, token xuất D1, khóa S3 hay một ứng dụng Google công khai. Ứng dụng đang chạy trên Cloudflare vẫn phải truy cập được dữ liệu và tệp gốc qua các binding hiện có. Khi ứng dụng hoặc nguồn không hoạt động, Google không thể lấy dữ liệu mới.

**Tình trạng bàn giao** · Mã và kiểm thử cục bộ với Google Drive mô phỏng. Tích hợp Google thật, quyền của tài khoản, hạn mức, phiên bản triển khai, thử phục hồi độc lập và dữ liệu thật đều **CHƯA KIỂM CHỨNG**. Lịch dữ liệu mặc định tắt. Khi thư mục và trigger đã hoạt động, ứng dụng mặc định lưu mã nguồn một lần cho phiên bản đang chạy, kể cả khi tắt lịch dữ liệu. Các bước tác động dịch vụ bên ngoài chỉ dành cho quản trị viên sau khi được phê duyệt. Hãy thử staging bằng dữ liệu giả và Quy trình sáu vòng trước khi vận hành với dữ liệu thật. Không tạo đường dẫn công khai đến dữ liệu.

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
2. Đối chiếu **Lần sao lưu dữ liệu gần nhất** và mã bản với thư mục mới `document-manage-<UUID>`. Có các phần `000000.sgb`, `000001.sgb`… và `manifest.sgb` ghi cuối. Giữ nguyên tên và nội dung. Không ghép hai lần chạy, không coi thư mục thiếu manifest là bản hoàn chỉnh.
3. Sau khi thử phục hồi đạt và lịch được cho phép, chọn một tần suất, đánh dấu **Bật lịch sao lưu dữ liệu** và bấm **Lưu lịch**. Tùy chỉnh ngay tại đây về sau. Không phải tạo lại trigger.

| Tần suất | Ví dụ thiết lập | Khi đến hạn |
|---|---|---|
| Hằng giờ | Phút 15 | Mỗi giờ vào phút 15 |
| Hằng ngày | 02:00 | Mỗi sáng lúc 2 giờ Việt Nam |
| Hằng tuần | Thứ Hai, 02:00 | 2 giờ sáng thứ Hai hằng tuần |

Google kiểm tra theo chu kỳ 5 phút, có thể trễ do [lịch của Apps Script](https://developers.google.com/apps-script/guides/triggers/installable) hoặc hạn mức. Nếu bỏ lỡ nhiều kỳ, hệ thống ưu tiên kỳ đến hạn gần nhất sau khi lưu. Lịch hằng giờ có thể tạo đến 24 bản đầy đủ mỗi ngày. Kiểm tra chi phí trước khi dùng. Một yêu cầu thủ công có thể hoàn thành thay kỳ đã đến hạn.

4. Sau kỳ đầu, kiểm tra **Executions / Lượt thực thi**, tín hiệu của script, thư mục Drive và ID trong ứng dụng. Biên nhận chỉ xác nhận bản mã đã được đọc lại từ Drive. Khối “Có thể khôi phục đến” dựa trên bằng chứng phục hồi độc lập. Sao chép thành công không tự nâng trạng thái này hoặc cấp quyền chuyển hệ thống.
5. Để tắt cả hai, bỏ dấu **Bật lịch sao lưu dữ liệu** và **Tự động lưu mã nguồn khi có phiên bản mới** rồi **Lưu lịch**. Khi ứng dụng cảnh báo, xem lại vì thay đổi có thể hủy công việc đang chờ hoặc đang chạy. Chạy `removeDriveSchedule` nếu muốn gỡ cả trigger Google. Nếu dừng hẳn, thu hồi quyền theo chính sách, giữ khóa lưu ký và mọi bản cũ. Công cụ không tự xóa bản cũ. Rà soát dung lượng và duy trì ít nhất 30 bản đã thử phục hồi theo chính sách của đơn vị.

## 4. Xác minh và phục hồi ngoại tuyến

Tải nguyên một thư mục bản sao về môi trường phục hồi được phép, giải nén nếu cần. Chọn đúng thư mục chứa trực tiếp `manifest.sgb`, không kèm tệp khác. Chuẩn bị thư mục riêng chỉ có hai khóa lưu ký `document-manage.cipher.hex` và `document-manage.signature.hex` của kỳ tương ứng. Mọi đường dẫn phải ở ngoài repo, khác nhau, không lồng nhau, không symlink. Chỉ dùng bản thật ở đích chuyên dụng được duyệt.

Ví dụ PowerShell với ba biến chứa đường dẫn tuyệt đối. Thư mục đích đã có sẵn, mỗi lần phục hồi tạo một thư mục UUID mới.

```powershell
npm run drive:restore -- --tenant document-manage --from "$BanDaTai" --keys "$KhoaLuuKy" --verify-only
npm run drive:restore -- --tenant document-manage --from "$BanDaTai" --keys "$KhoaLuuKy" --out "$DichThu"
```

Lệnh đầu xác thực HMAC, giải mã AES-256-GCM, kiểm tra tenant, ID, thứ tự phần, hash, schema, integrity, khóa ngoại, tham chiếu và nội dung. Lệnh sau kiểm tra lại, dựng `app.db`, `uploads` và `metadata.json`, chạy preflight rồi mới ghi `verified.json`. Không có marker thì cô lập đích, không sửa bản gốc. Đích được dựng không mang trạng thái lịch Apps Script để tránh chạy ngoài ý muốn.

Chỉ sau khi đối chiếu độc lập, đăng nhập đúng vai trò, mở hồ sơ, tải tệp cũ và mới, thử từ chối quyền, ghi thử và khởi động lại mới ghi nhận vòng 4. Dùng quy trình sáu vòng trong `docs/ops/BACKUP_RESTORE.md`. Không dùng lệnh nghiệm thu của kho Node cho một ID Drive chưa có bằng chứng tương ứng. Tích hợp tự động chuyển biên bản Drive vào sổ nghiệm thu độc lập chưa có trong phiên bản này.

## 5. Sự cố và giới hạn

| Dấu hiệu | Xử lý |
|---|---|
| Nút bật bị khóa | Kiểm tra đúng phiên bản ứng dụng, tên miền, đủ ba Secret khác nhau và link thư mục đã nhập. Có thể lưu trước khi bật. |
| `AGENT_HTTP_403` | Kiểm tra đúng tenant, URL, giờ hệ thống và khóa xác thực ở hai đầu. Không gửi khóa cho người hỗ trợ. |
| `AGENT_HTTP_409` | Trạng thái hoặc lịch đã đổi. Làm mới, kiểm tra có nhiều project Google cùng chạy hay không. |
| `DRIVE_ACCESS`, `DRIVE_WRITE` | Kiểm tra link thư mục, quyền ghi, dung lượng, chủ trigger, quyền chia sẻ và nhật ký thực thi của Google. |
| `AGENT_HTTP_422`, `SOURCE_CHANGED` hoặc `FILE_MISSING` | Đọc mã lỗi trong ứng dụng, đối soát kho hiện hành, chọn giờ ít thay đổi và tạo lượt mới sau khi xử lý. |
| `DRIVE_READBACK`, `AGENT_INTERRUPTED` | Giữ nguyên bản tốt trước, cô lập bản dở, thử lại với mã mới. |
| Chưa cấu hình kết nối hoặc chưa kết nối thư mục | Kiểm tra bộ khóa của đúng đơn vị và đường dẫn thư mục Drive đã lưu. Cảnh báo xuất hiện ngay cả khi tắt lịch dữ liệu. |
| Chưa nhận tín hiệu | Chưa có lần kiểm tra thư mục thành công. Chờ lượt 5 phút tiếp theo và kiểm tra quyền Drive, trigger `sgiiDriveTick` cùng mục Executions nếu vẫn chưa có tín hiệu. |
| Tín hiệu chậm hoặc mất kết nối | Từ 10 phút hệ thống cảnh báo chậm, từ 20 phút báo mất kết nối. Kiểm tra Triggers, Executions và hạn mức. Khi Google xác nhận lại thư mục, cảnh báo tín hiệu tự hết. |
| Không kiểm tra được kết nối | Trình duyệt không đọc được trạng thái từ ứng dụng. Kiểm tra mạng hoặc đăng nhập lại khi được yêu cầu. Làm mới trạng thái trước khi thay đổi thiết lập. |

Ứng dụng chia dữ liệu thành nhiều phần. Script tự nhường sau khoảng 4 phút và tiếp tục ở lượt kế tiếp. Giới hạn Google hiện có [6 phút mỗi lần chạy, tổng thời lượng trigger và hạn mức URL Fetch tùy tài khoản](https://developers.google.com/apps-script/guides/services/quotas). Giới hạn bảo vệ của phiên bản này gồm 256 MiB tổng SQL và tệp mỗi bản, 5 MiB mỗi tệp ứng dụng, 8 MiB mỗi đoạn SQL và thời hạn 4 giờ mỗi job. Dữ liệu lớn, giới hạn của máy chủ hoặc thay đổi đồng thời có thể làm lượt thử không hoàn tất. Không có giao dịch nguyên tử xuyên DB và kho tệp. Không bỏ qua kiểm tra khi gặp lỗi.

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
