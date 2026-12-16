# Sao lưu và phục hồi SGII và BPNM

**Muốn dán link và đặt lịch trong ứng dụng?** Xem [Sao lưu tự động lên Google Drive bằng Apps Script](GOOGLE_DRIVE.md).
Google thực hiện lịch và lưu bản mã trên Drive. Các lệnh kho riêng, lịch cron ngoài ứng dụng và KV dưới đây thuộc quy trình khác.
Không bật đồng thời hai lịch ngoài ý muốn. Các yêu cầu đối chiếu và duyệt phục hồi vẫn áp dụng.

> **Đã thử với dữ liệu giả, chưa kiểm chứng bản sao thật.** Chưa cấp quyền chuyển lưu lượng. Lịch, cảnh báo ra ngoài, kho độc lập, phê duyệt và thử Cloudflare đều chưa bật trong repo.

## Phạm vi và định danh

Tách runner, thông tin đăng nhập, khóa, nơi lưu, KV, phê duyệt và biên bản theo từng dòng. Đối chiếu cả hai bộ binding với [cấu hình](../../wrangler.jsonc) và [danh sách đã rà soát](../../scripts/lib/tenant.mjs) trước khi cấp quyền.

| `--tenant` | Cấu hình và tên miền | Worker | D1 và UUID | R2 |
|---|---|---|---|---|
| `document-manage` (SGII) | `env.document-manage` · document-manage.tungcv.vn | `quan-ly-cong-van` | `document-manager-db` · `dd6a5309-85ff-449b-bdbd-b1aa239dcb77` | `document-manager-files` |
| `bpnm` | gốc · bpnm.tungcv.vn | `bpnm-doc-hub` | `bpnm-doc-hub-db` · `3b47381d-1449-403c-9c84-87f81213010c` | `bpnm-doc-hub-files` |

Tài khoản phải trùng `account_id`, tên binding là `DB` và `BUCKET`. Đối chiếu metadata triển khai trong tài khoản quản trị trước khi cấp quyền. Kiểm tra ngoại tuyến không chứng minh tài nguyên thật đang dùng đúng binding. Dừng khi có `wrangler.json` sinh tự động, `wrangler.toml` hay `.wrangler/deploy/config.json` gây nhập nhằng. Dùng checkout mới và lưu nguyên bằng chứng về sai lệch. Tách lệnh migration khỏi sao lưu. Không dùng `db:migrate:remote` lấy bản sao. Xem [PR09](DEPLOY_RUNBOOK.md) về khóa nguồn, đích riêng và quyền duyệt.

## Chạy an toàn với dữ liệu giả

Dùng Node 24 có `node:sqlite` và `setAuthorizer` (đã thử 24.22.3), Git, Chrome cục bộ và lockfile. `playwright-core` dùng kênh `chrome` mặc định. Có thể đặt `TEST_BROWSER` theo kênh đã cài. Bắt đầu ở thư mục gốc, không cấp tài khoản Cloudflare, không đặt thư mục dữ liệu thật.

```bash
npm ci
npm run check
npm run backup:drill -- --tenant document-manage --local
npm run backup:drill -- --tenant bpnm --local
npm run test:settings
```

`check` chỉ đóng gói Worker bằng dry-run. `test:settings` cập nhật ảnh và phép đo trong [thư mục thiết kế](../design/recovery-admin). Khi cần ảnh trạng thái, trỏ `SYNTHETIC_BACKUP_STATUS` tới `status/latest.json` của lần diễn tập SGII giả. Không dùng bản thật. Zoom desktop mô phỏng bằng viewport CSS và tỉ lệ điểm ảnh. Ảnh đầu vào được ghi ở mốc trước sửa.

Mỗi `drill` tạo một thư mục tạm mới. Ghi lại `Local fixture config` và đường dẫn `file` rồi thêm đuôi `.md` hoặc `.json`. Biên bản liên kết sáu tệp bằng SHA-256. Bảo quản bản lọc ngoài máy và ngoài tài khoản nguồn. Không đưa thư mục tạm, SQL, tệp, kho, key, tên hồ sơ, đối chứng, URL có chữ ký hay log thô lên Git hoặc artifact công khai. Cục bộ dùng khóa ngẫu nhiên và bản giữ hộ trong cùng vùng thử, chưa chứng minh quản lý khóa ngoài máy. Quy trình thất bại hoặc bỏ qua bất cứ ca bắt buộc nào trả mã khác 0. CI chỉ chấm tự động.

