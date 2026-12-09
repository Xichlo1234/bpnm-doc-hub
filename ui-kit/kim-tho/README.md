# Bộ nút Kim–Thổ

Phiên bản **1.0.0**. Chép nguyên thư mục `ui-kit/kim-tho/` vào dự án cần dùng. Mở `demo.html` trực tiếp để xem từng biến thể ở cả hai giao diện, thử menu bằng bàn phím và chuyển chế độ sáng/tối.

## Nhúng CSS thuần

```html
<link rel="stylesheet" href="./ui-kit/kim-tho/tokens.css">
<link rel="stylesheet" href="./ui-kit/kim-tho/buttons.css">

<button type="button" class="kt-btn kt-btn--primary">Thêm văn bản</button>
<button type="button" class="kt-btn kt-btn--ghost kt-btn--sm">Đóng</button>
<button type="button" class="kt-btn kt-btn--primary" disabled aria-busy="true">Đang lưu</button>

<nav class="kt-tabs" aria-label="Thư mục công văn">
  <button type="button" class="kt-tab" aria-current="page">Đến <span class="kt-count">12</span></button>
  <button type="button" class="kt-tab">Đi <span class="kt-count">7</span></button>
</nav>
```

Các nút thư mục gọi hàm điều hướng của ứng dụng. Cập nhật `aria-current="page"` theo thư mục đang mở. Dùng `aria-pressed` cho lựa chọn dạng nút gạt và `disabled` cho nút tạm khóa. Với liên kết tải tệp, gắn `kt-btn` và lớp màu lên thẻ `a`.

## React 18 và 19

Bật `jsx: "react-jsx"` trong TypeScript. Import hai tệp CSS một lần ở đầu vào của client. Nhãn, biểu tượng và xử lý sự kiện do dự án sử dụng kit truyền vào.

```tsx
import './ui-kit/kim-tho/tokens.css';
import './ui-kit/kim-tho/buttons.css';
import { Button, IconButton, MenuButton } from './ui-kit/kim-tho/react';

function Actions({ saving, save, add }: { saving: boolean; save(): void; add(): void }) {
  return <>
    <Button loading={saving} onClick={save}>Lưu</Button>
    <IconButton round label="Thêm hồ sơ" onClick={add}>+</IconButton>
    <MenuButton label="Thao tác" trigger="⋯">
      <button type="button" onClick={add}>Tạo hồ sơ</button>
    </MenuButton>
  </>;
}
```

`Button` có `variant`, `size` và `loading`. `Button` và `IconButton` chuyển tiếp `ref` đến nút HTML, mặc định dùng `type="button"`. Truyền `type="submit"` khi gửi biểu mẫu. `Segmented` nhận `label`, `options` gồm các cặp `value/label`, `value` đang chọn và `onChange`.

`MenuButton` dùng disclosure với thứ tự Tab tự nhiên để chứa được cả biểu mẫu. Escape đóng bảng và trả focus về nút mở. Chọn một nút con, bấm bên ngoài hoặc đưa focus ra ngoài cũng đóng bảng. `variant="create"` dùng nút vàng và `variant="filter"` mở bảng lọc rộng. Bọc các menu trong `kt-toolbar` khi muốn bảng neo theo thanh công cụ trên điện thoại.

## Tailwind CSS v4 và Vite

Đặt các dòng sau trong tệp CSS đầu vào của dự án. Điều chỉnh đường dẫn theo vị trí tệp đó.

```css
@import "tailwindcss";
@import "./ui-kit/kim-tho/tokens.css";
@import "./ui-kit/kim-tho/buttons.css";
@import "./ui-kit/kim-tho/tailwind-v4.css";
```

```html
<span class="rounded-kt bg-kt-gold text-kt-gold-ink">12</span>
<button type="button" class="kt-btn kt-btn--primary">Lưu phiếu kho</button>
```

