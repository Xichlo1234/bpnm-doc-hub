# Kiểm tra Quản trị bằng dữ liệu giả

[Trước sửa](before/measurements.json) · [Sau sửa](after/measurements.json) · [Kịch bản](../../../scripts/test-settings.mjs)

Mỗi lần chạy kiểm tra 180 tổ hợp gồm hai vai trò, ba ngôn ngữ Việt, Anh, Khmer, hai giao diện sáng và tối và 15 kích thước hiệu dụng. Bốn cỡ desktop được đo thêm ở mức 125% và 150% bằng cách đổi cả viewport CSS và tỉ lệ điểm ảnh. Đây là mô phỏng trong Chromium. Các ảnh dưới đây dùng mức 100%.

| Cỡ màn hình | Trước | Sau | Cột admin |
|---|---|---|---|
| 1920 × 1080 | [Trước](before/admin-vi-light-1920-1080-1.png) | [Sau](after/admin-vi-light-1920-1080-1.png) | 5 |
| 1366 × 768 | [Trước](before/admin-vi-light-1366-768-1.png) | [Sau](after/admin-vi-light-1366-768-1.png) | 5 |
| 1280 × 720 | [Trước](before/admin-vi-light-1280-720-1.png) | [Sau](after/admin-vi-light-1280-720-1.png) | 5 |
| 1024 × 768 | [Trước](before/admin-vi-light-1024-768-1.png) | [Sau](after/admin-vi-light-1024-768-1.png) | 5 |
| 768 × 1024 | [Trước](before/admin-vi-light-768-1024-1.png) | [Sau](after/admin-vi-light-768-1024-1.png) | 3 |
| 390 × 844 | [Trước](before/admin-vi-light-390-844-1.png) | [Sau](after/admin-vi-light-390-844-1.png) | 2 |
| 320 × 568 | [Trước](before/admin-vi-light-320-568-1.png) | [Sau](after/admin-vi-light-320-568-1.png) | 1 |

[Người dùng thường trước sửa](before/user-vi-dark-390-844-1.png) · [Người dùng thường sau sửa](after/user-vi-dark-390-844-1.png)

[Khối trạng thái 1280 px](after/status-1280.png) · [Khối trạng thái 390 px](after/status-390.png)

Ảnh trạng thái minh họa một lần diễn tập giả trước đợt chốt mã. Các chỉ số và mã bản dùng để nghiệm thu lấy từ báo cáo JSON của đợt kiểm tra tương ứng.

Chạy `npm run test:settings` sau `npm ci` bằng Node 24 và Chrome cục bộ. Thư mục dữ liệu được tạo mới. Trình duyệt chặn yêu cầu ngoài máy. Lệnh thay ảnh sau và bảng đo. Cờ `--before` chỉ dùng trong bản làm việc riêng với giao diện cũ khi cần lập lại đường cơ sở.

Kiểm tra chiều rộng, biên ngang từng nút, chiều cao từ 44 px, nhãn không cắt, nhấn từng nút, trạng thái chọn, URL và nội dung, khả năng cuộn tới Lưu, focus bàn phím, quay lại, tiến tới và tải lại. Đường dẫn sai hoặc thiếu quyền trở về mục hợp lệ. Theo dõi yêu cầu API giới hạn quyền và lỗi trang. `/settings/alert_settings` có khối sao lưu riêng cho admin. Đối soát kho vẫn ở `/settings/trash`.