Thử từng lệnh trên **một** cấu hình mới. Dùng `CONFIG` là đường dẫn tuyệt đối do `fixture` trả về, `ID` là UUID do `create` trả về và `BEFORE` là mốc ISO UTC trước sự cố. Mỗi dòng dưới đây chạy sau khi đối chiếu kết quả dòng trước. Lặp riêng với `TENANT=bpnm`.

```bash
TENANT=document-manage
npm run backup:fixture -- --tenant "$TENANT" --local
npm run backup:create -- --tenant "$TENANT" --local --config "$CONFIG" --dry-run
npm run backup:create -- --tenant "$TENANT" --local --config "$CONFIG"
npm run backup:verify -- --tenant "$TENANT" --local --config "$CONFIG" --id "$ID"
npm run backup:select -- --tenant "$TENANT" --local --config "$CONFIG" --before "$BEFORE"
npm run backup:restore -- --tenant "$TENANT" --local --config "$CONFIG" --id "$ID"
npm run backup:monitor -- --tenant "$TENANT" --local --config "$CONFIG"
npm run backup:retention -- --tenant "$TENANT" --local --config "$CONFIG" --dry-run
```

`--dry-run` xác thực tham số cơ bản và cấu hình mà không ghi, không gọi dịch vụ. `retention --dry-run` đọc thêm lịch sử. `select` sẽ đọc và xác minh lại các ứng viên đã xác minh hoặc đã phục hồi, ghi biên bản và loại bản hỏng. Khi trả `NO_RECOVERABLE_COPY`, báo động, giữ nguyên hiện trạng, không chọn tenant khác. `restore` luôn dùng một UUID đích mới, kiểm tra dữ liệu trước khi nạp, đọc lại sau khi ghi, chạy `node scripts/preflight.mjs --file <app.db-thử> --json` và chỉ ghi `verified.json` cuối cùng. Nội dung còn lại gồm `database.sql`, `app.db`, `metadata.json` và `uploads/`. Đây đều là dữ liệu cần bảo vệ. Thiếu marker phải cô lập toàn bộ đích đó. Lệnh đơn lẻ dừng ở kiểm tra kỹ thuật. Chỉ `drill` hoặc biên nhận ứng dụng được kiểm tra mới xác nhận vòng 4.

## Vòng 1 · Bảng đối chiếu

Đối chiếu [migrations](../../migrations), [đường đọc tệp](../../src/server/utils/fileStorage.ts), [tham chiếu](../../src/server/utils/attachments.ts), [lưu trữ](STORAGE.md) và PR09. Giữ bản ứng dụng tương thích tại đúng SHA, lockfile, bộ migrations, tài liệu vận hành và bản cấu hình đã duyệt ở nơi độc lập. Phiên bản này yêu cầu ledger đầy đủ đến `0011_stabilization.sql` và dấu nhập dữ liệu trong `meta`. Với nguồn cũ chưa tương thích, dừng và dùng công cụ tương thích đã kiểm duyệt riêng. Không tự nâng schema hay tạo seed để vượt cổng.