`@theme inline` tạo các utility như `bg-kt-silver`, `text-kt-ink`, `border-kt-rim`, `gap-kt-gap` và `shadow-kt-glow`. Bề mặt kim loại, độ nổi và các trạng thái nằm trong `buttons.css`. CSS của kit nạp sau Tailwind Preflight. Nếu cần utility của ứng dụng ghi đè lên nút, có thể nhập `buttons.css` bằng `layer(components)` để lớp `utilities` được ưu tiên. Viết tên utility đầy đủ trong mã nguồn Tailwind quét, hoặc dùng `@source` nếu các tệp giao diện nằm ngoài phạm vi quét. Với Vite và Cloudflare Workers, thêm các import vào entry **client** để Vite đóng gói CSS thành tài nguyên tĩnh.

## Màu và trạng thái

- Mặc định là sáng. Đặt `data-theme="dark"` lên `html` hoặc phần tử bọc kit để dùng nền đất sẫm và bạc thép. Nếu ứng dụng đích dùng lớp `dark`, đồng bộ thuộc tính này trong cùng thao tác đổi theme.
- Vàng dành cho hành động chính và mục đang chọn. Bạc dành cho hành động phụ. Đất nung báo hiệu thao tác nguy hiểm. Viền, dải sáng mép trên và quầng sáng lấy từ các biến `--kt-*`.
- Hover dùng quầng vàng. Nút nguy hiểm giữ nền đất nung. Focus bàn phím có đường viền tương phản, độc lập với quầng sáng. Khi người dùng chọn giảm chuyển động, nút dừng dịch chuyển và biểu tượng tải dừng quay.
- `aria-busy="true"` hiển thị vòng tải trên `kt-btn` và `kt-icon`. Component React đồng thời khóa nút để tránh gửi hai lần. Dùng `kt-spinner` khi cần đặt vòng tải bên cạnh một điều khiển khác.

## Bảng biến thể

