# Biên bản kiểm chứng phục hồi

Lập một bộ riêng cho mỗi tenant, SHA, chính sách và mã bản. Đây là mẫu trống. Không ký thay, không dùng dữ liệu thật trong staging chung, không ghi tên hồ sơ, đường dẫn có quyền truy cập, giá trị bí mật hay SQL. Mọi xác nhận con người còn **CHƯA KIỂM CHỨNG** đến khi có biên bản và chữ ký bên ngoài.

| Trường | Giá trị cần điền |
|---|---|
| Hệ thống, môi trường và ID bản | Chưa xác định |
| Mốc dữ liệu UTC, schema, SHA mã nguồn, SHA-256 cấu hình, SHA-256 manifest, ID khóa | Chưa xác định |
| Số hồ sơ, tệp, byte, tệp thiếu hash cũ, tệp ngoài và dùng chung | Chưa xác định |
| Người viết, người rà soát, người vận hành, nghiệp vụ, chủ hệ thống | Chưa xác định |
| Quyền kho, kết quả thử lấy lại khóa, ID của hai đích, xác nhận nguồn không truy cập được | Chưa xác định |
| Sự cố UTC, bắt đầu xử lý, đã mở hồ sơ và tải tệp, ngày duyệt | Chưa xác định |
| Khoảng mất dữ liệu tối đa và thời gian tối đa được duyệt, số đo thực tế, phần phát sinh cần đối soát | Chưa xác định |
| Ý kiến, sửa đổi, khác biệt, ngoại lệ được duyệt trước, kết quả thử lại và liên kết lần lỗi | Chưa xác định |
| Quy trình được nghiệm thu | Chưa duyệt |
| Quyết định chuyển hệ thống trong sự cố cụ thể | Chưa được cấp phép, lập phiếu khác |