| Nhóm | Nơi lưu và sao lưu | Dựng lại và đối chiếu |
|---|---|---|
| Schema, index, trigger, thứ tự | DDL D1, `d1_migrations`, `sqlite_sequence` khi có, `meta`, `system_data` | Nạp SQL đầy đủ vào SQLite trống, so hash DDL và từng dòng có kiểu gồm khóa, ledger và digest migrations, integrity, FK, preflight. Không nhập mẫu. |
| Hồ sơ và thùng rác | `documents`, `contracts`, `partners` kể cả `deleted_at`, phiên bản sửa, vị trí giấy, thông tin liên kết | So từng dòng, khóa, quan hệ, tìm kiếm, giá trị hợp đồng, thùng rác và hồ sơ hạn chế quyền. |
| Người dùng và phiên | `users`, `auth_revoked_sessions`, `auth_login_failures` | Đối chiếu quyền, từ chối tài khoản không đủ quyền, quy trình riêng để thu hồi phiên cũ và cấp bí mật mới trước mở ghi. |
| Danh mục, tham số, thông báo | `app_config`, `notifications` | So nội dung với API danh mục, tiền tệ, cấu hình. Tắt gửi thông báo ra ngoài khi thử. |
| Số, khóa, giao dịch | `number_sequences`, `number_registry`, `number_guard`, `import_batches`, `write_guard`, `partner_code_keys`, `request_commits` | So dòng, preflight trùng/lệch, đọc lịch sử import và thử tạo/sửa trên đích dùng một lần. |
| Lịch sử và kiểm toán | `record_history`, `audit_logs` | So từng dòng và API lịch sử hồ sơ, nhật ký. |
| Liên kết tệp, phiên bản và dọn kho | `attachments`, `file_uploads`, `storage_cleanup`, `file_guard` | Đối chiếu tất cả phiên bản, kể cả cũ, tách, hồ sơ đã xóa mềm, dùng chung, trường size và SHA-256 có sẵn. Chặn upload dở. Giữ hàng đợi, không chạy dọn kho trên đích thử. |
| Tệp D1 cũ | `uploaded_files`, `file_chunks` nằm trong SQL | Kiểm tra thứ tự và số đoạn, giải mã base64, số byte, hash, thử cả dạng inline và ghép đoạn qua hàm ứng dụng. Từ chối khi bản R2 cùng key khác nội dung. |
| Tệp R2 | Mọi trang LIST và GET theo ETag, tất cả `uploads/<tên>`, cả tệp dư, metadata HTTP, metadata tùy chọn, storage class khi có | Đọc cả trang, so manifest, SHA-256 từng tệp trước và sau ghi. Lưu tệp dùng chung một lần. Dừng với key không an toàn hoặc va chạm. Ghi nhận tệp thừa, giữ để duyệt. |
| Nội dung ngoài | URL, Drive và `samples/` | Lưu liên kết trong SQL. Tệp mẫu đi cùng đúng phiên bản ứng dụng. Drive chỉ có liên kết, quyền và bản sao nội dung ngoài cần quy trình riêng. |
| Điều kiện vận hành | Git SHA, cấu hình, khóa, bí mật, quyền, biên bản, chính sách giữ, cảnh báo và binding | Kho mã độc lập, quản lý bí mật và kho bằng chứng tách nguồn. Ghi ID khóa, xác minh người có quyền và thử truy cập khi tài khoản chính mất. Không lưu giá trị secret trong biên bản. |

Danh mục trên có 26 bảng ứng dụng và ledger tính chung trong fixture. Thuật toán đọc toàn bộ bảng hiện hữu, không dùng danh sách mẫu làm giới hạn. Trước từng mốc giả, tạo bộ đối chứng với hash kiểu dữ liệu theo dòng, PK, liên kết, giá trị, quyền, phiên bản và nội dung tệp. Tiến trình phục hồi không nhận đối chứng. Tệp cũ thiếu SHA chỉ chứng minh từ lúc đọc nguồn, không phát hiện được sai lệch có trước. Ghi số lượng này trong biên bản.

## Vòng 2–5 · Cách xác minh

1. `create` ghi thư mục UUID mới, mã hóa từng thành phần bằng AES-256-GCM với ngữ cảnh tenant, UUID và tên thành phần. Trang lưu chứa tối đa 1.000 object, tách khoảng 32 MiB. Manifest ghi cuối, được mã hóa và bảo vệ thêm bởi HMAC-SHA256 riêng. Gồm mốc UTC, SHA mã, schema, số dòng và hash từng bảng, thông tin từng tệp, trang, SQL, tổng byte, ID khóa. Không ghi đè. Mỗi bản mới có kết quả riêng.
2. Liệt kê R2 trước và sau, kiểm tra phân trang, đọc có điều kiện, đối chiếu D1 lần hai. Khi biến động hoặc không chứng minh được tính nhất quán, bỏ lần đó và tạo UUID khác vào giờ ít truy cập. Mốc `dataAt` dùng đầu lần xuất thứ nhất làm mốc bảo thủ. Hai lần đọc không bảo đảm giao dịch nguyên tử xuyên D1/R2. PR09 cần khóa riêng có duyệt. Quy trình thường kỳ không tự khóa.
3. `verify` mở tiến trình mới chỉ đọc, lấy khóa lưu ký, kiểm MAC, giải mã toàn bộ và đối chiếu từ chính SQL trong kho. `restore` xác minh lại, tiến trình bị giới hạn quyền chỉ ghi đích mới. Trên dữ liệu giả, kiểm 9 phép đọc bị chặn trước, trong và sau, tách riêng DB và kho bằng cách cách ly rồi hoàn nguyên. Không xóa nguồn. Kiểm tra quyền ở cấp hệ điều hành của runner thật, không dựa riêng vào cờ Node.
4. So dữ liệu với đối chứng trước khi mở ứng dụng. Khởi động đúng backend và giao diện, dùng vai trò thử, xem hồ sơ hạn chế, kiểm tra byte của hai phiên bản qua API và thao tác liên kết trên Chrome, kiểm tra từ chối, tạo, sửa, khởi động lại và đọc lại. Đích đã thử ghi không dùng làm nguồn chuyển đổi.
5. Xem từng dòng kết quả gây lỗi. Bản thử lỗi vẫn bị loại kể cả khi phép thử phát hiện đúng. Khi xóa nhầm, chọn bản trước sự cố dù bản mới có hash đúng. `from`, `to` và `gapMs` là khoảng cần đối soát. Thực hiện lại vòng 2–4 trên bản được chọn. Giữ bản gốc, mọi phát sinh và cả biên bản lỗi. Lỗi ở vòng nào thì mở lại vòng đó và các vòng phụ thuộc. Chạy lại vòng 5 sau thay đổi. Chưa có người rà soát kỹ thuật thì vòng 1 vẫn chờ duyệt.