| Biến thể | Class trước khi tách | Class trong kit | Nơi dùng ở Doc Hub |
| --- | --- | --- | --- |
| Cơ bản, chính, phụ, ghost, viền, nguy hiểm | `btn`, `btn-primary/secondary/ghost/outline/danger` | `kt-btn` + `kt-btn--primary/secondary/ghost/outline/danger` | Header Thêm, form tạo/sửa, tab modal, workflow, lifecycle, tệp đính kèm, thùng rác, trình xem tài liệu |
| Kích thước, đang gửi | `btn-sm`, `login-submit-btn`, `disabled` và trạng thái đang gửi | `kt-btn--sm/md/lg`, `kt-submit`, `aria-busy` | Form đăng nhập/đổi mật khẩu và thao tác nhỏ trong bảng |
| Biểu tượng và đóng | `btn-icon`, `sidebar-close`, `modal-close`, `toast-close`, `login-password-toggle` | `kt-icon`, `kt-icon--round`, `kt-close`, `kt-dismiss`, `kt-password-toggle` | Chuông, mở/đóng sidebar, modal, toast, hiện mật khẩu |
| Đầu trang và tài khoản | `brand-home-button`, `spotlight-trigger`, `view-select`, `header-user-badge/avatar`, `user-menu-item` | `kt-brand`, `kt-search-trigger`, `kt-view-select`, `kt-account`, `kt-avatar`, `kt-account-item` | Trang chủ, tìm kiếm, chế độ xem, khiên tài khoản, đổi giao diện và đăng xuất |
| Điều hướng và badge | `nav-item`, `nav-top`, `nav-subitem`, `nav-upload`, `nav-filter-trigger`, `nav-count-badge` | `kt-nav`, `kt-nav-top/kt-nav-child/kt-nav-upload`, `kt-nav-filter`, `kt-badge` | Sidebar, nhóm mở, mục con đang chọn, tải tài liệu và bộ đếm |
| Nút trong banner | `home-primary`, `home-secondary` | `kt-hero-primary`, `kt-hero-secondary` | Tạo công văn, xem toàn bộ hồ sơ trên nền tối của trang chủ |
| Thẻ và liên kết trang chủ | `home-metric/record/attention-row/text-action` | `kt-metric`, `kt-record`, `kt-attention`, `kt-text-action` | Tổng quan, hồ sơ gần đây, việc cần chú ý, xem tất cả |
| Lịch | `workspace-calendar-trigger`, `calendar-icon-button/today-button/day` | `kt-calendar-trigger/icon/today`, `kt-day`, `kt-day--outside/holiday` | Mở lịch, chuyển tháng, chọn ngày, về hôm nay |
| Thư mục và số đếm | `register-tabs button`, `register-count`, `register-folder-select` | `kt-tabs`, `kt-tab`, `kt-count`, `kt-folder-select` | Thư mục Đến/Đi của sổ nội bộ và hộp chọn sổ |
| Thêm, bộ lọc có badge và menu ⋯ | `register-tool`, `btn-primary`, `register-menu/panel/filter-panel` | `kt-tool`, `kt-tool kt-btn--primary`, `kt-menu`, `kt-menu-panel`, `kt-menu-panel--filter` | Thanh công cụ Sổ Công Văn ở desktop và mobile |
| Mục menu và thống kê | `register-panel > button`, `register-clear`, `register-stats`, `register-search button`, `stat-card`, style tại chỗ | `kt-menu-item`, `kt-menu-clear`, `kt-menu-stats`, `kt-tool-clear`, `kt-stat`, `kt-stat-contract` | Xuất/nhập Excel, đặt lại lọc, thống kê sổ văn bản và hợp đồng |
| Tab cài đặt | `settings-tab`, `active` và style tại chỗ | `kt-settings-tab` với `aria-pressed` | Danh mục, tài khoản, nhật ký và thùng rác |
| Chọn một trong nhóm | `guide-tabs button`, `guide-mode button`, style tại chỗ | `kt-guide-tabs`, `kt-mode`, `kt-segmented`, `kt-segment`, `kt-language` | Hướng dẫn, bộ tạo mã, nguồn tệp trong ba form, ngôn ngữ đăng nhập |
| Hướng dẫn, cài app, tải PDF/APK | `btn btn-primary/ghost/secondary`, `guide-form-link`, nút thử lại | `kt-btn` và lớp màu tương ứng, `kt-guide-link`, `kt-retry` | Hướng dẫn, wizard, AndroidDownload, InstallView, DocumentViewer |
| Nút gọn trong bảng cài đặt | Style tại chỗ | `kt-edit-icon`, `kt-remove-icon`, `kt-remove-link` | Sửa/xóa loại văn bản, cơ quan, phòng ban, nhân sự và danh mục hợp đồng |
| Thao tác bảng đối tác | Style tại chỗ | `kt-add`, `kt-export`, `kt-lock`, `kt-row-edit/remove/link`, `kt-open-record` | Thêm đối tác, xuất CSV, khóa, sửa, xóa, mở hợp đồng |
| Excel, bộ lọc và tìm kiếm | Style tại chỗ | `kt-import`, `kt-download`, `kt-confirm`, `kt-cancel`, `kt-reset`, `kt-clear-icon`, `kt-search-clear` | Bảng hợp đồng, modal Excel, Spotlight |
| Tài khoản, quyền và thông báo | Style tại chỗ | `kt-add-user`, `kt-permission`, `kt-close-plain`, `kt-save-user/cancel-user/save-reset/cancel-reset`, `kt-mark-read` | Quản trị người dùng, đặt lại mật khẩu và đánh dấu đã đọc |

Trong các tên nhóm viết gọn, dấu gạch chéo phân cách các hậu tố. Ví dụ `kt-row-edit/remove/link` tương ứng với `kt-row-edit`, `kt-row-remove` và `kt-row-link`. Doc Hub giữ màu nhận diện Excel và một số màu trạng thái nghiệp vụ cũ trong CSS của ứng dụng. Bản chép sang Sambo nhận bảng màu của kit.

## Cập nhật phiên bản

Sửa kit ở repo nguồn, kiểm tra `demo.html`, chạy `npm run typecheck`, `npx vitest run` và `npm run build` tại gốc Doc Hub. So sánh lại màn hình sáng/tối trước khi phát hành. Tăng phiên bản trong `VERSION` theo SemVer và ghi các thay đổi vào `CHANGELOG.md`. Tăng major nếu đổi tên/xóa class, token hoặc props đã công bố. Ở repo dùng kit, thay nguyên thư mục theo phiên bản đã duyệt và chạy lại build cùng kiểm tra giao diện.