| Vòng | Kỳ vọng | Kết quả thực, sai lệch, lỗi | Bằng chứng lọc | Kết luận |
|---|---|---|---|---|
| 1 | Dữ liệu, phân tách, khóa và rà soát độc lập | — | [Phạm vi](../BACKUP_RESTORE.md) và bản rà soát | CHỜ DUYỆT |
| 2 | Đọc hết từ kho, xác thực MAC, SQL, hash và metadata | — | [Phiếu 2](#vong-2) | CHƯA KIỂM CHỨNG |
| 3 | Cô lập hai nguồn, hai đích mới | — | [Phiếu 3](#vong-3) | CHƯA KIỂM CHỨNG |
| 4 | So toàn bộ, quyền, API, UI, ghi thử và restart | — | [Phiếu 4](#vong-4) | CHƯA KIỂM CHỨNG |
| 5 | Mọi ca gây lỗi trả đúng kết quả, bản hỏng bị loại | — | [Phiếu 5](#vong-5) | CHƯA KIỂM CHỨNG |
| 6 | Hai mốc độc lập, xác nhận nghiệp vụ, chủ hệ thống, bản thật đầu tiên | — | [Phiếu 6](#vong-6) | CHƯA KIỂM CHỨNG |

Trong báo cáo thật thay liên kết mẫu bằng `<sha256>.json` bên cạnh biên bản. Báo cáo do `backup:drill` tạo sẵn sáu liên kết cục bộ. Chọn mỗi kết luận trong **ĐẠT**, **KHÔNG ĐẠT**, **CHƯA KIỂM CHỨNG**, **CHỜ DUYỆT**.

<a id="vong-2"></a>
**Phiếu 2** ghi quyền đọc, nơi giữ hộ, ID, số trang, hash SQL, số tệp, metadata, tệp thiếu, thừa và không có hash trước.

<a id="vong-3"></a>
**Phiếu 3** ghi ID đích, kiểm tra đích trống, nguồn bị chặn trước, trong và sau, bao gồm tài khoản, cache, seed, quyền ra mạng và thư mục tạm.

<a id="vong-4"></a>
**Phiếu 4** ghi kết quả từng kiểm tra, số bảng, sai lệch, vai trò, tệp cũ và mới, ảnh đã lọc, thử ghi và đọc bền vững.

<a id="vong-5"></a>
**Phiếu 5** ghi tất cả ca trong `cases` tại [evidence.mjs](../../../scripts/backup/evidence.mjs), tình trạng bản thử và bản gốc, ID lùi mốc, khoảng dữ liệu có nguy cơ mất, kết quả đối soát.

<a id="vong-6"></a>
**Phiếu 6** ghi báo cáo từng đích A và B, kết quả loại bản lỗi, phép đo, quyền, chữ ký, bằng chứng bản thực đầu tiên và giới hạn phạm vi. Chưa có bản thực phải ghi “Đã thử với dữ liệu giả, chưa kiểm chứng bản sao thật”.

## Hợp đồng JSON cho tác vụ kiểm tra riêng

Tác vụ độc lập không có quyền sửa kho, nguồn hay biên bản. Đọc `<targetId>.pending.json` hoặc kết quả `restore`, xác nhận đúng đích và marker, kiểm tra đủ nghiệp vụ rồi mới ký biên nhận. Không ký giá trị chưa chạy. Mỗi tệp bằng chứng là JSON đã lọc, băm SHA-256 trên byte thực, lưu tên hex chữ thường cùng đuôi `.json` trong thư mục chứa biên nhận. Không sửa lại định dạng sau khi băm.

```json
{
  "tenant": "", "id": "", "targetId": "", "environment": "protected",
  "dataAt": "", "manifestHash": "", "schema": "", "revision": "", "configHash": "", "keyId": "",
  "at": "", "outcome": "CHƯA KIỂM CHỨNG", "differences": null, "rtoMs": null, "evidence": "",
  "checks": {
    "integrity": false, "preflight": false, "allRows": false, "allFiles": false,
    "versions": false, "auth": false, "denied": false, "api": false, "browser": false,
    "restart": false, "isolated": false
  },
  "signature": ""
}
```

`backup:record-probe` yêu cầu mọi phép thử thực sự đạt, chênh lệch 0, `outcome` là ĐẠT, thời gian đo dương, `at` sau khi dựng đích, chữ ký Ed25519 bằng khóa máy độc lập. Ký UTF-8 của `JSON.stringify(body)` theo thứ tự trường sau khi bỏ `signature`. Trả chữ ký base64. Không cần chữ ký cá nhân cho từng lần chạy.

## Hợp đồng JSON cho cổng nghiệm thu

Lập biên bản riêng mới. Cấm đổi trạng thái báo cáo cục bộ thành biên bản thật. Tất cả thời gian ISO UTC, khoảng thời gian mili giây. Mã khóa chỉ là ID. Dùng [mã kiểm tra](../../../scripts/backup/evidence.mjs) làm chuẩn.

- Tại gốc và trong từng phần tử `rounds` ghi cùng `tenant, id, environment, dataAt, manifestHash, schema, revision, configHash, keyId` từ đúng bản được thử ở môi trường `protected`. Thêm `author` và `operator` ở gốc.
- `rounds` có đúng 6 phần tử theo thứ tự. Mỗi phần tử có thêm `round, at, operator, reviewer, expected, actual, automatic, status, differences, errors, evidence`. Hai trạng thái phải ĐẠT, sai lệch 0, lỗi là mảng rỗng, bằng chứng có hash khớp. `rounds[0].reviewer` là kỹ thuật độc lập. `rounds[5].operator` trùng `operator`.
- `tests` là mảng đầy đủ từ lần thử lỗi tương ứng, mỗi ca có `name, expected, actual, status, disposition`. Không bỏ ca hoặc dùng lại bộ thử của tenant khác.
- `independent` có `tenant, at, firstProtectedCopy, dataAt, incidentAt, startedAt, openedAt, rpoMs, rtoMs, rpoLimitMs, rtoLimitMs, staging`. `firstProtectedCopy` là UUID bản đang nghiệm thu. Ngưỡng phải được chủ hệ thống duyệt. `at` sau các phép đo và chưa quá hạn.
- `staging` gồm 2 phần tử có `tenant, id, target, environment, synthetic, operator, revision, schema, manifestHash, dataAt, incidentAt, startedAt, openedAt, rpoMs, rtoMs, result, differences, evidence, rejectedNewest`. Môi trường `staging`, `synthetic=true`. Hai mốc, hai ID, hai manifest và hai UUID D1 đích khác nhau. Ít nhất một `rejectedNewest=true`. Mỗi lần phải đạt và không sai lệch. Cả ba phép đo đều dùng `rpoMs = incidentAt - dataAt` và `rtoMs = openedAt - startedAt`.
- `roster` là tệp JSON riêng chứa `tenant` và bốn trường `technical, operator, business, owner`. Mỗi trường có `id` và `publicKey` (PEM Ed25519 công khai). Bốn người khác tác giả, khác nhau, dùng khóa riêng khác khóa máy. Đối chiếu `rosterHash` đã duyệt độc lập.
- `signatures` là đối tượng có cùng bốn vai trò, giá trị base64. Mỗi người ký cùng byte UTF-8 `JSON.stringify(body)` sau khi loại `signatures`. Không sắp xếp lại khóa. Đặt tệp `<evidence>.json` tương ứng với từng vòng và từng staging cạnh `REPORT`. Lưu biên bản chữ ký và cả lần từ chối trong vùng chỉ thêm. Dùng [lệnh nghiệm thu](../BACKUP_RESTORE.md). Kết quả thành công vẫn trả `cutover=false`.