## Cấu hình sau phê duyệt

Dùng [mẫu SGII](recovery/document-manage.example.json) hoặc [mẫu BPNM](recovery/bpnm.example.json) đặt ngoài checkout. Mẫu cố ý không hoạt động khi chưa điền cấu hình được duyệt. Mỗi đường dẫn tuyệt đối phải là thư mục riêng, không symlink, không trùng, lồng nhau hay thuộc Git. Mỗi thư mục có tệp `.scope` ghi chính xác `<tenant>/protected/<tên-trường>` bằng UTF-8, không BOM, không xuống dòng. Ví dụ `document-manage/protected/vault`. Bảo vệ các mount bằng ACL. Xác minh độc lập quyền, định danh volume, khả năng truy cập khi mất máy chủ hoặc tài khoản Cloudflare chính.

| Thiết lập | Yêu cầu |
|---|---|
| `vault`, `vaultId` | Kho riêng tư ngoài D1/R2 và tài khoản nguồn, có khóa bất biến và sao chép sang miền sự cố khác. Dịch vụ tạo chỉ ghi mới. Dịch vụ kiểm tra chỉ đọc. Dọn bản có danh tính và phê duyệt riêng. |
| `evidence`, `status` | Nơi ghi bằng chứng chỉ thêm, chống xóa lịch sử. Nhân bản ra kho WORM độc lập, neo định kỳ MAC cuối và số thứ tự ở nơi khác để phát hiện mất phần đuôi. Cho phép riêng `running.lock` được tạo và nhả. `status/latest.json` là bản tổng hợp cập nhật nguyên tử, có thể dựng lại từ sự kiện. |
| `restore`, `runner`, `scratch` | Đích khôi phục biệt lập có mã hóa, chỉ người được phép truy cập. Scratch tách biệt, mã hóa, quota, cấm lưu cache, hủy theo chính sách sau duyệt. Kiểm soát bộ nhớ vì SQL, danh mục và từng trang được đọc vào RAM. Chặn mạng ra ngoài trong môi trường phục hồi, tắt mọi lịch, email, webhook và dọn kho. |
| `keyDir` | Mount bí mật. Ba tệp `<tenant>.cipher`, `<tenant>.signature`, `<tenant>.evidence` với ba khóa ngẫu nhiên khác nhau, mỗi tệp 32 **byte thô**. Chỉ cấp khóa cho nhiệm vụ cần dùng. Không gửi vào Worker hoặc Git. |
| `recoveryKeyDir` | Hai người giữ hộ lấy khóa từ tài khoản độc lập bằng thủ tục khẩn cấp có kiểm toán. Mount chỉ đọc `<keyId>/<tenant>.cipher` và `<keyId>/<tenant>.signature` dưới thư mục này. Giữ bản lưu ký khóa lịch sử `.evidence` riêng để dựng lại nhật ký trên máy mới. Thử khi máy gốc bị cô lập. |
| `keyId`, `accessRevision` | ID là 24 ký tự hex đầu của SHA-256 nối byte cipher rồi signature. Khi luân phiên, bảo toàn cặp cũ theo ID, kiểm tra phục hồi trước khi ngừng cấp, không thay khóa MAC lịch sử tại chỗ. Đổi mã phiên bản ACL khi đổi quyền, kho hoặc quy trình. Duyệt lại hash cấu hình. |
| `rosterHash`, `probePublicKey` | SHA-256 danh sách người duyệt và khóa công khai Ed25519 của tác vụ kiểm tra độc lập. Khóa ký riêng ở phía người duyệt và môi trường thử. Xem [mẫu biên bản](recovery/REVIEW.md). |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Chỉ dịch vụ xuất dùng tài khoản khớp allowlist và token hạn chế tối đa cho việc xuất D1. Xác minh quyền tối thiểu thực tế trên staging. Không cấp quyền triển khai, migration hoặc quyền rộng nếu chưa có quyết định riêng. |
| `R2_READ_KEY_ID`, `R2_READ_SECRET` | Khóa S3 riêng cho đúng bucket nguồn với LIST và GET, cấm ghi/xóa. Cần AWS CLI v2 trên runner. Dùng Wrangler đã khóa trong dự án. Thử độc lập khi mất token nguồn, không chuyển token đến tiến trình phục hồi. |
| `BACKUP_APPROVED_CONFIG_SHA256` | Hash cấu hình do quản trị viên phê duyệt độc lập. Tính SHA-256 hex của UTF-8 `JSON.stringify(JSON.parse(file))`, giữ thứ tự trường. Quy tắc tương tự cho `rosterHash`. Không tự gán hash theo file vừa sửa trong job. |
| `BACKUP_STATUS`, `ANDROID_TENANT` | Sau duyệt mới thêm KV namespace **riêng mỗi tenant** với binding `BACKUP_STATUS` tại gốc BPNM và trong `env.document-manage` cho SGII. Giữ đúng `ANDROID_TENANT`. Worker chỉ có đường đọc, không nhận token xuất, khóa hay quyền ghi kho. |
| `statusNamespace`, `STATUS_NAMESPACE_ID`, `STATUS_WRITE_TOKEN` | ID namespace 32 ký tự hex khớp cấu hình và token ghi trạng thái riêng của tác vụ công bố. `backup:publish` ghi khóa `<tenant>-status` sau khi kiểm chuỗi MAC. Không dùng chung token thu thập hoặc mở endpoint ghi trong ứng dụng. |
| `BACKUP_SCHEDULE_ENABLED` | Mặc định không đặt. Đặt bằng tên tenant trên runner đã duyệt mới cho phép `cycle --remote`. Đây là quyền chạy lịch, tách khỏi phê duyệt vận hành và chuyển lưu lượng. |

