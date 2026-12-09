# Bộ nút Kim–Thổ

Phiên bản **1.1.0**. Để dùng trong `sambo-gold-wms`, chỉ chép thư mục `ui-kit/kim-tho/` vào repo đích. Bên trong có CSS dùng chung, component React và ánh xạ Tailwind v4. Mở `demo.html` trực tiếp để xem từng biến thể ở cả hai giao diện, thử menu bằng bàn phím và chuyển chế độ sáng/tối.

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

## Phạm vi bộ kit

| Thành phần | Class chính | Cách dùng |
| --- | --- | --- |
| Nút | `kt-btn`, `kt-btn--primary/secondary/ghost/outline/danger`, `kt-btn--sm/md/lg` | Hành động chính/phụ, hủy hoặc xóa |
| Biểu tượng và thao tác bằng chữ | `kt-icon`, `kt-icon--round`, `kt-close`, `kt-text-action` | Đặt tên truy cập cho nút chỉ có biểu tượng |
| Thanh công cụ và menu | `kt-toolbar`, `kt-tool`, `kt-menu`, `kt-menu-panel`, `kt-menu-panel--filter`, `kt-menu-item` | Nút mở menu, mục hành động và bảng lọc |
| Thư mục và số đếm | `kt-tabs`, `kt-tab`, `kt-count` | Đánh dấu tab hiện tại bằng `aria-current="page"` |
| Chọn một phương án | `kt-segmented`, `kt-segment` | Đánh dấu lựa chọn bằng `aria-pressed` |
| Điều hướng | `kt-nav`, `kt-nav-top`, `kt-nav-child`, `kt-nav-label`, `kt-nav-toggle-section`, `kt-chevron` | Thêm `active` cho mục hiện tại, `active-section` cho nhóm hiện tại và `aria-expanded` cho nút mở nhóm |
| Huy hiệu và đang tải | `kt-badge`, `kt-badge urgent`, `kt-spinner` | Hiển thị số đếm, cảnh báo hoặc tiến trình |
| Lịch | `kt-calendar-trigger`, `kt-calendar-icon`, `kt-calendar-today`, `kt-day`, `kt-day--outside`, `kt-day--holiday` | Chuyển tháng, về hôm nay và chọn ngày |

Các hậu tố phân cách bằng dấu gạch chéo là các biến thể cùng nhóm. Ví dụ `kt-btn--sm/md/lg` tương ứng với `kt-btn--sm`, `kt-btn--md` và `kt-btn--lg`.

Doc Hub nhập thêm `src/client/styles/kim-tho-app-buttons.css` ngay sau CSS lõi. Tệp này chứa kiểu dành cho banner trang chủ, bảng hồ sơ, tài khoản, quyền truy cập, Hướng dẫn và Cài đặt. Khi cập nhật từ 1.0.0, nếu dự án đích từng dùng các class nghiệp vụ như `kt-save-user` hoặc `kt-row-edit`, chuyển sang nút lõi phù hợp hoặc định nghĩa chúng trong CSS riêng của dự án đó. Demo chỉ sử dụng bộ kit được chép.

## Cập nhật phiên bản

Sửa kit ở repo nguồn, kiểm tra `demo.html`, chạy `npm run typecheck`, `npx vitest run` và `npm run build` tại gốc Doc Hub. So sánh lại màn hình sáng/tối trước khi phát hành. Tăng phiên bản trong `VERSION` theo SemVer và ghi các thay đổi vào `CHANGELOG.md`. Tăng major nếu đổi tên/xóa class, token hoặc props đã công bố. Ở repo dùng kit, thay nguyên thư mục theo phiên bản đã duyệt và chạy lại build cùng kiểm tra giao diện.
