# Quy ước đóng góp dự án trạm sạc xe điện

## Nhánh và Pull Request

- `main` giữ bản ổn định để demo. Người phụ trách repo mở PR từ `develop` sang `main` khi bàn giao đợt.
- `develop` là nhánh tích hợp. Tạo một nhánh `feature/...` hoặc `fix/...` cho mỗi việc từ `develop` mới nhất. Sau khi khởi tạo, mọi thay đổi vào `main` và `develop` đi qua PR.
- Commit theo dạng `loại: mô tả`, ví dụ `feat: giu khe sac`. Trước khi commit, chạy kiểm tra liên quan và xem các file đã stage.
- Gắn số Issue nếu có, ghi các bước chạy lại, kết quả thực tế và ảnh nếu đổi giao diện. Báo người dùng API nếu đổi hợp đồng hoặc migration. Không commit `.env`, dữ liệu thật hoặc file build.
- Nhờ ít nhất một người khác rà theo [phân công đợt 1](docs/dot-1.md). Người rà chạy lại ca liên quan. Cập nhật cùng nhánh sau góp ý và ghép khi đã được duyệt, xử lý xong xung đột và kiểm tra đạt.
- Khi phần P1 cần thiết còn ở PR nháp, có thể tạo nhánh P2 phụ thuộc đúng nhánh P1 và ghi rõ base trong PR. Không tự merge PR trước để tạo diff. Các nhánh P2 phải có thay đổi cụ thể trong phần được giao.

```sh
git switch develop
git pull --ff-only origin develop
git switch -c feature/giu-khe-sac
# Sau khi sửa, chạy kiểm thử và commit
git fetch origin
git merge origin/develop
git push -u origin feature/giu-khe-sac
```

Mở PR vào `develop`. Khi làm phần Express dùng `npm test` nếu mô-đun đã có lệnh đó. Với Spring Boot dùng Maven Wrapper khi đã được thêm. Khi đổi API, kiểm tra cả phía gọi và phía nhận bằng bộ dữ liệu mẫu.