Mỗi lần đổi công cụ, schema, ứng dụng, khóa, quyền, kho hoặc quy trình, tăng phiên bản có liên quan, chạy lại tự động và trình biên bản mới. Ghi nhận cả bản lỗi. Mã được ràng buộc bởi Git SHA, digest công cụ và cấu hình. Dùng checkout sạch, xác minh SHA với bản phát hành đã duyệt. Sau khi lịch được cho phép, tiếp tục sao lưu và xác minh từng bản trong lúc chờ duyệt lại. Không tự nâng kết luận.

## Lịch, lần đầu và cảnh báo

[Mẫu cron đã tắt](recovery/schedule.cron.example) chạy ngoài Worker. Đề xuất 02:00 giờ Việt Nam (19:00 UTC hôm trước), `intervalHours=24`, `maxAgeHours=24`, `keep=30` bản đã thử thành công **mỗi hệ thống**, tạo bổ sung ngay trước nâng cấp. Lập lịch vòng 5 mỗi `faultDays` (mẫu 7 ngày) và sau thay đổi. Diễn tập độc lập mỗi tháng, tối đa `drillDays` (mẫu 30 ngày) và trước đợt thay đổi lớn. Khi đổi tần suất, chỉnh cả scheduler và ngưỡng. Mẫu giới hạn 256 MiB dữ liệu SQL và tệp trước mã hóa, 3.600 giây cho từng công đoạn. Đặt thêm quota dung lượng, thời gian toàn job, số request, chi phí đọc, lưu, truyền và số lần thử ở scheduler. Lệnh đọc ngoài tối đa 3 lần, tối đa 300 giây/lần và không vượt hạn còn lại. Không tự lặp vô hạn.

1. Duyệt runner, quyền và nguồn. Hoàn tất hai đích staging giả theo mục dưới trước khi xin phép thử bản thật đầu tiên. Dữ liệu thật chỉ được vào đích chuyên dụng bảo vệ tương đương production, không vào staging chung, CI hoặc máy cá nhân.
2. Sau khi được phép, dùng các lệnh `create --dry-run`, `create`, `verify`, `restore` như phần chạy tay, thay `--local` bằng `--remote` và truyền đúng `--tenant`, `--config` đã duyệt. Chỉ `create` đọc nguồn. Các lệnh xác minh và phục hồi chỉ đọc kho ngoài nguồn và tạo đích cục bộ trong môi trường chuyên dụng. So ID, mốc, dấu khóa, checksum, số lượng, chênh lệch và biên nhận với bên độc lập. Không chạy lệnh migration.
3. Cấu hình tác vụ độc lập sử dụng đích `restore/<targetId>`, tài khoản thử và đối chứng tại cùng mốc, thực hiện đủ các phép thử vòng 4. Tác vụ ký biên nhận theo [mẫu](recovery/REVIEW.md). Nộp qua `backup:record-probe`. Bản đã tạo chỉ ở `created`, đã đọc lại ở `verified`, dựng SQLite xong chưa được tính đã thử qua ứng dụng. Chỉ biên nhận hợp lệ cho chính ID đó cho phép `restored`. Không ký tự động thay người duyệt.
4. Sau phê duyệt lịch, bật đúng profile và từng dòng đã duyệt trong scheduler. `cycle` tự tạo, xác minh, dựng lại và ghi `<targetId>.pending.json` cho tác vụ độc lập. Chạy `publish` sau thay đổi và khi lỗi, cả khi việc tạo bản thất bại. Sau lần đầu, kiểm tra API admin và truy cập trái quyền, kiểm tra tín hiệu độc lập. Tắt bằng cách tạm dừng trigger, gỡ biến cho phép chạy, chờ job kết thúc, thu hồi quyền không còn dùng và giữ nguyên kho. Không tắt giám sát khi tạm dừng lịch.
5. Lệnh tham chiếu cho **runner chuyên dụng sau duyệt**, dùng đúng bộ biến theo vai trò. Không truyền token trong dòng lệnh. Đặt watchdog độc lập với Worker, D1, R2 và runner tạo bản. Kênh gửi hiện chỉ mô phỏng bằng mã thoát và JSON. Quản trị viên phải nối bộ giám sát thật và thử tình huống mất heartbeat trước khi bật lịch.

```bash
npm run backup:cycle -- --tenant "$TENANT" --remote --config "$CONFIG" --dry-run
npm run backup:cycle -- --tenant "$TENANT" --remote --config "$CONFIG"
npm run backup:record-probe -- --tenant "$TENANT" --remote --config "$CONFIG" --id "$ID" --report "$PROBE"
npm run backup:publish -- --tenant "$TENANT" --remote --config "$CONFIG"
npm run backup:monitor -- --tenant "$TENANT" --remote --config "$CONFIG"
npm run backup:accept -- --tenant "$TENANT" --remote --config "$CONFIG" --report "$REPORT" --roster "$ROSTER"
```

- `schedule` báo lịch trễ hoặc thiếu lần chạy. `old` dùng tuổi **mốc dữ liệu** của bản gần nhất đã phục hồi thử. `failed` báo bản bị loại, lỗi duyệt hoặc job dở quá hạn. `drill` báo thiếu hoặc quá hạn diễn tập độc lập, phiên bản chưa được duyệt lại. Lần chép mới không gia hạn bản tốt. Cả lỗi đọc kho, lỗi công bố, thiếu heartbeat và mã thoát khác 0 phải được giám sát báo riêng. Khi nguồn hỏng, xem nhật ký ở kho độc lập.
- Khi `JOB_BUSY`, kiểm tra PID, runner, tiến độ và hạn trước khi xử lý. Nếu chắc chắn tiến trình đã dừng, lưu bằng chứng rồi người có quyền di chuyển riêng `running.lock` sang vùng cách ly. Không hoàn tất dở bằng cách sửa manifest. Không có `manifest.bin` hợp lệ và sự kiện thành công thì không được chọn. Tạo ID và thư mục mới khi thử lại. Nếu sai quyền, khóa hoặc hash, giữ nguyên bản, cô lập và điều tra. Xác minh lại cả bản tốt trước đó.
- `retention --dry-run` chỉ liệt kê ứng viên vượt `keep`. Sau kiểm tra lưu giữ pháp lý và duyệt riêng, danh tính dọn kho có thể dùng `backup:retention -- --tenant "$TENANT" --remote --config "$CONFIG" --retire-id "$ID"` cho đúng một bản đã xem trước. Công cụ xác minh lại bản giữ và bản định bỏ. Không dọn bản cuối, không dọn tệp mồ côi, bản lỗi, thư mục dở hoặc lịch sử. Nếu chính sách khóa kho từ chối xóa, giữ nguyên và đối soát nhật ký trước khi can thiệp.
- `GET /api/admin/backup-status` yêu cầu admin và trả `no-store`. Giao diện `/settings/alert_settings` hiển thị UTC+7. Nếu chưa cấu hình KV, chưa có dữ liệu hoặc không đọc được, xử lý đúng nguyên nhân và kiểm tra kho độc lập. `/settings/trash` vẫn chỉ đối soát hiện trạng và hàng đợi dọn kho.

## Vòng 6 · Hai đích staging riêng

**CHƯA KIỂM CHỨNG.** Cần phê duyệt riêng, người vận hành khác tác giả và dữ liệu giả. Không mặc định endpoint staging có sẵn là an toàn. Dùng tài khoản thử riêng, vô hiệu hóa gửi ra ngoài và chặn truy cập nguồn. Dùng hai bộ tài nguyên trống A và B, cùng tenant nhưng khác Worker, D1 UUID, bucket, không trùng nguồn thử hoặc bất kỳ production nào. Thực hiện lại từ máy độc lập.

1. Chạy `backup:drill` ở checkout đã duyệt. Giữ ba mốc. Sao chép để gây lỗi chỉ trên bản dùng một lần. Dùng kết quả `older-good` bị loại mới nhất và mốc hợp lệ thứ hai khác lần một, ví dụ `loss-both`. Đọc `id` và `targetId` ở `runs`. Đối chiếu bằng chứng từ kho, thu hồi quyền đọc D1/R2 nguồn giả, khóa mọi đường seed và cache. Thử lại `verify` và `restore` để lấy đích sạch mới, không dùng `app.db` đã thử ghi.
2. Tạo file cấu hình đích riêng ngoài repo. Chỉ top-level, không có route hay env, `DB` và `BUCKET` riêng. Tên Worker, D1 và bucket bắt đầu bằng `<tenant>-restore-`. Chủ môi trường cấp các biến `TARGET_WRANGLER_CONFIG`, `TARGET_D1_UUID`, `TARGET_D1_NAME`, `TARGET_WORKER`, `TARGET_R2_BUCKET` đối chiếu độc lập với inventory. `PR09_TARGET_APPROVED=yes` chỉ dành cho thay đổi migration đích được duyệt riêng. Lệnh sau đọc tại chỗ, kiểm ID, SQL, metadata và từng hash. Lặp với cấu hình A rồi B. Dừng khi lỗi.

```bash
npm run backup:stage-plan -- --tenant "$TENANT" --local --config "$CONFIG" --id "$ID" --target-id "$TARGET_ID"
```

3. Chỉ sau khi người vận hành xác minh trực tiếp tài khoản, UUID, bucket, quyền chỉ đích và cả hai tài nguyên hoàn toàn trống, đặt `PACKAGE` là `restore/<targetId>` đã kiểm tra. Đối chiếu lệnh với [cổng staging PR09](DEPLOY_RUNBOOK.md#staging). Mọi lệnh dưới đây là thao tác thủ công của người được duyệt trên **staging giả**. Giữ đầu ra trong môi trường kín.

```bash
npx --no-install wrangler d1 execute "${TARGET_D1_NAME:?}" --remote --config "${TARGET_WRANGLER_CONFIG:?}" --command "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
aws s3api list-objects-v2 --bucket "${TARGET_R2_BUCKET:?}" --max-keys 1 --endpoint-url "${STAGING_R2_ENDPOINT:?}" --region auto
```

Sau xác nhận không có bảng người dùng, không có object và đã khóa các writer khác, mới nhập SQL. Không áp thêm migration vào bộ thử trùng schema.

```bash
npx --no-install wrangler d1 execute "${TARGET_D1_NAME:?}" --remote --config "${TARGET_WRANGLER_CONFIG:?}" --file "${PACKAGE:?}/database.sql"
```

4. Đối với mỗi dòng `{key,metadata,size,sha256}` trong `metadata.json`, dùng S3 client chỉ có quyền tạo mới ở đích, `PutObject` với `Bucket=TARGET_R2_BUCKET`, `Key=key`, `Body=PACKAGE/key`, metadata HTTP và tùy chọn được lưu, điều kiện chỉ khi chưa tồn tại. Dừng nếu đích không hỗ trợ bảo vệ ghi mới hoặc không giữ được metadata. Không dùng đồng bộ xóa. Liệt kê hết trang, GET lại mọi byte, so metadata và SHA-256 với gói trước khi cho ứng dụng đọc. Xuất lại D1 đích vào file mới và dùng `fingerprint`, `validateDb` trong [snapshot.mjs](../../scripts/backup/snapshot.mjs) so với SQL gói. So cả index, trigger, số dòng, PK, khóa ngoại, ledger và preflight. Sai khác chưa được duyệt phải chặn.
5. Khởi động đúng SHA với binding chỉ đích. Lặp các phép thử vòng 4 trên cả hai đích. Chứng minh người dùng bị từ chối và người có quyền tải đúng hồ sơ, hai phiên bản, thử ghi và khởi động lại trên bản dùng một lần. Mời phụ trách nghiệp vụ xác nhận. Đo `incidentAt − dataAt` và `openedAt − startedAt`. Tính từ lúc bắt đầu xử lý đến khi đã mở được cả hồ sơ và tệp có quyền. Không suy ra RPO từ lịch. Chưa có ngưỡng được duyệt thì ghi số đo, chờ duyệt.
6. Chỉ khi staging đạt mới trình kế hoạch thử bản production đầu tiên trong môi trường chuyên dụng. Cần người rà soát kỹ thuật, người vận hành, phụ trách nghiệp vụ, chủ hệ thống ký đúng phạm vi và tenant. Không dùng kết quả SGII cho BPNM. Lệnh nghiệm thu thất bại khi thiếu bằng chứng, vượt ngưỡng hoặc sai chữ ký. CI xanh không cấp quyền chuyển đổi.

## Sự cố và giới hạn

Giữ nguyên nguồn khi còn truy cập. Ghi giờ phát hiện, mốc sự cố, phiên bản ứng dụng, quyền bị mất, bản bị loại và khoảng rủi ro. Chọn mốc trước lỗi và thử lại trên đích mới. Bảo toàn mọi ghi sau mốc, đối soát hồ sơ, số, tệp và lịch sử với nghiệp vụ, không âm thầm bỏ phần chênh. Chỉ chủ hệ thống mới cho phép chuyển lưu lượng theo từng sự cố. Áp dụng [PR09](DEPLOY_RUNBOOK.md) gồm bảo trì, khóa ghi D1 và R2 đã diễn tập, bản sao cuối, gỡ đúng trigger chỉ trên đích, migration chỉ trên đích riêng khi có duyệt, kiểm tra trước mở ghi. Trước khi đích nhận ghi có thể quay về nguồn theo kế hoạch có duyệt. Sau khi đích đã nhận ghi phải bảo trì và đối soát chênh lệch, không quay ngược trực tiếp.

[Cloudflare D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) giữ 7 ngày trên Workers Free và 30 ngày trên Workers Paid cho D1 hỗ trợ Time Travel. Kiểm tra plan thực tế. Time Travel không phục hồi R2. Thao tác quay về mốc cũ có thể thay dữ liệu hiện tại và không thuộc quy trình tự động này.

[Giới hạn xuất và nhập D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/) gồm tạm chặn truy vấn khác trong lúc xuất, bảng ảo không hỗ trợ và nguy cơ làm tròn số nguyên lớn qua lớp JavaScript. Giới hạn 5 GiB áp cho file nhập. Trước phê duyệt, kiểm tra giá trị lớn bằng đối chứng độc lập, quota, thời gian chặn của cả hai lần xuất, phiên bản Wrangler, metadata S3, bộ nhớ và chi phí. Không tự xóa bảng, sửa dump, bỏ tệp hoặc đổi tên key để né lỗi.
